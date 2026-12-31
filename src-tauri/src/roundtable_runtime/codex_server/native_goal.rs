use super::*;
use crate::roundtable_runtime::goal::{GoalAction, GoalStatus, LiveGoal};

const IDLE_GRACE: Duration = Duration::from_secs(8);
const CONTROL_GRACE: Duration = Duration::from_secs(6);
const SETTLE_GRACE: Duration = Duration::from_millis(350);

enum PendingControl {
    Activate(u64),
    Pause(u64),
    End(u64),
}

impl PendingControl {
    fn id(&self) -> u64 {
        match *self {
            Self::Activate(id) | Self::Pause(id) | Self::End(id) => id,
        }
    }
}

pub(super) fn run(
    client: &mut Rpc,
    cwd: &Path,
    prompt: &str,
    cancelled: &AtomicBool,
    selection: &Selection,
    live: &LiveTurn,
    control: &LiveGoal,
) -> Result<TurnOutput> {
    let mut goal = control.initial.clone();
    let read_control = AtomicBool::new(false);
    client.request(
        "initialize",
        json!({
            "clientInfo":{"name":"crewvela","title":"CrewVela","version":env!("CARGO_PKG_VERSION")}
        }),
        cancelled,
    )?;
    client.notify("initialized", json!({}))?;
    let (policy, sandbox, _, reviewer) = codex_policy(live, false);
    let mut config = json!({
        "cwd": runtime::external_command_path(cwd),
        "approvalPolicy":policy, "sandbox":sandbox,
    });
    if let Some(reviewer) = reviewer { config["approvalsReviewer"] = json!(reviewer); }
    if let Some(model) = &selection.model {
        config["model"] = json!(model);
    }
    if let Some(effort) = &selection.reasoning {
        config["config"] = json!({"model_reasoning_effort":effort});
    }

    let prior = goal.native_thread_id.clone();
    let mut needs_context = prior.is_none();
    if let Some(id) = &prior {
        let native = client.request("thread/goal/get", json!({"threadId":id}), cancelled)?;
        needs_context = native["goal"].is_null();
        if !native["goal"].is_null() {
            goal.apply(&native["goal"])?;
        } else if goal.action == GoalAction::Clear {
            goal.status = GoalStatus::Ended;
        }
        if goal.action == GoalAction::Clear {
            if !native["goal"].is_null() {
                client.request("thread/goal/clear", json!({"threadId":id}), &read_control)?;
                goal.status = GoalStatus::Ended;
            }
            (control.publish)(&goal)?;
            return Ok(finish(id.clone(), CodexTurn::default(), goal.status));
        }
        if goal.status == GoalStatus::Complete {
            if goal.verification.is_some() {
                goal.status = GoalStatus::Unverified;
            }
            (control.publish)(&goal)?;
            return Ok(finish(id.clone(), CodexTurn::default(), goal.status));
        }
        if goal.status == GoalStatus::Active {
            let paused = client.request(
                "thread/goal/set",
                json!({"threadId":id,"status":"paused"}),
                &read_control,
            )?;
            goal.apply(&paused["goal"])?;
            ensure!(goal.status == GoalStatus::Paused, "未确认 Codex 目标已暂停");
        }
        config["threadId"] = json!(id);
        config["excludeTurns"] = json!(true);
    } else {
        ensure!(
            goal.action == GoalAction::Start,
            "缺少 Codex 原生目标会话 ID"
        );
    }

    let expected = config.clone();
    let mcp = Snapshot::load(McpAgent::Codex);
    let names = configure_mcp(client, &mut config, cwd, &mcp, cancelled);
    let thread = client.request(
        if prior.is_some() {
            "thread/resume"
        } else {
            "thread/start"
        },
        config,
        cancelled,
    )?;
    confirm_codex_policy(&expected, &thread)?;
    let id = session_id(&thread["thread"]["id"]).context("Codex 未返回目标会话 ID")?;
    ensure!(
        prior.as_ref().is_none_or(|prior| *prior == id),
        "Codex 未接回目标原会话"
    );
    observe_mcp(client, &id, &mcp, &names, cancelled);
    goal.native_thread_id = Some(id.clone());
    goal.status = GoalStatus::Starting;
    (control.publish)(&goal)?;
    if needs_context {
        let context = match goal.verification {
            Some(command) => format!("{prompt}\n\n验收条件：在当前工作目录用独立命令运行 `{}`（不加参数），确认退出码为 0 后再完成目标。", command.command()),
            None => prompt.to_owned(),
        };
        client.request("thread/inject_items", json!({
            "threadId": id,
            "items":[{"type":"message","role":"user","content":[{"type":"input_text","text":context}]}]
        }), cancelled)?;
    }
    let mut activate = json!({"threadId":id,"status":"active","tokenBudget":goal.token_budget});
    // Sending the same objective preserves accounting. It also recovers a crash
    // that happened after creating the thread but before creating the goal.
    activate["objective"] = json!(goal.objective);
    let mut pending = Some(PendingControl::Activate(client.dispatch(
        "thread/goal/set",
        activate,
        cancelled,
    )?));
    let deadline = Instant::now() + live.timeout();
    let mut idle_since = Instant::now();
    let mut stopping_by = None;
    let mut interrupt_sent = false;
    let mut verification_exit = None;
    let mut children = ChildReads::default();
    let mut state = CodexTurn {
        model: selection.model.clone(),
        ..Default::default()
    };
    loop {
        let ending = control.end.load(Ordering::Acquire);
        let execution_blocked = state.sandbox_error.is_some();
        let stopping = cancelled.load(Ordering::Acquire)
            || execution_blocked
            || Instant::now() >= deadline
            || (state.id.is_none() && goal.status.running() && idle_since.elapsed() >= IDLE_GRACE);
        if stopping {
            let limit = *stopping_by.get_or_insert_with(|| Instant::now() + CONTROL_GRACE);
            ensure!(Instant::now() < limit, "Codex 未确认目标已停止");
            if !matches!(
                pending,
                Some(PendingControl::Pause(_) | PendingControl::End(_))
            ) && (goal.status.running() || ending && goal.status != GoalStatus::Ended)
            {
                pending = Some(if ending {
                    PendingControl::End(client.send("thread/goal/clear", json!({"threadId":id}))?)
                } else {
                    let status = if execution_blocked {
                        "blocked"
                    } else {
                        "paused"
                    };
                    PendingControl::Pause(
                        client.send("thread/goal/set", json!({"threadId":id,"status":status}))?,
                    )
                });
            }
            if let Some(turn) = state.id.as_ref().filter(|_| !interrupt_sent) {
                client.send("turn/interrupt", json!({"threadId":id,"turnId":turn}))?;
                interrupt_sent = true;
            }
        }
        if !goal.status.running()
            && pending.is_none()
            && state.id.is_none()
            && idle_since.elapsed() >= SETTLE_GRACE
        {
            if goal.status == GoalStatus::Complete {
                let passed = goal.verification.is_none() || verification_exit == Some(0);
                if !passed || state.denied || state.write_failed || state.sandbox_error.is_some() {
                    goal.status = GoalStatus::Unverified;
                }
            }
            (control.publish)(&goal)?;
            return Ok(finish(id, state, goal.status));
        }
        let Some(frame) = client.poll()? else {
            continue;
        };
        if frame.get("method").is_none() {
            children.receive(&frame, live);
            if pending
                .as_ref()
                .is_some_and(|control| frame["id"] == control.id())
            {
                let response = rpc::response(&frame, "Codex 目标控制")?;
                if matches!(pending.take(), Some(PendingControl::End(_))) {
                    goal.status = GoalStatus::Ended;
                } else {
                    goal.apply(&response["goal"])?;
                }
                if goal.status != GoalStatus::Complete {
                    (control.publish)(&goal)?;
                }
                idle_since = Instant::now();
            }
            continue;
        }
        let method = frame["method"].as_str().unwrap_or_default();
        let params = &frame["params"];
        let same_thread = params["threadId"].as_str() == Some(id.as_str());
        if frame.get("id").is_some() {
            if same_thread
                && !stopping
                && state
                    .id
                    .as_ref()
                    .is_some_and(|turn| params["turnId"] == *turn)
            {
                state.approve(client, method, &frame, live, cancelled)?;
            } else {
                deny(client, method, &frame["id"])?;
            }
            continue;
        }
        if !same_thread {
            children.observe_other_thread(method, params, live);
            continue;
        }
        match method {
            "thread/goal/updated" if goal.status != GoalStatus::Ended => {
                goal.apply(&params["goal"])?;
                if goal.status != GoalStatus::Complete {
                    (control.publish)(&goal)?;
                }
            }
            "thread/goal/cleared" => goal.status = GoalStatus::Ended,
            "turn/started" => {
                interrupt_sent = false;
                state.identify(&params["turn"])?;
            }
            "turn/completed"
                if state
                    .id
                    .as_ref()
                    .is_some_and(|turn| params["turn"]["id"] == *turn) =>
            {
                state.id = None;
                state.approvals.clear();
                idle_since = Instant::now();
            }
            _ if state
                .id
                .as_ref()
                .is_some_and(|turn| params["turnId"] == *turn) =>
            {
                if method == "item/completed" {
                    let item = &params["item"];
                    if item["type"] == "fileChange" {
                        verification_exit = None;
                    } else if let Some(expected) = goal
                        .verification
                        .filter(|_| item["type"] == "commandExecution")
                    {
                        if item["command"]
                            .as_str()
                            .is_some_and(|command| exact_test(command, expected))
                            && item["cwd"].as_str().is_some_and(|path| {
                                Path::new(path)
                                    .canonicalize()
                                    .ok()
                                    .zip(cwd.canonicalize().ok())
                                    .is_some_and(|(one, two)| one == two)
                            })
                        {
                            verification_exit = item["exitCode"].as_i64();
                        }
                    }
                }
                let check_count = state.checks.len();
                let previously_blocked = state.sandbox_error.is_some();
                children.observe(client, method, params, live);
                state.observe(method, params, live);
                if !previously_blocked && state.sandbox_error.is_some() {
                    // A failed process launch has no test exit receipt.
                    state.checks.truncate(check_count);
                }
            }
            _ => {}
        }
    }
}

fn exact_test(command: &str, expected: TestCommand) -> bool {
    let mut args = unwrap_test_shell(command.trim()).split_whitespace();
    let mut expected = expected.command().split_whitespace();
    let program = args
        .next()
        .unwrap_or_default()
        .trim_matches(['"', '\''])
        .trim_end_matches(".cmd")
        .trim_end_matches(".exe");
    Some(program) == expected.next() && args.eq(expected)
}

fn finish(id: String, state: CodexTurn, status: GoalStatus) -> TurnOutput {
    let fallback = match status {
        GoalStatus::Paused => "目标已暂停。",
        GoalStatus::Ended => "目标已结束。",
        GoalStatus::Complete => "Codex 已完成原生目标。",
        GoalStatus::Unverified => "Codex 已结束执行，仍缺少可确认的验收回执。",
        _ => "Codex 已停止推进目标，请查看目标状态。",
    };
    let mut text = if state.answer.trim().is_empty() {
        fallback.to_owned()
    } else {
        state.answer
    };
    if let Some(reason) = state.sandbox_error {
        if !text.contains(reason) {
            text.push_str(&format!("\n\n{reason}"));
        }
    }
    TurnOutput {
        text,
        native_session_id: Some(id),
        checks: test_checks(state.checks.into_iter()),
        permissions_limited: false,
        usage: state.usage,
    }
}

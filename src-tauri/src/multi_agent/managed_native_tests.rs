use super::*;
use crate::multi_agent::executor::{execute_run, AgentTerminalHost};
use crate::multi_agent::{ClaimTaskInput, CollaborationBridge};
use crate::sessions::{NewAgentSession, SessionManager};
use std::path::Path;
use std::process::Command;

pub(super) fn isolated_cli_contract(test: &str) -> Result<bool> {
    const CHILD: &str = "CREWVELA_ISOLATED_CLI_CONTRACT";
    if std::env::var(CHILD).ok().as_deref() == Some(test) { return Ok(true); }
    let output = Command::new(std::env::current_exe()?).args([test,"--ignored","--nocapture","--test-threads=1"])
        .env(CHILD,test).output()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    ensure!(output.status.success() && stdout.contains("1 passed"), "{stdout}\n{stderr}");
    eprint!("{stderr}");
    Ok(false)
}

#[test]
#[ignore = "requires local logged-in Claude Code and Codex; writes one disposable file per provider"]
fn real_formal_writes_use_acp_and_return_to_the_original_topic() -> Result<()> {
    ensure!(std::env::var("CREWVELA_RUN_REAL_CHAT").as_deref() == Ok("1"), "explicit opt-in required");
    for (kind, mode, expected) in [
        (AgentRuntimeKind::ClaudeCode, "manual", "CLAUDE-ACP-OK\n"),
        (AgentRuntimeKind::Codex, "workspace", "CODEX-ACP-OK\n"),
    ] {
        let fixture = Fixture::at(std::env::temp_dir().join(format!("cv-write-acp-{}", &id()[..8])));
        fixture.git();
        let store = &fixture.store;
        let member_id = &fixture.agents[0];
        store.connection.lock().unwrap().execute(
            "UPDATE ma_agents SET runtime_kind=?2 WHERE id=?1",
            [member_id.as_str(), kind.as_str()],
        )?;
        let mut input = fixture.input();
        input.mode = "execution_plan".into();
        input.body = "生成一项仅写入 acp-sample.txt 的正式分工".into();
        let mut draft = fixture.draft();
        let planned = &mut draft.tasks[0];
        planned.description = format!("仅用文件编辑工具新建相对路径 acp-sample.txt，精确写入 {expected:?}。完成后回复文件名和标记。不执行命令、搜索或访问网络，不写其他文件。");
        planned.acceptance_criteria = "文件只含指定一行和一个换行".into();
        planned.verification_command = None;
        planned.write_paths = vec!["acp-sample.txt".into()];
        let chat = fixture.run_input(input, &ScriptedReplies::new(vec![json!({"summary":draft.summary,"tasks":draft.tasks}).to_string()]));
        let plan = chat.execution_plans.first().context("缺少正式分工")?;
        let tasks = store.apply_conversation_plan(&ConversationExecutePlanInput {
            project_id: fixture.project.clone(),
            plan_id: plan.id.clone(),
            client_request_id: format!("acp-{}", plan.id),
        })?;
        let project = store.project(&fixture.project)?;
        let mut task = store.snapshot(&project.id)?.tasks.into_iter().find(|task| task.id == tasks[0]).unwrap();
        task.max_attempts = 1;
        let agent = store.agent_profile(member_id)?;
        let run = store.claim_task(ClaimTaskInput { task_id: task.id.clone(), agent_id: member_id.clone(), lease_seconds: 120 })?;
        let session_manager = SessionManager::open_at(fixture.root.join("sessions.json"), fixture.root.join("events"))?;
        let terminal_host = AgentTerminalHost::new(crate::pty::PtyManager::new(), session_manager.clone());
        let bridge = CollaborationBridge::start(store.clone())?;
        let cancelled = AtomicBool::new(false);
        let done = AtomicBool::new(false);
        let outcome = std::thread::scope(|scope| {
            let run_id = run.id.clone();
            scope.spawn(|| {
                let started = Instant::now();
                let governance = crate::multi_agent::CollaborationGovernance::new(store.clone());
                while !done.load(Ordering::Acquire) {
                    if started.elapsed() > Duration::from_secs(90) {
                        cancelled.store(true, Ordering::Release);
                        break;
                    }
                    let Ok(snapshot) = store.snapshot(&fixture.project) else { break };
                    for item in snapshot.approvals.iter().filter(|item| item.status == "pending" && item.run_id.as_deref() == Some(&run.id)) {
                        let Ok(interventions) = governance.list_interventions() else { continue };
                        if let Some(intervention) = interventions.into_iter().find(|candidate| candidate.metadata["approvalId"] == item.id) {
                            let action = if item.approval_type == "runtime_file_permission" && item.summary.contains("acp-sample.txt") {
                                "approve"
                            } else { "reject" };
                            let _ = governance.resolve(serde_json::from_value(json!({"interventionId":intervention.id,"action":action})).unwrap());
                        }
                    }
                    std::thread::sleep(Duration::from_millis(80));
                }
            });
            let result = crate::runtime_preferences::with_launch_default_for_test(kind.as_str(), mode, || {
                execute_run(store, project, task, agent, run_id, &cancelled, terminal_host, bridge)
            });
            done.store(true, Ordering::Release);
            result
        });
        outcome.with_context(|| format!("{kind:?} isolated fixture {}", fixture.root.display()))?;
        let locator = store.latest_session_locator(&tasks[0])?.context("缺少执行回执")?;
        ensure!(locator["transport"] == "acp" && locator.get("ptyId").is_none());
        ensure!(session_manager.list().iter().all(|session| session.pty_id.is_none()));
        let cwd = Path::new(locator["cwd"].as_str().context("缺少工作树路径")?);
        ensure!(std::fs::read(cwd.join("acp-sample.txt"))? == expected.as_bytes());
        let updated = store.conversation_snapshot(&fixture.project)?;
        ensure!(updated.messages.iter().any(|message| message.run_id.as_deref() == Some(&run.id)
            && message.conversation_id == chat.conversation.id), "原话题未收到真实写入回执");
        eprintln!("{kind:?}: real file verified, transport=acp, pty=none, original_topic=true");
    }
    Ok(())
}

#[test]
#[ignore = "requires installed Codex CLI and Node; local loopback provider"]
fn installed_codex_planner_retains_provider_and_offers_no_tools() -> Result<()> {
    if !isolated_cli_contract("installed_codex_planner_retains_provider_and_offers_no_tools")? { return Ok(()); }
    let root = std::env::temp_dir().join(format!("cvc-{}", &id()[..8]));
    let home = root.join("codex");
    std::fs::create_dir_all(&home)?;
    crate::test_profile::initialize(&root.join("profile"))?;
    let server_file = root.join("fixture.cjs");
    std::fs::write(&server_file,r#"
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
http.createServer(async(req,res)=>{
  if (req.method !== 'POST') { res.writeHead(404);res.end();return; }
  const chunks=[];for await(const c of req) chunks.push(c);
  const payload=JSON.parse(Buffer.concat(chunks)), tools=(payload.tools||[]).map(t=>t.name||t.type);
  fs.writeFileSync(path.join(process.argv[2],'request.json'),JSON.stringify({tools,model:payload.model}));
  if(tools.length || payload.model!=='gpt-5.4') {res.writeHead(400);res.end('unexpected tool or model');return;}
  const item={id:'msg_contract',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Native planning receipt',annotations:[]}]};
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const write=(type, fields)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...fields})+'\n\n');
  write('response.created',{response:{id:'resp_contract',created_at:1,status:'in_progress',output:[]}});
  write('response.output_item.added',{output_index:0,item:{...item,content:[],status:'in_progress'}});
  write('response.output_item.done',{output_index:0,item});
  write('response.completed',{response:{id:'resp_contract',status:'completed',created_at:1,output:[item],usage:{input_tokens:1,output_tokens:1,total_tokens:2}}});
  res.end();
}).listen(0,'127.0.0.1',function(){console.log('http://127.0.0.1:'+this.address().port+'/v1')});
"#)?;
    struct Provider(std::process::Child);
    impl Drop for Provider { fn drop(&mut self) { let _ = self.0.kill(); let _ = self.0.wait(); } }
    let mut provider = Provider(Command::new("node").arg(server_file).arg(&root)
        .stdout(std::process::Stdio::piped()).spawn()?);
    use std::io::{BufRead, BufReader};
    let mut url = String::new();
    BufReader::new(provider.0.stdout.take().unwrap()).read_line(&mut url)?;
    let url = url.trim();
    ensure!(url.starts_with("http://127.0.0.1:"));
    std::fs::write(home.join("config.toml"),format!("model = 'gpt-5.4'\nmodel_provider = 'localcontract'\n[model_providers.localcontract]\nname = 'Local contract'\nbase_url = '{url}'\nwire_api = 'responses'\nenv_key='CREWVELA_ROUTE_AUTH'\n"))?;
    std::env::set_var("CODEX_HOME",&home);
    std::env::set_var("OPENAI_BASE_URL",url);
    std::env::set_var("CREWVELA_ROUTE_AUTH","dummy-local-only");
    let (fixture,mut input,_) = managed_plan_fixture();
    let member = fixture.store.create_agent(serde_json::from_value(json!({"projectId":fixture.project,
        "name":"规划","runtimeKind":"codex","role":"orchestrator"}))?)?;
    input.participant_agent_ids.push(member.id.clone());
    let store = &fixture.store;
    let (round,_) = store.begin_conversation(input)?;
    let turn = prepare_turn(store,&round.id,0,"plan",1,&member.id)?;
    let task = store.snapshot(&fixture.project)?.tasks.into_iter().find(|t| t.id == turn.task_id).unwrap();
    let run = store.claim_task(ClaimTaskInput {task_id:task.id.clone(),agent_id:member.id.clone(),lease_seconds:120})?;
    let host=AgentTerminalHost::new(crate::pty::PtyManager::new(),SessionManager::open_at(root.join("sessions.json"),root.join("events"))?);
    let result=execute_run(store,store.project(&fixture.project)?,task,member,run.id,&AtomicBool::new(false),host,CollaborationBridge::start(store.clone())?);
    let request=std::fs::read_to_string(root.join("request.json")).unwrap_or_default();
    result.with_context(||format!("isolated Codex sample {}, local dispatch {request}",root.display()))?;
    let observed: Value=serde_json::from_str(&request)?;
    ensure!(observed["tools"]==json!([]) && observed["model"]=="gpt-5.4");
    let locator=store.latest_session_locator(&turn.task_id)?.unwrap();
    ensure!(locator["managedTurn"]=="completed" && locator["threadId"].is_string());
    Ok(())
}

// Exercise production collaboration routing with a JSON-RPC subprocess and an isolated test profile.
#[test]
fn managed_native_adapters_resume_the_exact_turn_after_acceptance_and_startup_failures() {
    const ENV: &str = "CREWVELA_MANAGED_NATIVE_TEST_DIR";
    if let Some(root) = std::env::var_os(ENV) {
        let root = Path::new(&root);
        assert!(root.starts_with(std::env::temp_dir()));
        assert_eq!(std::fs::read(root.join("fixture")).unwrap(), b"managed-native-test");
        crate::test_profile::initialize(&root.join("app profile")).unwrap();
        for kind in [AgentRuntimeKind::ClaudeCode, AgentRuntimeKind::Codex] {
            crate::runtime_preferences::set_launch_default(kind.as_str(), "auto").unwrap();
        }
        run_member(root, AgentRuntimeKind::ClaudeCode, RetryCase::Complete);
        run_member(root, AgentRuntimeKind::Codex, RetryCase::Complete);
        run_member(root, AgentRuntimeKind::ClaudeCode, RetryCase::UnknownStop);
        run_member(root, AgentRuntimeKind::Codex, RetryCase::PriorCommitOutsideScope);
        run_member(root, AgentRuntimeKind::ClaudeCode, RetryCase::FormalApproval);
        run_member(root, AgentRuntimeKind::Codex, RetryCase::FormalApproval);
        return;
    }
    let root = std::env::temp_dir().join(format!("cvn-{}", &uuid::Uuid::new_v4().to_string()[..8]));
    let bin = root.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(root.join("fixture"), b"managed-native-test").unwrap();
    let script = bin.join("fixture.cjs");
    std::fs::write(&script, FIXTURE_CLI).unwrap();
    let acp = root.join("fixture-acp.cjs");
    std::fs::write(&acp, FIXTURE_ACP).unwrap();
    let node = which::which("node").unwrap();
    for (name, kind) in [("claude", "claude_code"), ("codex", "codex")] {
        #[cfg(windows)]
        std::fs::write(bin.join(format!("{name}.cmd")), format!("@\"{}\" \"{}\" {kind} %*\r\n", node.display(), script.display())).unwrap();
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            let path = bin.join(name);
            std::fs::write(&path, format!("#!/bin/sh\nexec \"{}\" \"{}\" {kind} \"$@\"\n", node.display(), script.display())).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    let path = std::env::join_paths(std::iter::once(bin).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap()))).unwrap();
    let outcome = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "multi_agent::conversation::tests::managed_native::managed_native_adapters_resume_the_exact_turn_after_acceptance_and_startup_failures", "--nocapture"])
        .env(ENV, &root).env("PATH", path).env("CODEX_HOME", root.join("personal"))
        .env("CREWVELA_TEST_MANAGED_ACP_ADAPTER", acp)
        .env("CODEX_SQLITE_HOME", root.join("personal-index"))
        .env("CODEX_WINDOWS_REGISTERED_CORE", "1")
        .env("CLAUDE_CONFIG_DIR", root.join("claude-home")).output().unwrap();
    assert!(outcome.status.success() && String::from_utf8_lossy(&outcome.stdout).contains("1 passed"),
        "{}\n{}", String::from_utf8_lossy(&outcome.stdout), String::from_utf8_lossy(&outcome.stderr));
    assert!(!root.join("personal").exists() && !root.join("personal-index").exists());
    std::fs::remove_dir_all(root).unwrap();
}

#[derive(Clone, Copy, PartialEq)]
enum RetryCase { Complete, UnknownStop, PriorCommitOutsideScope, FormalApproval }

fn run_member(root: &Path, kind: AgentRuntimeKind, case: RetryCase) {
    let (fixture, mut input, plan_json) = managed_plan_fixture();
    let formal = case == RetryCase::FormalApproval;
    let plan_json = if formal {
        input.managed = false;
        let mut draft = fixture.draft();
        draft.tasks[0].verification_command = Some("node --test src/owned/check.test.js".into());
        json!({"summary":draft.summary,"tasks":draft.tasks}).to_string()
    } else { plan_json };
    let store = &fixture.store;
    let worker_id = &fixture.agents[0];
    store.connection.lock().unwrap().execute("UPDATE ma_agents SET runtime_kind=?2 WHERE id=?1", [worker_id.as_str(), kind.as_str()]).unwrap();
    let chat = fixture.run_input(input, &ScriptedReplies::new(vec![plan_json]));
    let plan = &chat.execution_plans[0];
    let ids = store.apply_conversation_plan_in(&ConversationExecutePlanInput {
        project_id: fixture.project.clone(), plan_id: plan.id.clone(), client_request_id: format!("managed-{}", plan.id),
    }, !formal).unwrap();
    let task_id = &ids[0];
    store.connection.lock().unwrap().execute("UPDATE ma_tasks SET max_attempts=3,retry_backoff_seconds=0 WHERE id=?1", [task_id]).unwrap();
    if kind == AgentRuntimeKind::Codex {
        store.connection.lock().unwrap().execute("UPDATE ma_tasks SET description=description || ?2 WHERE id=?1", [task_id.as_str(), "\n收到的原字符必须是 →°×🐍"]).unwrap();
    }
    let project = store.project(&fixture.project).unwrap();
    let agent = store.agent_profile(worker_id).unwrap();
    let sessions = SessionManager::open_at(root.join(format!("sessions-{}.json", fixture.project)), root.join("event queue")).unwrap();
    let app_session = sessions.create_agent(NewAgentSession {
        project_id: project.id.clone(), agent_id: worker_id.clone(), cwd: project.root_path.clone(),
        runtime_kind: kind.as_str().into(), agent_name: agent.name.clone(), avatar_id: None,
    }).unwrap();
    let pty = crate::pty::PtyManager::new();
    let host = AgentTerminalHost::new(pty.clone(), sessions.clone());
    let bridge = CollaborationBridge::start(store.clone()).unwrap();
    let mut first = None;
    let key = if kind == AgentRuntimeKind::Codex { "threadId" } else { "sessionId" };
    let stages: &[&str] = if formal { &["finish"] } else { &["first", "startup-failure", "finish"] };
    for &stage in stages {
        let runtime_stage = match (case, stage) {
            (RetryCase::PriorCommitOutsideScope, "first") => "first-outside",
            (RetryCase::UnknownStop, "first") => "unknown-stop",
            (RetryCase::FormalApproval, "finish") => "formal-approval",
            _ => stage,
        };
        std::fs::write(root.join("stage"), runtime_stage).unwrap();
        let task = store.snapshot(&project.id).unwrap().tasks.into_iter().find(|task| &task.id == task_id).unwrap();
        let run = store.claim_task(ClaimTaskInput { task_id: task.id.clone(), agent_id: worker_id.clone(), lease_seconds: 120 }).unwrap();
        let approve = formal;
        let run_id = run.id;
        let cancel = AtomicBool::new(false);
        let outcome = std::thread::scope(|scope| {
            let done = Arc::new(AtomicBool::new(false));
            let finished = done.clone();
            let project_id = project.id.clone();
            let approval_run = run_id.clone();
            if approve {
                scope.spawn(move || {
                    let started = Instant::now();
                    while !finished.load(Ordering::Acquire) && started.elapsed() < Duration::from_secs(15) {
                        let snapshot = store.snapshot(&project_id).unwrap();
                        if let Some(approval) = snapshot.approvals.iter().find(|approval| {
                            approval.run_id.as_deref() == Some(&approval_run)
                                && approval.approval_type == "runtime_file_permission"
                                && approval.status == "pending"
                        }) {
                            let governance = crate::multi_agent::CollaborationGovernance::new(store.clone());
                            let intervention = governance.list_interventions().unwrap().into_iter()
                                .find(|item| item.metadata["approvalId"] == approval.id).unwrap();
                            governance.resolve(serde_json::from_value(json!({
                                "interventionId":intervention.id,"action":"approve",
                            })).unwrap()).unwrap();
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(20));
                    }
                });
            }
            let finished = done.clone();
            let cancellation = &cancel;
            // The fixture cannot strand a test in a thirty-minute approval timeout.
            scope.spawn(move || {
                let started = Instant::now();
                while !finished.load(Ordering::Acquire) {
                    if started.elapsed() > Duration::from_secs(20) {
                        cancellation.store(true, Ordering::Release);
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            });
            let result = execute_run(store, project.clone(), task, agent.clone(), run_id, &cancel,
                host.clone(), bridge.clone());
            done.store(true, Ordering::Release);
            result
        });
        let locator = store.latest_session_locator(task_id).unwrap().unwrap_or_else(|| panic!("missing {kind:?} {stage} locator: {outcome:?}"));
        assert_eq!(locator["transport"], "acp");
        assert!(locator.get("ptyId").is_none());
        assert!(sessions.get(&app_session.id).unwrap().pty_id.is_none());
        if formal {
            outcome.unwrap();
            let approvals = store.snapshot(&project.id).unwrap().approvals;
            assert_eq!(approvals.iter().filter(|a| a.approval_type == "runtime_file_permission" && a.status == "approved").count(), 1);
            let cwd = Path::new(locator["cwd"].as_str().unwrap());
            assert!(cwd.join("src/owned/check.test.js").is_file());
            continue;
        }
        if stage == "first" {
            let error = format!("{:#}", outcome.unwrap_err());
            assert!(uuid::Uuid::parse_str(locator[key].as_str().unwrap()).is_ok());
            if case == RetryCase::UnknownStop {
                assert!(error.contains("已保留现场并停止重复派发"), "{kind:?}: {error}");
                assert_eq!(locator["managedTurn"], "dispatched");
                break;
            }
            assert!(error.contains("验收测试文件不存在"), "{kind:?}: {error}");
            assert_eq!(locator["managedLaunchMode"], "auto");
            first = Some(locator);
        } else {
            let original = first.as_ref().unwrap();
            for field in [key, "cwd", "managedBaseline", "managedLaunchMode"] { assert_eq!(locator[field], original[field], "{field}"); }
            if stage == "startup-failure" {
                assert!(outcome.unwrap_err().to_string().contains("后台协议未就绪"));
            } else {
                if case == RetryCase::PriorCommitOutsideScope {
                    let error = outcome.unwrap_err().to_string();
                    assert!(error.contains("超出用户确认目录范围") && error.contains("outside.txt"), "{error}");
                } else { outcome.unwrap(); }
                let history: Value = serde_json::from_slice(&std::fs::read(root.join("resume.json")).unwrap()).unwrap();
                assert_eq!(history["resumed"], original[key]);
                let cwd = Path::new(history["cwd"].as_str().unwrap()).canonicalize().unwrap();
                assert_eq!(cwd, Path::new(original["cwd"].as_str().unwrap()).canonicalize().unwrap());
                assert_eq!(locator["managedTurn"], "completed");
            }
        }
    }
}

const FIXTURE_CLI: &str = r#"
const [kind, ...args] = process.argv.slice(2);
if (args.includes('--version')) { console.log(kind + ' fixture 1.0'); process.exit(0); }
if (kind === 'codex' && args.includes('app-server')) {
  require('node:readline').createInterface({input: process.stdin}).on('line', line => {
    const req = JSON.parse(line);
    if (req.id) console.log(JSON.stringify({id:req.id,result:req.method==='configRequirements/read'?{requirements:null}:{}}));
  });
} else {
  throw Error('collaboration must never launch the interactive CLI');
}
"#;

const FIXTURE_ACP: &str = r#"
const fs = require('node:fs'), path = require('node:path'), { randomUUID } = require('node:crypto');
const codex = process.argv[2] === 'Codex';
const root = process.env.CREWVELA_MANAGED_NATIVE_TEST_DIR;
const stage = fs.readFileSync(path.join(root, 'stage'), 'utf8');
if (process.stdin.isTTY || process.stdout.isTTY) throw Error('ACP must use pipes');
if (stage === 'startup-failure') process.exit(3);
const mode = codex ? 'agent' : 'default';
let sessionId, pendingPrompt, promptCount = 0;
const send = (value) => console.log(JSON.stringify({jsonrpc:'2.0', ...value}));
const result = (id, payload) => send({id, result:payload});
const finish = (id) => {
  if (stage === 'first-outside') {
    fs.writeFileSync('outside.txt', 'outside assigned paths');
    const git = (...args) => require('node:child_process').execFileSync('git', args);
    git('add', 'outside.txt');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'fixture outside scope');
  }
  if (['finish', 'formal-approval'].includes(stage)) {
    fs.mkdirSync('src/owned', {recursive:true});
    fs.writeFileSync('src/owned/check.test.js', "require('node:test')('managed fixture', () => {})");
  }
  send({method:'session/update', params:{sessionId, update:{
    sessionUpdate:'agent_message_chunk', content:{type:'text',text:'fixture done'},
  }}});
  result(id, {stopReason: stage === 'unknown-stop' ? 'max_tokens' : 'end_turn'});
};
require('node:readline').createInterface({input:process.stdin}).on('line', (line) => {
  const request = JSON.parse(line);
  if (request.id === 'permission-1') {
    if (request.result?.outcome?.optionId !== 'allow') throw Error('expected one-time approval');
    finish(pendingPrompt);
    return;
  }
  if (request.method === 'initialize') {
    result(request.id, {protocolVersion:1, agentCapabilities:{loadSession:true,mcpCapabilities:{http:true}},
      agentInfo:{name:'local-acp-fixture',version:'1.0'}});
  } else if (['session/new','session/load'].includes(request.method)) {
    const resumed = request.params.sessionId;
    if (!['first','first-outside','unknown-stop','formal-approval'].includes(stage) && !resumed) throw Error('fresh session on retry');
    const names = request.params.mcpServers.map((server) => server.name);
    if (names.join() !== 'crewvela') throw Error('unexpected scoped MCP configuration');
    sessionId = resumed || randomUUID();
    if (resumed) fs.writeFileSync(path.join(root,'resume.json'),JSON.stringify({resumed,cwd:process.cwd()}));
    if (codex) {
      const sessions = path.join(root,'app profile','config','codex-home','sessions');
      if (path.resolve(process.env.CODEX_HOME) !== path.dirname(sessions)) throw Error('ACP changed CODEX_HOME');
      fs.mkdirSync(sessions,{recursive:true});
      fs.writeFileSync(path.join(sessions,'rollout-'+sessionId+'.jsonl'),
        JSON.stringify({type:'session_meta',payload:{id:sessionId,source:'cli',cwd:process.cwd()}})+'\n');
    }
    result(request.id, {sessionId, modes:{currentModeId:mode,availableModes:[{id:mode,name:mode}]}});
  } else if (request.method === 'session/prompt') {
    if (++promptCount !== 1) throw Error('task was delivered twice');
    const prompt = request.params.prompt.map((part) => part.text).join('');
    if ((stage !== 'formal-approval' && !prompt.includes('本轮为全自动托管')) || (codex && !prompt.includes('→°×🐍'))) throw Error('missing original prompt');
    if (stage === 'formal-approval') {
      pendingPrompt = request.id;
      send({id:'permission-1',method:'session/request_permission',params:{sessionId,toolCall:{
        toolCallId:'write-1',kind:'edit',title:'Write check.test.js',rawInput:{path:'src/owned/check.test.js'},
      },options:[{optionId:'allow',kind:'allow_once',name:'Allow once'},{optionId:'never',kind:'reject_once',name:'Reject'}]}});
    } else finish(request.id);
  }
});
"#;

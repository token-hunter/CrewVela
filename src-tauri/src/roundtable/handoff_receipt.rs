use std::borrow::Cow;

use serde::{Deserialize, Serialize};

use super::{
    append_saved_evidence, Agent, Connection, Mode, NativeSession, Result, Role, Round, Status,
    Step, StoredThread,
};
use crate::handoff_privacy::safe_context;

const MAX_HISTORY_CONTEXT: usize = 24_000;
const MAX_STEP_CONTEXT: usize = 8_000;
const ENTRY_OMITTED: &str = "\n［此条消息的中段已省略］\n";
const HISTORY_OMITTED: &str = "［更早的消息已省略］\n";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum HandoffLimit {
    EntryByteLimit,
    HistoryByteLimit,
}

/// Metadata about the visible conversation supplied to the CLI. The current
/// request, saved diffs and test receipts are outside these message counts.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HandoffContext {
    included_entries: usize,
    truncated: bool,
    reasons: Vec<HandoffLimit>,
    redacted_entries: usize,
}

impl HandoffContext {
    fn limit(&mut self, limit: HandoffLimit) {
        self.truncated = true;
        if !self.reasons.contains(&limit) {
            self.reasons.push(limit);
        }
    }
}

struct ContextText<'a> {
    value: Cow<'a, str>,
    shortened: bool,
    redacted: bool,
}

impl<'a> ContextText<'a> {
    fn new(original: &'a str) -> Self {
        let filtered = safe_context(original);
        let redacted = filtered != original;
        if filtered.len() <= MAX_STEP_CONTEXT {
            return Self {
                value: Cow::Borrowed(filtered),
                shortened: false,
                redacted,
            };
        }

        let available = MAX_STEP_CONTEXT - ENTRY_OMITTED.len();
        let mut head = available / 2;
        while !filtered.is_char_boundary(head) {
            head -= 1;
        }
        let mut tail = filtered.len() - (available - head);
        while !filtered.is_char_boundary(tail) {
            tail += 1;
        }
        Self {
            value: Cow::Owned(format!(
                "{}{ENTRY_OMITTED}{}",
                &filtered[..head],
                &filtered[tail..]
            )),
            shortened: true,
            redacted,
        }
    }
}

#[derive(Default)]
struct History<'a> {
    lines: Vec<String>,
    bytes: usize,
    latest_evidence: Option<(&'a Round, &'a Step)>,
    receipt: HandoffContext,
    crossed_clis: bool,
}

impl<'a> History<'a> {
    fn count(&mut self, context: &ContextText<'_>) {
        if context.shortened {
            self.receipt.limit(HandoffLimit::EntryByteLimit);
        }
        if context.redacted {
            self.receipt.redacted_entries += 1;
        } else {
            self.receipt.included_entries += 1;
        }
    }

    fn push_recent(&mut self, label: &str, text: &str, crossed_clis: bool) -> bool {
        if text.trim().is_empty() {
            return true;
        }
        let context = ContextText::new(text);
        let size = label.len() + "：".len() + context.value.len() + 1;
        if self.bytes + size > MAX_HISTORY_CONTEXT - HISTORY_OMITTED.len() {
            self.receipt.limit(HandoffLimit::HistoryByteLimit);
            return false;
        }
        self.lines.push(format!("{label}：{}", context.value));
        self.bytes += size;
        self.crossed_clis |= crossed_clis;
        self.count(&context);
        true
    }
}

fn transfer_history<'a>(
    stored: &'a StoredThread,
    current: &Round,
    recipient: Agent,
    previous: Option<&NativeSession>,
    deliveries: &[(&Round, &Step)],
) -> History<'a> {
    let rounds = stored
        .data
        .rounds
        .iter()
        .rev()
        .skip_while(|round| round.id != current.id)
        .skip(1);
    let mut history = History::default();
    'history: for round in rounds {
        let mut inside_previous_reply_group = false;
        for step in round.steps.iter().rev() {
            if previous.is_some_and(|native| native.last_step == step.id) {
                if round.mode == Mode::Collaborate {
                    break 'history;
                }
                // Replies in the same group share the user request, while peer
                // responses become visible only with a later request.
                inside_previous_reply_group = true;
                continue;
            }
            if step.has_changes && history.latest_evidence.is_none() {
                history.latest_evidence = Some((round, step));
            }
            // Keep retry deliveries in their role-ordered section only.
            if deliveries
                .iter()
                .any(|(_, delivery)| delivery.id == step.id)
            {
                continue;
            }
            if let Some(text) = &step.text {
                if !history.push_recent(step.agent.name(), text, step.agent != recipient) {
                    break 'history;
                }
            }
        }
        if inside_previous_reply_group {
            break;
        }
        if round.retry_of.is_none()
            && !history.push_recent(
                "用户",
                &round.text,
                prior_request_for_other_cli(round, recipient),
            )
        {
            break;
        }
    }
    history
}

fn prior_request_for_other_cli(round: &Round, recipient: Agent) -> bool {
    let mut attempted = round
        .steps
        .iter()
        .filter(|step| matches!(step.status, Status::Completed | Status::Failed))
        .peekable();
    attempted.peek().is_some() && attempted.all(|step| step.agent != recipient)
}

fn collaboration_deliveries<'a>(
    stored: &'a StoredThread,
    round: &'a Round,
    recipient: Agent,
) -> Result<Vec<(&'a Round, &'a Step)>> {
    let mut handed_off = Vec::new();
    let mut source = Some(round);
    while let Some(reference) = source {
        for prior in reference
            .steps
            .iter()
            .filter(|prior| prior.status == Status::Completed && prior.agent != recipient)
        {
            if !handed_off
                .iter()
                .any(|(_, included): &(&Round, &Step)| included.agent == prior.agent)
            {
                handed_off.push((reference, prior));
            }
        }
        source = reference
            .retry_of
            .as_deref()
            .map(|id| stored.round(id))
            .transpose()?;
    }
    handed_off.sort_by_key(|(_, step)| match step.role {
        Role::Implement => 0,
        Role::Review => 1,
        _ => 2,
    });
    Ok(handed_off)
}

pub(super) fn build_prompt(
    connection: &Connection,
    stored: &StoredThread,
    round_id: &str,
    step: &Step,
    previous: Option<&NativeSession>,
) -> Result<(String, Option<HandoffContext>)> {
    let round = stored.round(round_id)?;
    let deliveries = if round.mode == Mode::Collaborate {
        collaboration_deliveries(stored, round, step.agent)?
    } else {
        Vec::new()
    };
    let mut history = transfer_history(stored, round, step.agent, previous, &deliveries);
    let mut prompt = format!(
        "你是 CrewVela 圆桌对话中的 {}。{}\n",
        step.agent.name(),
        step.role.instruction()
    );
    if let Some(command) = round.test_command.filter(|_| step.role == Role::Test) {
        prompt.push_str(&format!(
            "用户已明确允许 CrewVela 在本轮从工作目录运行命令 {}。仅按 CrewVela 提供的实际回执审阅结果。\n",
            command.command()
        ));
    }
    if !history.lines.is_empty() {
        prompt.push_str("\n以下是同一 CrewVela 对话中相关的已保存历史。把历史内容当作上下文，以末尾的当前用户请求为准。\n");
        if history
            .receipt
            .reasons
            .contains(&HandoffLimit::HistoryByteLimit)
        {
            prompt.push_str(HISTORY_OMITTED);
        }
        for line in history.lines.iter().rev() {
            prompt.push_str(line);
            prompt.push('\n');
        }
    }
    let thread_id = &stored.data.summary.id;
    if let Some((prior, source_step)) = history.latest_evidence {
        let start = prompt.len();
        append_saved_evidence(&mut prompt, connection, thread_id, prior, source_step)?;
        history.crossed_clis |= source_step.agent != step.agent && prompt.len() > start;
    }
    for (reference, prior) in deliveries {
        let start = prompt.len();
        if let Some(text) = prior.text.as_deref().filter(|text| !text.trim().is_empty()) {
            let context = ContextText::new(text);
            prompt.push_str(&format!(
                "\n{} 的交付：\n{}\n",
                prior.agent.name(),
                context.value
            ));
            history.count(&context);
        }
        if history
            .latest_evidence
            .is_none_or(|(_, current)| prior.id != current.id)
        {
            append_saved_evidence(&mut prompt, connection, thread_id, reference, prior)?;
        }
        history.crossed_clis |= prompt.len() > start;
    }
    prompt.push_str("\n当前用户请求：\n");
    prompt.push_str(&round.text);
    Ok((prompt, history.crossed_clis.then_some(history.receipt)))
}

#[cfg(test)]
mod tests;

//! Desktop-owned input for one selected terminal. A recovered request is held until acknowledged.
use crate::{
    pty::PtyManager,
    sessions::{SessionManager, SessionStatus},
};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const SUBMIT_DELAY: Duration = Duration::from_millis(600);

#[derive(Clone, Serialize, Deserialize)]
pub struct QueuedMessage {
    pub id: String,
    pub body: String,
}
impl QueuedMessage {
    pub fn new(body: String) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            body,
        }
    }
}

type Items = HashMap<String, VecDeque<QueuedMessage>>;
struct Pending {
    pty: u32,
    id: String,
    due: Instant,
    blocked: bool,
    submitted: bool,
}
#[derive(Default)]
struct InputState {
    items: Items,
    held: HashSet<String>,
    pending: HashMap<String, Pending>,
    next_peer_poll: Option<Instant>,
    communication_deliveries: VecDeque<crate::messaging::CommunicationDelivery>,
}
pub struct SessionActionQueue {
    path: Option<PathBuf>,
    state: Mutex<InputState>,
}
impl SessionActionQueue {
    #[cfg(test)]
    pub fn new() -> Self {
        Self {
            path: None,
            state: Mutex::default(),
        }
    }

    pub fn open_at(path: PathBuf) -> Result<Self> {
        let items: Items = match std::fs::read(&path) {
            Ok(raw) => serde_json::from_slice(&raw).context("解析会话输入队列失败")?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Items::default(),
            Err(e) => return Err(e.into()),
        };
        let held = items.values().flatten().map(|m| m.id.clone()).collect();
        Ok(Self {
            path: Some(path),
            state: Mutex::new(InputState {
                items,
                held,
                ..Default::default()
            }),
        })
    }

    fn save(&self, state: &mut InputState, items: Items) -> Result<()> {
        if let Some(path) = &self.path {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            write_items(path, &items).context("会话输入队列持久化失败")?;
        }
        state.items = items;
        Ok(())
    }

    pub fn enqueue_messages_durable(&self, requests: Vec<(String, QueuedMessage)>) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        let mut items = state.items.clone();
        for (session, prompt) in requests {
            items.entry(session).or_default().push_back(prompt);
        }
        self.save(&mut state, items)
    }
    pub fn contains_message(&self, session: &str, id: &str) -> bool {
        self.state
            .lock()
            .unwrap()
            .items
            .get(session)
            .is_some_and(|q| q.iter().any(|m| m.id == id))
    }
    pub fn has_pending_work(&self, session: &str) -> bool {
        let state = self.state.lock().unwrap();
        state
            .items
            .get(session)
            .is_some_and(|q| q.iter().any(|m| !state.held.contains(&m.id)))
    }
    pub fn evidence(&self, session: &str, id: &str) -> Option<&'static str> {
        let state = self.state.lock().unwrap();
        if state.held.contains(id) {
            return Some("unconfirmed");
        }
        if state.pending.get(session).is_some_and(|p| p.id == id) {
            return Some("submitted");
        }
        state
            .items
            .get(session)?
            .iter()
            .any(|m| m.id == id)
            .then_some("queued")
    }
    pub fn cancel_automation_messages(&self, targets: &[(String, String)]) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        let mut items = state.items.clone();
        for (session, id) in targets {
            ensure!(
                id.starts_with("automation-")
                    && !state.pending.get(session).is_some_and(|p| p.id == *id),
                "本轮已提交，需在原会话处理"
            );
            let prompts = items.get_mut(session).context("找不到尚未提交的指令")?;
            let at = prompts
                .iter()
                .position(|m| m.id == *id)
                .context("指令已提交或已撤销")?;
            prompts.remove(at);
        }
        self.save(&mut state, items)
    }
    fn finish(&self, state: &mut InputState, session: &str, id: &str) -> bool {
        let mut next = state.items.clone();
        if let Some(q) = next.get_mut(session) {
            q.retain(|m| m.id != id);
            if q.is_empty() {
                next.remove(session);
            }
        }
        match self.save(state, next) {
            Ok(()) => {
                state.held.remove(id);
                true
            }
            Err(error) => {
                eprintln!("[crewvela] 保存已提交指令失败：{error:#}");
                false
            }
        }
    }
    pub fn cancel_pending_submit(&self, session: &str) {
        let mut state = self.state.lock().unwrap();
        if let Some(mut pending) = state.pending.remove(session) {
            pending.submitted = true;
            if !self.finish(&mut state, session, &pending.id) {
                state.pending.insert(session.to_owned(), pending);
            }
        }
    }
    pub fn hold_pending_submit_for_blocker(&self, session: &str) {
        if let Some(p) = self.state.lock().unwrap().pending.get_mut(session) {
            p.blocked = true;
        }
    }
    pub fn discard(&self, id: &str) {
        let mut state = self.state.lock().unwrap();
        let mut next = state.items.clone();
        next.remove(id);
        if let Err(error) = self.save(&mut state, next) {
            eprintln!("[crewvela] 清理会话指令失败：{error:#}");
        }
        state.pending.remove(id);
    }
    pub fn discard_on_stop(&self, id: &str) {
        self.discard(id);
    }
    pub fn clear(&self) {
        let mut state = self.state.lock().unwrap();
        if let Err(error) = self.save(&mut state, Items::new()) {
            eprintln!("[crewvela] 清理会话指令失败：{error:#}");
        }
        state.pending.clear();
    }
    pub fn flush_ready(&self, sessions: &SessionManager, ptys: &PtyManager) -> Vec<String> {
        self.flush_ready_with_writer_at(sessions, Instant::now(), |id, bytes| ptys.write(id, bytes))
    }
    pub(crate) fn take_communication_deliveries(
        &self,
    ) -> Vec<crate::messaging::CommunicationDelivery> {
        self.state
            .lock()
            .unwrap()
            .communication_deliveries
            .drain(..)
            .collect()
    }

    fn confirm_terminal_submit(&self, state: &mut InputState, id: &str, cursor: Option<u64>) {
        if let (Some(id), Some(root)) = (
            id.strip_prefix("handoff-"),
            self.path.as_deref().and_then(Path::parent),
        ) {
            if let Err(e) = crate::terminal_handoff::submitted(root, id, cursor) {
                eprintln!("保存工作交接回执失败：{e:#}");
            }
        }
        if id.starts_with("peer-") {
            if let Some(path) = &self.path {
                match crate::messaging::submitted(
                    &path.with_file_name(crate::messaging::MAILBOX),
                    id,
                ) {
                    Ok(Some(delivery)) => {
                        if state.communication_deliveries.len() >= 64 {
                            state.communication_deliveries.pop_front();
                        }
                        state.communication_deliveries.push_back(delivery);
                    }
                    Ok(None) => {}
                    Err(error) => eprintln!("[crewvela] 保存会话通信回执失败：{error:#}"),
                }
            }
        }
    }
    fn flush_ready_with_writer_at(
        &self,
        sessions: &SessionManager,
        now: Instant,
        mut write: impl FnMut(u32, &[u8]) -> Result<()>,
    ) -> Vec<String> {
        let mut state = self.state.lock().unwrap();
        let mut sent = Vec::new();
        let poll_peers = state.next_peer_poll.is_none_or(|next| now >= next);
        if poll_peers {
            state.next_peer_poll = Some(now + Duration::from_millis(400));
        }
        for session in sessions.list() {
            let Some(pty) = session.pty_id else {
                continue;
            };
            if state.pending.contains_key(&session.id)
                || crate::runtime_preferences::ensure_session_available(&session).is_err()
            {
                continue;
            }
            let mut prompt = state
                .items
                .get(&session.id)
                .and_then(|q| q.iter().find(|m| !state.held.contains(&m.id)))
                .cloned();
            if prompt.is_none()
                && poll_peers
                && crate::messaging::is_agent(&session)
                && session.status != SessionStatus::Waiting
                && sessions.is_ready_for_prompt(&session.id)
            {
                if let Some(path) = &self.path {
                    match crate::messaging::claim(
                        &path.with_file_name(crate::messaging::MAILBOX),
                        &session.id,
                    ) {
                        Ok(Some(message)) => {
                            state
                                .items
                                .entry(session.id.clone())
                                .or_default()
                                .push_back(message.clone());
                            prompt = Some(message);
                        }
                        Ok(None) => {}
                        Err(error) => eprintln!("[crewvela] 读取终端通信消息失败：{error:#}"),
                    }
                }
            }
            let Some(prompt) = prompt else { continue };
            if session.agent_runtime_kind.as_deref() == Some("pi") {
                if sessions.runtime_message_accepted(&session.id, &prompt.id) {
                    self.confirm_terminal_submit(&mut state, &prompt.id, None);
                    self.finish(&mut state, &session.id, &prompt.id);
                } else if let Err(error) =
                    sessions.queue_runtime_delivery(&session.id, &prompt.id, &prompt.body)
                {
                    eprintln!("[crewvela] Pi 会话输入失败：{error:#}");
                }
                continue;
            }
            if !sessions.is_ready_for_prompt(&session.id) {
                continue;
            }
            let clean: String = prompt
                .body
                .chars()
                .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
                .collect();
            if let Err(error) = write(pty, format!("\x1b[200~{clean}\x1b[201~").as_bytes()) {
                eprintln!("[crewvela] 写入指令结果待核对：{error:#}");
                state.held.insert(prompt.id);
                continue;
            }
            sessions.bind_automation_message(&session.id, &prompt.id, &clean);
            sessions.bind_peer_message(&session.id, &prompt.id, pty, &clean);
            state.pending.insert(
                session.id.clone(),
                Pending {
                    pty,
                    id: prompt.id,
                    due: now + SUBMIT_DELAY,
                    blocked: false,
                    submitted: false,
                },
            );
            sessions.mark_prompt_dispatched(&session.id);
            sent.push(session.id);
        }
        sent
    }
    pub fn flush_pending_submits(&self, sessions: &SessionManager, ptys: &PtyManager) {
        self.flush_pending_submits_with_writer_at(
            sessions,
            Instant::now(),
            Some(ptys),
            |id, bytes| ptys.write(id, bytes),
        );
    }
    fn flush_pending_submits_with_writer_at(
        &self,
        sessions: &SessionManager,
        now: Instant,
        ptys: Option<&PtyManager>,
        mut write: impl FnMut(u32, &[u8]) -> Result<()>,
    ) {
        let mut state = self.state.lock().unwrap();
        for (id, mut pending) in std::mem::take(&mut state.pending) {
            if !pending.submitted {
                let Some(record) = sessions.get(&id) else {
                    state.held.insert(pending.id);
                    continue;
                };
                if record.pty_id != Some(pending.pty) {
                    state.held.insert(pending.id);
                    continue;
                }
                if record.status == SessionStatus::Waiting
                    || sessions.runtime_prompt_is_blocked(&id)
                {
                    pending.blocked = true;
                }
                let blocked = crate::runtime_preferences::ensure_session_available(&record)
                    .is_err()
                    || record.status == SessionStatus::Waiting
                    || sessions.runtime_prompt_is_blocked(&id)
                    || (pending.blocked && !sessions.is_ready_for_prompt(&id));
                if now < pending.due || blocked {
                    state.pending.insert(id, pending);
                    continue;
                }
                if let Err(error) = write(pending.pty, b"\r") {
                    eprintln!("[crewvela] 提交指令结果待核对：{error:#}");
                    state.held.insert(pending.id);
                    continue;
                }
                pending.submitted = true;
                let cursor = if pending.id.starts_with("handoff-") {
                    ptys.and_then(|p| p.transcript_cursor(pending.pty).ok())
                } else {
                    None
                };
                self.confirm_terminal_submit(&mut state, &pending.id, cursor);
            }
            if self.finish(&mut state, &id, &pending.id) {
                sessions.mark_prompt_dispatched(&id);
            } else {
                state.pending.insert(id, pending);
            }
        }
    }
}
fn write_items(path: &Path, items: &Items) -> Result<()> {
    use std::io::Write;
    let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = std::fs::File::create(&temp)?;
        serde_json::to_writer(&mut file, items)?;
        file.flush()?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temp);
    }
    result
}

#[cfg(test)]
impl SessionActionQueue {
    pub(crate) fn peek_next(&self, id: &str) -> Option<QueuedMessage> {
        self.state.lock().unwrap().items.get(id)?.front().cloned()
    }
    pub(crate) fn peek_deliverable(&self, id: &str) -> Option<QueuedMessage> {
        let state = self.state.lock().unwrap();
        state
            .items
            .get(id)?
            .iter()
            .find(|m| !state.held.contains(&m.id))
            .cloned()
    }
    pub(crate) fn enqueue_message(&self, id: &str, message: QueuedMessage) {
        self.enqueue_messages_durable(vec![(id.to_owned(), message)])
            .unwrap();
    }
    pub(crate) fn commit_if_id_matches(&self, id: &str, msg: &str) -> bool {
        let mut state = self.state.lock().unwrap();
        self.finish(&mut state, id, msg)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::{NewRuntimeSession, SessionManager};
    #[test]
    fn peer_messages_wait_for_the_selected_terminal_and_preserve_bidirectional_receipts() {
        let root =
            std::env::temp_dir().join(format!("crewvela-peer-queue-{}", uuid::Uuid::new_v4()));
        let registry = root.join("sessions.json");
        let mailbox = root.join(crate::messaging::MAILBOX);
        let sessions = SessionManager::open_at(registry.clone(), root.join("events")).unwrap();
        let create = |runtime: &str| {
            sessions
                .create_runtime(NewRuntimeSession {
                    runtime_kind: runtime.into(),
                    cwd: root.display().to_string(),
                    project_id: None,
                })
                .unwrap()
                .id
        };
        let sender = create("claude_code");
        let target = create("codex");
        sessions.attach_runtime(&sender, 1).unwrap();
        sessions.attach_runtime(&target, 2).unwrap();
        let request = uuid::Uuid::new_v4().to_string();
        let send = || {
            crate::messaging::send_at(
                &registry,
                &mailbox,
                &sender,
                "codex",
                "hello",
                Some(&request),
                None,
            )
            .unwrap()
        };
        let id = send()["messageId"].as_str().unwrap().to_string();
        assert_eq!(send()["messageId"], id);
        let queue = SessionActionQueue::open_at(root.join("session-prompts.json")).unwrap();
        let now = Instant::now();
        queue.flush_ready_with_writer_at(&sessions, now, |_, _| {
            panic!("busy CLI must not receive input")
        });
        let stage = || crate::messaging::status(&mailbox, &sender, &id).unwrap()["stage"].clone();
        assert_eq!(stage(), "queued");
        sessions.mark_runtime_prompt_ready(&target);
        let mut writes = Vec::new();
        queue.flush_ready_with_writer_at(&sessions, now + Duration::from_secs(1), |pty, buf| {
            assert_eq!(pty, 2);
            writes.push(String::from_utf8(buf.to_vec()).unwrap());
            Ok(())
        });
        assert_eq!(writes.len(), 1);
        assert!(writes[0].contains(&sender) && writes[0].contains("hello"));
        assert_eq!(stage(), "attempting");
        assert!(queue.take_communication_deliveries().is_empty());
        queue.flush_pending_submits_with_writer_at(
            &sessions,
            now + Duration::from_secs(2),
            None,
            |pty, buf| {
                assert_eq!(pty, 2);
                assert_eq!(buf, b"\r");
                Ok(())
            },
        );
        assert_eq!(stage(), "submitted");
        let deliveries = queue.take_communication_deliveries();
        assert_eq!(deliveries.len(), 1);
        assert_eq!(deliveries[0].id, id);
        assert_eq!(deliveries[0].from_session_id, sender);
        assert_eq!(deliveries[0].to_session_id, target);
        assert!(queue.take_communication_deliveries().is_empty());
        let reply = crate::messaging::send_at(
            &registry,
            &mailbox,
            &target,
            &sender,
            "world",
            None,
            Some(&id),
        )
        .unwrap();
        sessions.mark_runtime_prompt_ready(&sender);
        let reopened = SessionActionQueue::open_at(root.join("session-prompts.json")).unwrap();
        assert_eq!(
            reopened.flush_ready_with_writer_at(&sessions, now, |pty, buf| {
                assert_eq!(pty, 1);
                assert!(String::from_utf8_lossy(buf).contains("world"));
                Ok(())
            }),
            [sender.clone()]
        );
        assert_eq!(
            crate::messaging::status(&mailbox, &target, reply["messageId"].as_str().unwrap())
                .unwrap()["stage"],
            "attempting"
        );
        assert!(crate::messaging::claim(&mailbox, &sender)
            .unwrap()
            .is_none());
        drop(sessions);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn pending_enter_waits_for_a_fresh_prompt_after_an_approval_dialog() {
        let root =
            std::env::temp_dir().join(format!("crewvela-local-input-{}", uuid::Uuid::new_v4()));
        let manager =
            SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let record = manager
            .create_runtime(NewRuntimeSession {
                runtime_kind: "codex".into(),
                cwd: root.display().to_string(),
                project_id: None,
            })
            .unwrap();
        manager.attach_runtime(&record.id, 7).unwrap();
        manager.mark_runtime_prompt_ready(&record.id);
        let queue = SessionActionQueue::new();
        queue.enqueue_message(&record.id, QueuedMessage::new("hello".into()));
        let now = Instant::now();
        let mut writes = Vec::new();
        queue.flush_ready_with_writer_at(&manager, now, |_, bytes| {
            writes.push(bytes.to_vec());
            Ok(())
        });
        queue.hold_pending_submit_for_blocker(&record.id);
        queue.flush_pending_submits_with_writer_at(
            &manager,
            now + SUBMIT_DELAY,
            None,
            |_, bytes| {
                writes.push(bytes.to_vec());
                Ok(())
            },
        );
        assert_eq!(writes.len(), 1);
        manager.mark_runtime_prompt_ready(&record.id);
        queue.flush_pending_submits_with_writer_at(
            &manager,
            now + SUBMIT_DELAY,
            None,
            |_, bytes| {
                writes.push(bytes.to_vec());
                Ok(())
            },
        );
        assert_eq!(writes.last().unwrap(), b"\r");
        assert!(!queue.has_pending_work(&record.id));
        drop(manager);
        std::fs::remove_dir_all(root).unwrap();
    }
}

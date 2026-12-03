use super::*;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RelatedKind {
    SideChat,
    Subtask,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Origin {
    thread_id: String,
    round_id: Option<String>,
    step_id: Option<String>,
    kind: RelatedKind,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CreateRelated {
    origin: Origin,
    primary: Agent,
}

impl StoredThread {
    pub(super) fn inherit_worktree(&mut self, source: &Self) {
        if let Some(worktree) = &source.worktree {
            self.worktree_owner = Some(source.worktree_owner.clone().unwrap_or_else(|| source.data.summary.id.clone()));
            self.worktree = Some(worktree.clone());
            self.data.summary.worktree = source.data.summary.worktree.clone();
        }
    }
}

impl RoundtableManager {
    pub(crate) fn create_related(&self, request: CreateRelated) -> Result<Thread> {
        let inner = self.lock()?;
        let parent = read_thread(&inner.connection, &request.origin.thread_id)?;
        parent.project_directory(None)?;
        let origin = request.origin;
        let position = if let Some(id) = &origin.round_id {
            let index = parent
                .data
                .rounds
                .iter()
                .position(|round| &round.id == id)
                .context("找不到来源消息")?;
            if let Some(step) = &origin.step_id {
                ensure!(
                    parent.data.rounds[index]
                        .steps
                        .iter()
                        .any(|item| &item.id == step),
                    "找不到来源回复"
                );
            }
            index + 1
        } else {
            ensure!(origin.step_id.is_none(), "缺少来源轮次");
            parent.data.rounds.len()
        };
        let label = match origin.kind {
            RelatedKind::SideChat => "侧聊",
            RelatedKind::Subtask => "子任务",
        };
        let mut child = StoredThread::new(
            parent.data.summary.directory.clone(),
            request.primary,
            &format!("{label} · {}", parent.data.summary.title),
        );
        child.inherited_context = handoff_receipt::inherited_context(
            &parent.data.rounds[..position],
            origin
                .round_id
                .as_deref()
                .map(|id| (id, origin.step_id.as_deref())),
        );
        if child.inherited_context.is_empty() {
            child.inherited_context = parent.inherited_context.clone();
        }
        child.inherit_worktree(&parent);
        child.data.summary.origin = Some(origin);
        save_thread(&inner.connection, &child)?;
        Ok(child.data)
    }
}

use super::*;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum GoalStatus {
    Starting,
    Active,
    Paused,
    Interrupted,
    Blocked,
    Complete,
    BudgetLimited,
    UsageLimited,
    Unverified,
    Ended,
}

impl GoalStatus {
    pub(crate) fn running(self) -> bool {
        matches!(self, Self::Starting | Self::Active)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum GoalAction {
    Start,
    Resume,
    Clear,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Goal {
    pub objective: String,
    pub token_budget: u64,
    pub verification: Option<TestCommand>,
    pub status: GoalStatus,
    pub tokens_used: u64,
    pub time_used_seconds: u64,
    pub action: GoalAction,
    pub native_thread_id: Option<String>,
}

impl Goal {
    pub(crate) fn apply(&mut self, value: &Value) -> Result<()> {
        ensure!(
            value["threadId"].as_str() == self.native_thread_id.as_deref(),
            "Codex 返回了其他会话的目标"
        );
        ensure!(
            value["objective"] == self.objective,
            "Codex 原生目标已被更改"
        );
        self.status = match value["status"].as_str() {
            Some("active") => GoalStatus::Active,
            Some("paused") => GoalStatus::Paused,
            Some("blocked") => GoalStatus::Blocked,
            Some("complete") => GoalStatus::Complete,
            Some("budgetLimited") => GoalStatus::BudgetLimited,
            Some("usageLimited") => GoalStatus::UsageLimited,
            _ => bail!("Codex 返回了未知的目标状态"),
        };
        self.tokens_used = value["tokensUsed"].as_u64().unwrap_or(self.tokens_used);
        self.time_used_seconds = value["timeUsedSeconds"]
            .as_u64()
            .unwrap_or(self.time_used_seconds);
        Ok(())
    }
}

pub(crate) struct LiveGoal {
    pub initial: Goal,
    pub end: Arc<AtomicBool>,
    pub publish: Box<dyn Fn(&Goal) -> Result<()> + Send + Sync>,
}

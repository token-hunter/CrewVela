use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ChatPermission {
    CodexAsk,
    CodexAutoReview,
    CodexFull,
    AntigravityReview,
    AntigravityDefault,
    AntigravityAuto,
    AntigravityTurbo,
    DeepseekReadOnly,
    DeepseekWorkspace,
    DeepseekFull,
    DeepseekAutoReview,
    OpencodeRestrictChanges,
    PiReadOnly,
    PiAskEachTool,
    ClaudeManual,
    ClaudeAcceptEdits,
    ClaudePlan,
    ClaudeAuto,
    ClaudeYolo,
}

impl ChatPermission {
    pub(crate) fn validate(self, runtime: AgentRuntimeKind) -> Result<()> {
        use ChatPermission::*;
        let owner = match self {
            CodexAsk | CodexAutoReview | CodexFull => AgentRuntimeKind::Codex,
            AntigravityReview | AntigravityDefault | AntigravityAuto | AntigravityTurbo => {
                AgentRuntimeKind::Antigravity
            }
            DeepseekReadOnly | DeepseekWorkspace | DeepseekFull | DeepseekAutoReview => {
                AgentRuntimeKind::DeepSeekHarness
            }
            OpencodeRestrictChanges => AgentRuntimeKind::OpenCode,
            PiReadOnly | PiAskEachTool => AgentRuntimeKind::Pi,
            ClaudeManual | ClaudeAcceptEdits | ClaudePlan | ClaudeAuto | ClaudeYolo => {
                AgentRuntimeKind::ClaudeCode
            }
        };
        ensure!(owner == runtime, "权限选项不属于当前 Agent");
        ensure!(
            self != DeepseekAutoReview,
            "当前 DeepSeek Harness ACP 未确认可用的自动审查插件"
        );
        Ok(())
    }

    pub(super) fn claude_mode(self) -> Option<&'static str> {
        use ChatPermission::*;
        match self {
            ClaudeManual => Some("default"),
            ClaudeAcceptEdits => Some("acceptEdits"),
            ClaudePlan => Some("plan"),
            ClaudeAuto => Some("auto"),
            ClaudeYolo => Some("bypassPermissions"),
            _ => None,
        }
    }
}

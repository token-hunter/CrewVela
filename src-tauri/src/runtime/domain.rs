use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentRuntimeKind {
    ClaudeCode,
    Codex,
    KimiCode,
    /// Historical persistence sentinel only; no executable adapter remains.
    #[serde(rename = "minimax_code")]
    MiniMaxCode,
    #[serde(rename = "mcode_cli")]
    MCodeCli,
    Pi,
    OhMyPi,
    #[serde(rename = "opencode")]
    OpenCode,
    #[serde(rename = "claude_chat")]
    ClaudeChat,
    #[serde(rename = "kimi_chat")]
    KimiChat,
    #[serde(rename = "pi_chat")]
    PiChat,
    #[serde(rename = "codex_chat")]
    CodexChat,
    #[serde(rename = "opencode_chat")]
    OpenCodeChat,
    #[serde(rename = "deepseek_harness", alias = "deep_seek_harness")]
    DeepSeekHarness,
    #[serde(rename = "zcode", alias = "z_code")]
    ZCode,
    #[serde(rename = "zcode_cli", alias = "z_code_cli")]
    ZCodeCli,
    Antigravity,
    /// Historical unknown runtimes remain readable but are never executable.
    #[serde(other)]
    Unsupported,
}
impl AgentRuntimeKind {
    pub fn is_retired(self) -> bool {
        matches!(self, Self::OhMyPi | Self::MiniMaxCode | Self::Unsupported
            | Self::ClaudeChat | Self::KimiChat | Self::PiChat | Self::CodexChat
            | Self::OpenCodeChat | Self::DeepSeekHarness | Self::ZCode)
    }

    pub fn ensure_available(self) -> anyhow::Result<()> {
        crate::runtime_preferences::ensure_available(self)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::ClaudeCode => "claude_code",
            Self::Codex => "codex",
            Self::KimiCode => "kimi_code",
            Self::MiniMaxCode => "minimax_code",
            Self::MCodeCli => "mcode_cli",
            Self::Pi => "pi",
            Self::OhMyPi => "oh_my_pi",
            Self::OpenCode => "opencode",
            Self::ClaudeChat => "claude_chat",
            Self::KimiChat => "kimi_chat",
            Self::PiChat => "pi_chat",
            Self::CodexChat => "codex_chat",
            Self::OpenCodeChat => "opencode_chat",
            Self::DeepSeekHarness => "deepseek_harness",
            Self::ZCode => "zcode",
            Self::ZCodeCli => "zcode_cli",
            Self::Antigravity => "antigravity",
            Self::Unsupported => "unsupported",
        }
    }
}

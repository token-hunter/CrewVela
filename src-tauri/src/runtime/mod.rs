mod domain;
mod detection;
pub(crate) mod models;
pub(crate) mod zcode;
mod terminal;

pub use domain::AgentRuntimeKind;
pub use detection::{check_runtime_updates, probe_all_runtimes, upgrade_runtime, RuntimeProbe, RuntimeUpgradeReceipt};
pub(crate) use detection::{command_for_path, probe_runtime_kind, resolve_runtime_executable, resolve_runtime_executable_checked, version_number, version_is_newer};
pub(crate) use terminal::{external_command_path, interactive_runtime_prompt_ready, interactive_runtime_prompt_blocked, interactive_runtime_prompt_busy, codex_native_update_prompt, codex_terminal_state};
#[cfg(windows)]
pub(crate) use terminal::git_bash_executable;

pub(crate) use terminal::strip_terminal_control_sequences;

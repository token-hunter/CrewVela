param([string]$Executable)

$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
if (-not $Executable) { $Executable = Join-Path $repo 'src-tauri/target/release/CrewVela.exe' }
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('crewvela-roundtable-queue-ui-' + [Guid]::NewGuid().ToString('N'))

# Seed only data read by the isolated window. SQLite is bundled with the project's Node 24.
$seed = @'
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = process.argv[2];
const config = join(root, "config");
const directory = join(root, "demo-project");
mkdirSync(root);
mkdirSync(config);
mkdirSync(directory);
writeFileSync(join(root, ".crewvela-test-profile"), "crewvela-isolated-test-v1\n", { flag: "wx" });

const summary = {
  id: "native-queue-fixture",
  title: "圆桌桌面验收记录",
  directory,
  primary: "claude_code",
  updatedAt: Date.now(),
};
const document = {
  data: {
    ...summary,
    rounds: [{
      id: "round-1", requestId: "request-1", text: "请接手 CSV 导出修复",
      primary: "claude_code", mode: "reply", status: "completed", createdAt: summary.updatedAt,
      handoff: { from: "codex", to: "claude_code" }, retryOf: null,
      steps: [{
        id: "step-1", agent: "claude_code", role: "reply", status: "completed",
        text: "已接手", error: null, hasChanges: false, changesNote: null,
        handoffContext: {
          includedEntries: 3, truncated: true, redactedEntries: 1,
          reasons: ["entry_byte_limit", "history_byte_limit"],
        },
      }],
    }],
    pendingMessages: [{
      id: "pending-1", text: "待发验收：检查空表表头", primary: "claude_code",
      recipients: ["codex", "antigravity"], mode: "collaborate", testCommand: "node --test",
    }],
    queuePaused: true,
    queuePauseReason: "应用曾退出，待发消息需要手动继续。",
  },
  native: {},
};
const db = new DatabaseSync(join(config, "roundtable.db"));
db.exec(`CREATE TABLE roundtable_threads (
  id TEXT PRIMARY KEY NOT NULL, directory_key TEXT NOT NULL, updated_at INTEGER NOT NULL,
  pending INTEGER NOT NULL, summary TEXT NOT NULL, document TEXT NOT NULL
)`);
db.prepare("INSERT INTO roundtable_threads VALUES (?, ?, ?, ?, ?, ?)")
  .run(summary.id, directory.replaceAll("\\", "/").toLowerCase(), summary.updatedAt, 0, JSON.stringify(summary), JSON.stringify(document));
db.close();
'@

function Get-Descendants {
    $process.Refresh()
    if ($process.HasExited) { throw 'The isolated desktop process exited.' }
    if ($process.MainWindowHandle -eq 0) { return }
    $window = [Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
    return $window.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
}

function Wait-Control([scriptblock]$Matches, [string]$Description, [int]$TimeoutSeconds = 20, [switch]$AllowMissing) {
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $match = Get-Descendants | Where-Object $Matches | Select-Object -First 1
        if ($match) { return $match }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not $AllowMissing) { throw "Timed out waiting for $Description." }
}

$process = $null
try {
    $seed | node --input-type=module - $sandbox
    if ($LASTEXITCODE -ne 0) { throw 'Could not seed the isolated roundtable database.' }
    $record = & (Join-Path $repo 'scripts/start-isolated-test.ps1') -Executable $Executable -DataDirectory $sandbox
    $process = Get-Process -Id $record.ProcessId
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $null = Wait-Control { $_.Current.Name -eq '运行时不可用' } 'the isolated runtime status'
    $shell = New-Object -ComObject WScript.Shell
    if (-not $shell.AppActivate($process.Id)) { throw 'Could not activate the isolated test window.' }
    $nav = Wait-Control {
        $_.Current.Name -eq '圆桌对话' -and $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button
    } 'the Roundtable navigation button'
    $project = Join-Path $sandbox 'demo-project'
    $directoryButton = { $_.Current.Name -eq '选择目录' -and $_.Current.HelpText -eq $project }
    $opened = $null
    # The history popup closes on blur. Refresh the row after WebView2 focus
    # changes and verify the binding even if the row vanishes during Invoke.
    for ($attempt = 1; $attempt -le 6 -and -not $opened; $attempt++) {
        $nav.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        $thread = Wait-Control {
            $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and $_.Current.Name -like '圆桌桌面验收记录*'
        } 'the seeded history row' 1 -AllowMissing
        if ($thread) {
            try { $thread.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
            catch {
                # UIA_E_ELEMENTNOTAVAILABLE can also arrive after the click closes the menu.
                if ($_.Exception.InnerException.HResult -ne -2147220991) { throw }
            }
        }
        $opened = Wait-Control $directoryButton 'the bound project directory' 1 -AllowMissing
    }
    if (-not $opened) { throw 'Could not open the seeded history row and bind its project directory.' }
    $null = Wait-Control { $_.Current.Name -eq '待发验收：检查空表表头' } 'the queued message'
    $resume = Wait-Control { $_.Current.Name -eq '继续队列' } 'the resume control'
    if (-not $resume.Current.IsEnabled) { throw 'The queue resume control is unexpectedly unavailable.' }
    $controls = Get-Descendants | ForEach-Object { $_.Current.Name }
    $text = ($controls -join ' ') -replace '\s+', ' '
    foreach ($label in @('1 条待发送', '队列已暂停', 'node --test', '接力上下文 3 条历史', '另有 1 条因含敏感内容已隐藏',
        '单条内容过长，保留首尾', '超出历史传递长度，省略较早内容')) {
        if (-not $text.Contains($label)) { throw "The packaged window is missing $label." }
    }
    Write-Output 'PASS: packaged WebView opened the saved Roundtable and displayed the paused queue and per-agent handoff receipt.'
} finally {
    if ($process) {
        $process.Refresh()
        if (-not $process.HasExited) { $process.Kill(); $process.WaitForExit(5000) | Out-Null }
    }
}

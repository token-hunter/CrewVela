param([string]$Executable)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
if (!$Executable) { $Executable = Join-Path $repo 'src-tauri/target/release/CrewVela.exe' }
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('crewvela-cli-only-' + [guid]::NewGuid().ToString('N'))
$config = New-Item -ItemType Directory -Path (Join-Path $sandbox 'config') -Force
$project = New-Item -ItemType Directory -Path (Join-Path $sandbox 'project')
[IO.File]::WriteAllText((Join-Path $sandbox '.crewvela-test-profile'), "crewvela-isolated-test-v1`n")
$seed = @{ version=1; projects=@(@{id='demo'; name='Test project'; path=$project.FullName; badgeColor='blue'; createdAt=1; updatedAt=1}) }
$seed | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $config.FullName 'projects.json') -Encoding utf8NoBOM
$record = & (Join-Path $repo 'scripts/start-isolated-test.ps1') -Executable $Executable -DataDirectory $sandbox
$process = Get-Process -Id $record.ProcessId
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
function Read-Controls {
    $process.Refresh()
    if ($process.HasExited) { throw 'Isolated window exited unexpectedly' }
    $handle = $process.MainWindowHandle
    if ($handle -eq [IntPtr]::Zero) { return }
    $window = [Windows.Automation.AutomationElement]::FromHandle($handle)
    $window.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
}
function Wait-Button([string]$name) {
    $deadline = [datetime]::UtcNow.AddSeconds(15)
    do {
        $button = Read-Controls | Where-Object {
            $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and $_.Current.Name -eq $name
        } | Select-Object -First 1
        if ($button) { return $button }
        Start-Sleep -Milliseconds 150
    } while ([datetime]::UtcNow -lt $deadline)
    throw "Missing button: $name"
}
function Press([string]$name) {
    $button = Wait-Button $name
    $pattern = $null
    if ($button.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $pattern.Invoke(); return }
    if ($button.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) { $pattern.Expand(); return }
    if ($button.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { $pattern.Toggle(); return }
    throw "No supported activation pattern for $name"
}
try {
    Press '设置'
    $null = Wait-Button '关闭设置'
    $names = @(Read-Controls | ForEach-Object { $_.Current.Name })
    if ($names -notcontains '搜索设置' -or $names -contains '运行环境') { throw 'Unexpected settings navigation' }
    Press '关闭设置'
    Press '独立会话与终端'
    Press '选择 Agent'
    $null = Wait-Button '管理 Agent'
    $names = @(Read-Controls | ForEach-Object { $_.Current.Name })
    foreach ($cli in 'Claude Code','Codex','Kimi Code','OpenCode','Pi','ZCode CLI','Antigravity CLI','MiniMax Code') {
        if ($names -notcontains $cli) { throw "Missing CLI: $cli" }
    }
    $retired = '原生聊天','Claude Code Chat','Codex Chat','Kimi Code Chat','OpenCode Chat','Pi Chat','DeepSeek Harness','ZCode Desktop'
    if ($names | Where-Object { $_ -in $retired }) { throw 'Retired chat in the launcher' }
    Press '管理 Agent'
    $null = Wait-Button '检查更新'
    $names = @(Read-Controls | ForEach-Object { $_.Current.Name })
    if (($names | Where-Object { $_ -eq '安装与版本' }).Count -ne 8) { throw 'Expected eight CLI installer entries' }
    if ($names | Where-Object { $_ -in $retired -or $_ -like '原生聊天 Agent*' }) { throw 'Retired chat in management' }
    Write-Output 'PASS: packaged launcher and management list eight CLIs, and Settings has no runtime page.'
} finally {
    $process.Refresh()
    if (!$process.HasExited) { $process.Kill(); $process.WaitForExit(5000) | Out-Null }
}

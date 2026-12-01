param([string]$Executable)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
if (-not $Executable) { $Executable = Join-Path $repo 'src-tauri/target/release/CrewVela.exe' }
$sandboxDirectory = Join-Path ([IO.Path]::GetTempPath()) ('crewvela-roundtable-ui-' + [Guid]::NewGuid().ToString('N'))
$record = & (Join-Path $repo 'scripts/start-isolated-test.ps1') -Executable $Executable -DataDirectory $sandboxDirectory
$process = Get-Process -Id $record.ProcessId
try {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $deadline = [DateTime]::UtcNow.AddSeconds(35)
    do {
        $process.Refresh()
        if ($process.HasExited) { throw 'The isolated desktop process exited before its home page appeared.' }
        if ($process.MainWindowHandle -ne 0) {
            $window = [Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
            $controls = $window.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
            $names = @($controls | ForEach-Object { $_.Current.Name })
            $text = $names -join ' '
            if ($text.Contains('圆桌对话') -and $text.Contains('主 Agent') -and $text.Contains('回复成员')) {
                $buttonType = [Windows.Automation.ControlType]::Button
                $settings = $controls | Where-Object { $_.Current.Name -eq '设置' -and $_.Current.ControlType -eq $buttonType } | Select-Object -First 1
                if (-not $settings) { throw 'Native settings entry is missing.' }
                $invokePattern = $settings.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
                $invokePattern.Invoke()
                $dialogDeadline = [DateTime]::UtcNow.AddSeconds(12)
                do {
                    $descendants = $window.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
                    $names = @($descendants | ForEach-Object { $_.Current.Name })
                    if ($names -contains '搜索设置' -and $names -contains '关闭设置') {
                        Write-Output 'PASS: packaged Windows WebView shows Roundtable, primary agent and recipients; the native settings button opens the searchable settings dialog.'
                        return
                    }
                    Start-Sleep -Milliseconds 250
                } while ([DateTime]::UtcNow -lt $dialogDeadline)
                throw 'The native settings button did not open settings.'
            }
        }
        Start-Sleep -Milliseconds 350
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'The packaged Roundtable controls were not found in the native accessibility tree.'
} finally {
    $process.Refresh()
    if (-not $process.HasExited) { $process.Kill(); $process.WaitForExit(5000) | Out-Null }
}

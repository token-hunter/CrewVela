$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Send-Frame($frame) {
    [Console]::WriteLine(($frame | ConvertTo-Json -Compress))
}

$engine = $null
$failure = 'unavailable'
try {
    Add-Type -AssemblyName System.Speech
    $language = [Globalization.CultureInfo]::GetCultureInfo($env:CREWVELA_SPEECH_LANGUAGE)
    $recognizers = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
    $recognizer = $recognizers | Where-Object { $_.Culture.Name -eq $language.Name } | Select-Object -First 1
    if (-not $recognizer) {
        $recognizer = $recognizers | Where-Object {
            $_.Culture.TwoLetterISOLanguageName -eq $language.TwoLetterISOLanguageName
        } | Select-Object -First 1
    }
    if (-not $recognizer) {
        Send-Frame @{ type = 'error'; code = 'language' }
        return
    }

    $engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($recognizer)
    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    $failure = 'microphone'
    $engine.SetInputToDefaultAudioDevice()
    $null = Register-ObjectEvent $engine SpeechRecognized -SourceIdentifier 'SpeechRecognized'
    $null = Register-ObjectEvent $engine RecognizeCompleted -SourceIdentifier 'RecognizeCompleted'
    $reader = [IO.StreamReader]::new([Console]::OpenStandardInput())
    $control = $reader.ReadLineAsync()
    $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
    Send-Frame @{ type = 'ready' }
    $failure = 'unavailable'
    $segments = [Collections.Generic.List[string]]::new()
    $stopping = $false
    while ($true) {
        if (-not $stopping -and $control.IsCompleted) {
            if ($control.Result -ne 'stop') { return }
            $stopping = $true
            $engine.RecognizeAsyncStop()
        }
        $event = Wait-Event -Timeout 1
        if (-not $event) { continue }
        Remove-Event -EventIdentifier $event.EventIdentifier
        switch ($event.SourceIdentifier) {
            'SpeechRecognized' { $segments.Add($event.SourceEventArgs.Result.Text) }
            'RecognizeCompleted' {
                if ($event.SourceEventArgs.Error) { throw $event.SourceEventArgs.Error }
                $separator = if ($language.TwoLetterISOLanguageName -eq 'zh') { '' } else { ' ' }
                Send-Frame @{ type = 'result'; text = ($segments -join $separator) }
                return
            }
        }
    }
} catch {
    Send-Frame @{ type = 'error'; code = $failure }
} finally {
    if ($engine) { $engine.Dispose() }
}

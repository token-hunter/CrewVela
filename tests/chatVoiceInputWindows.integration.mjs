import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

assert.equal(process.platform, "win32", "Requires desktop Windows speech components.");
const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const source = await readFile(new URL("../src-tauri/src/voice_input/windows.ps1", import.meta.url), "utf8");
const microphone = "$engine.SetInputToDefaultAudioDevice()";
assert.ok(source.includes(microphone));
// Only replace the input device. The production recognizer and event loop
// receive real audio without opening the user's microphone.
const fixture = source.replace(microphone, `
    $wav = [IO.MemoryStream]::new()
    $synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    $voice = $synth.GetInstalledVoices($language) | Select-Object -First 1
    $synth.SelectVoice($voice.VoiceInfo.Name)
    $synth.SetOutputToWaveStream($wav)
    $synth.Speak('你好，欢迎使用语音输入功能。')
    $synth.Dispose()
    $wav.Position = 0
    $engine.SetInputToWaveStream($wav)
`);

const encoded = Buffer.from(fixture, "utf16le").toString("base64");
const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
  env: { ...process.env, CREWVELA_SPEECH_LANGUAGE: "zh-CN" },
});
let output = "";
let error = "";
child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
child.stderr.setEncoding("utf8").on("data", chunk => { error += chunk; });
const timeout = setTimeout(() => child.kill(), 15_000);
try {
  const [status] = await once(child, "close");
  assert.equal(status, 0, output + error);
  const frames = output.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.deepEqual(frames.map(frame => frame.type), ["ready", "result"], output + error);
  assert.match(frames[1].text, /欢迎使用语音输入功能/, output);
  console.log("PASS: local Windows recognizer transcribed synthesized Mandarin using the production event loop");
} finally {
  clearTimeout(timeout);
}

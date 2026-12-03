import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { link, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [executable, archive, model] = process.argv.slice(2).map(file => resolve(file));
assert.ok(executable && archive && model, "Pass the Windows desktop EXE, native engine archive, and pinned GGUF");
const engineBytes = await readFile(archive);
const app = await readFile(executable);
assert.ok(app.includes(engineBytes), "The desktop EXE must embed the native engine");
const modelHeader = (await readFile(model)).subarray(0, 4096);
assert.ok(!app.includes(modelHeader), "The desktop EXE must omit the model weights");

const root = await mkdtemp(join(tmpdir(), "crewvela-local-voice-"));
try {
  const folder = join(root, "transcribe-native-windows-x86_64-cpu-vulkan");
  execFileSync("tar", ["-xzf", archive, "-C", root], { windowsHide: true });
  const copy = join(root, "语音模型.gguf");
  await link(model, copy);
  const wave = join(root, "sample.wav");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "Add-Type -AssemblyName System.Speech",
    "$speaker = [System.Speech.Synthesis.SpeechSynthesizer]::new()",
    "$speaker.SelectVoice('Microsoft Huihui Desktop')",
    "$speaker.SetOutputToWaveFile($env:CREWVELA_SPEECH_WAVE)",
    "$speaker.Speak('你好，欢迎使用语音输入功能。')",
    "$speaker.Dispose()",
  ].join("\n");
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { windowsHide: true, env: { ...process.env, CREWVELA_SPEECH_WAVE: wave } });
  const input = execFileSync("ffmpeg", ["-v", "error", "-i", wave, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], { windowsHide: true });
  const args = ["--chat-voice-worker", folder, copy];
  const result = spawnSync(executable, args, { input, encoding: "utf8", timeout: 45_000, windowsHide: true });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  assert.match(result.stdout, /语音输入功能/);
  const silence = spawnSync(executable, args, { input: Buffer.alloc(64_000), encoding: "utf8", timeout: 10_000, windowsHide: true });
  assert.equal(silence.status, 0);
  assert.equal(silence.stdout, "");
  console.log("PASS: engine embedded, model excluded, offline Mandarin transcription from the built executable, silence ignored");
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}

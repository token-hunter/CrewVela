import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const version = "0.4.1";
const packages = {
  "win32-x64": ["windows-x86_64-cpu-vulkan", "272eb97795048ccb557c85bb9dd44c9e530e1c928443114c39816a8a5f76269d"],
  "darwin-arm64": ["macos-arm64-metal", "7369e36dc2a5fc5d52eee5766fa03ad22d3f533c8688bf1deccf3ffdc202ea24"],
  "darwin-x64": ["macos-x86_64-cpu", "513a3976a2f0ebc0666c9670551e96c226e39ed14090a51f2efa0874f41258d8"],
};

async function digest(file) {
  const sha = createHash("sha256");
  try {
    for await (const chunk of createReadStream(file)) sha.update(chunk);
    return sha.digest("hex");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

export async function prepareVoiceEngine(root, args) {
  const index = args.indexOf("--target");
  const target = index < 0 ? args.find(arg => arg.startsWith("--target="))?.split("=")[1] : args[index + 1];
  const platform = target ? (target.includes("apple-darwin") ? "darwin" : target.includes("windows") ? "win32" : "") : process.platform;
  const arch = target ? (target.startsWith("aarch64") ? "arm64" : target.startsWith("x86_64") ? "x64" : "") : process.arch;
  const selected = packages[`${platform}-${arch}`];
  if (!selected) return;
  const [lane, expected] = selected;
  const file = `transcribe-native-${version}-${lane}.tar.gz`;
  const archive = join(root, "src-tauri", "target", "voice-engine", file);
  await mkdir(dirname(archive), { recursive: true });
  if (await digest(archive) !== expected) {
    const partial = `${archive}.${randomUUID()}.tmp`;
    try {
      console.log(`Preparing local voice runtime (${lane})`);
      execFileSync(process.platform === "win32" ? "curl.exe" : "curl", [
        "--fail", "--location", "--silent", "--show-error", "--retry", "2", "--max-time", "180",
        "--output", partial, `https://github.com/handy-computer/transcribe.cpp/releases/download/v${version}/${file}`,
      ], { stdio: "inherit", windowsHide: true });
      if (await digest(partial) !== expected) throw Error("Local voice runtime SHA-256 mismatch");
      await rename(partial, archive);
    } finally {
      await rm(partial, { force: true });
    }
  }
  process.env.CREWVELA_VOICE_ENGINE_ARCHIVE = archive;

  if (platform === "darwin" && args[0] === "build" && !args.includes("--no-bundle")) {
    // Framework placement lets Tauri sign the native libraries along with the app.
    const directory = join(dirname(archive), `transcribe-native-${lane}`);
    execFileSync("tar", ["-xzf", archive, "-C", dirname(archive)]);
    const libraries = ["libtranscribe.dylib", "libggml.dylib", "libggml-base.dylib", "libggml-cpu.dylib"];
    if (arch === "arm64") libraries.push("libggml-metal.dylib");
    const config = join(dirname(archive), `mac-voice-${arch}.json`);
    await writeFile(config, JSON.stringify({
      bundle: { macOS: {
        frameworks: libraries.map(file => join(directory, file)),
        files: { "Resources/voice-engine-licenses": join(directory, "licenses") },
      } },
    }));
    args.splice(args.indexOf("--") < 0 ? args.length : args.indexOf("--"), 0, "--config", config);
    delete process.env.CREWVELA_VOICE_ENGINE_ARCHIVE;
  }
}

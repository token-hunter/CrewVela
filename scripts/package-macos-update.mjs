import { execFileSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

if (process.platform !== "darwin") throw Error("Build the macOS updater archive on macOS.");
const base = resolve(process.env.CARGO_TARGET_DIR ?? "src-tauri/target");
const bundle = join(base, "aarch64-apple-darwin/release/bundle/macos");
const app = "CrewVela.app";
const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const path = join(bundle, `CrewVela-${version}-macos-aarch64.app.tar.gz`);
if (!(await stat(join(bundle, app, "Contents/Info.plist"))).isFile()) throw Error("Build the macOS application first.");
execFileSync("/usr/bin/tar", ["-czf", path, "-C", bundle, app], {
  env: { ...process.env, COPYFILE_DISABLE: "1" },
  stdio: "inherit",
});
console.log(path);

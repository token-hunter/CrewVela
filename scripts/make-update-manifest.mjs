import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const [tag, ...packages] = process.argv.slice(2);
if (!tag || packages.length === 0 || !/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta(?:\.(?:0|[1-9]\d*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/.test(tag)) {
  throw Error("Usage: node scripts/make-update-manifest.mjs <version tag> <signed NSIS .exe or macOS .app.tar.gz>...");
}

const platforms = {};
for (const file of packages) {
  const name = basename(file);
  let targets;
  if (/^CrewVela[-_][A-Za-z0-9.+_-]+[-_]x64-setup\.exe$/i.test(name)) {
    targets = ["windows-x86_64"];
  } else {
    const arch = /^CrewVela[-_][A-Za-z0-9.+_-]+[-_](aarch64|arm64|x86_64|x64|universal)\.app\.tar\.gz$/i.exec(name)?.[1].toLowerCase();
    if (!arch) throw Error(`Expected an architecture-specific CrewVela update package: ${name}`);
    targets = arch === "universal" ? ["darwin-aarch64", "darwin-x86_64"]
      : arch === "arm64" || arch === "aarch64" ? ["darwin-aarch64"] : ["darwin-x86_64"];
  }
  const metadata = await stat(file);
  if (!metadata.isFile() || metadata.size === 0 || metadata.size > 512 * 1024 * 1024) {
    throw Error(`Unexpected update package size: ${name}`);
  }
  const signature = (await readFile(file + ".sig", "utf8")).trim();
  if (!/^[a-zA-Z0-9+/]+={0,2}$/.test(signature)) throw Error(`Invalid Tauri updater signature: ${name}`);
  for (const target of targets) {
    if (platforms[target]) throw Error(`Duplicate update package for ${target}`);
    platforms[target] = { url: `https://github.com/token-hunter/CrewVela/releases/download/${tag}/${name}`, signature };
  }
}

const output = join(dirname(packages[0]), "crewvela-update.json");
await writeFile(output, JSON.stringify({ version: tag.replace(/^v/, ""), platforms }, null, 2) + "\n");
console.log(output);

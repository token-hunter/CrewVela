// One short-lived, offline AgentMemory worker per operation. Serialize the
// complete load/update/flush sequence, including calls from another window.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const data = process.env.AGENTMEMORY_DATA_DIR;
const lock = globalThis.crewvelaMemoryLock = new DatabaseSync(join(data, "access.sqlite"));
lock.exec("PRAGMA busy_timeout=3000; BEGIN IMMEDIATE;");
const file = process.env.STANDALONE_PERSIST_PATH;
if (existsSync(file)) {
  const db = JSON.parse(readFileSync(file, "utf8"));
  if (!db || typeof db !== "object" || Array.isArray(db)
      || Object.values(db).some(row => !row || typeof row !== "object" || Array.isArray(row))) {
    throw new Error("Invalid local memory store");
  }
}
// The standalone CLI otherwise probes a daemon on port 3111.
globalThis.fetch = async () => { throw new Error("CrewVela local storage only"); };
await import(pathToFileURL(join(process.cwd(), "node_modules/@agentmemory/mcp/bin.mjs")).href);

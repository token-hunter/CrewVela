import { closeSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

export function enterBrowserTool(directory) {
  const active = join(directory, `bot-browser-active-${process.pid}-${randomUUID()}`);
  closeSync(openSync(active, "wx", 0o600));
  const leave = () => unlinkSync(active);
  try {
    let owner;
    try {
      owner = JSON.parse(readFileSync(join(directory, "bot-browser-handoff.json"), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return leave;
      throw error;
    }
    if (Number.isSafeInteger(owner.pid) && owner.pid > 0) {
      try { process.kill(owner.pid, 0); }
      catch (error) { if (error.code === "ESRCH") return leave; }
    }
    throw new Error("用户正在接管 CrewVela 浏览器。请等待归还后再操作。");
  } catch (error) {
    leave();
    throw error;
  }
}

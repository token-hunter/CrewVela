import { createConnection } from "node:net";
import { pathToFileURL } from "node:url";

function send(frame) {
  process.stdout.write(JSON.stringify(frame) + "\n");
}

function fail(message) {
  const error = new Error(message);
  error.userMessage = message;
  throw error;
}

function askDesktop(approval, request, signal) {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const socket = createConnection({ host: "127.0.0.1", port: approval.port });
    let response = "";
    const finish = value => {
      signal?.removeEventListener("abort", abort);
      socket.destroy();
      resolve(value);
    };
    const abort = () => finish(null);
    signal?.addEventListener("abort", abort, { once: true });
    socket.setTimeout(approval.timeoutMs, abort);
    socket.setEncoding("utf8");
    socket.once("connect", () => socket.write(JSON.stringify({ token: approval.token, request }) + "\n"));
    socket.on("data", chunk => {
      response += chunk;
      if (Buffer.byteLength(response) > 128 * 1024) return abort();
      const line = response.indexOf("\n");
      if (line < 0) return;
      try { finish(JSON.parse(response.slice(0, line))); }
      catch { abort(); }
    });
    socket.once("error", abort);
    socket.once("close", abort);
  });
}

function catalog(model, reasoning) {
  return {
    supported: true, observed: true, selection: { model: null, reasoning: null },
    model, reasoning: reasoning.map(value => ({ value, label: value })),
  };
}

async function main(run, failure) {
  try {
    if (Number(process.versions.node.split(".")[0]) < 22
        || (process.versions.node.startsWith("22.") && Number(process.versions.node.split(".")[1]) < 19)) {
      fail("在聊天中使用 OpenCode 和 Pi 需要 Node.js 22.19 或更新版本");
    }
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const config = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const sdk = await import(pathToFileURL(config.module));
    await run(config, sdk);
  } catch (error) {
    send({ type: "error", message: error.userMessage || failure });
    process.exitCode = 1;
  }
}

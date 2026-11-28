import { spawn, execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import WebSocket from "ws";

export function connect({ codexExecutable, codexHome }) {
  const child = spawn(codexExecutable, ["app-server", "--listen", "stdio://"], { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, CODEX_HOME: codexHome } });
  const pending = new Map();
  let id = 0;
  const lines = createInterface({ input: child.stdout });
  function close() {
    for (const { fail } of pending.values()) fail(new Error("A conexão com o Codex local encerrou."));
    pending.clear();
  }
  child.on("exit", close);
  child.on("error", close);
  child.stdin.on("error", close);
  lines.on("line", (line) => {
    let value;
    try { value = JSON.parse(line); } catch { return; }
    const item = pending.get(value.id);
    if (!item) return;
    if (value.error) item.fail(new Error(`O Codex recusou ${item.method}.`));
    else item.succeed(value.result);
  });
  function call(method, params) {
    return new Promise((resolve, reject) => {
      const key = ++id;
      const finish = () => { pending.delete(key); clearTimeout(timer); };
      const timer = setTimeout(() => {
        finish();
        reject(new Error(`Sem recibo do Codex para ${method}.`));
      }, 10_000);
      pending.set(key, {
        method,
        succeed(result) { finish(); resolve(result); },
        fail(error) { finish(); reject(error); },
      });
      child.stdin.write(JSON.stringify({ id: key, method, params }) + "\n");
    });
  }
  const ready = call("initialize", { clientInfo: { name: "eurobo_paperclip", title: "EuRobô.IA", version: "1.0.0" } })
    .then(() => child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n"));
  return { child, call, ready };
}

export async function enqueue({ codexExecutable, codexHome }, threadId, input) {
  const result = await promisify(execFile)(codexExecutable, ["queue", "--thread", threadId, "--message", input, "--resume"],
    { timeout: 12_000, maxBuffer: 32768, env: { ...process.env, CODEX_HOME: codexHome } });
  const queueId = result.stdout.match(/Queued message ([\da-f-]{36}) for thread /i)?.[1];
  if (!queueId) throw new Error("O Codex não devolveu o recibo da fila.");
  return { queueId, resumeWarning: Boolean(result.stderr.trim()) };
}


// Start a specific queued submission through the managed Codex process. The
// queue itself arbitrates consumption if another client already took it.
export async function startQueuedSubmission(controlSocket, threadId, queueId) {
  const socket = new WebSocket(`ws+unix://${controlSocket}:/`, { handshakeTimeout: 3000 });
  const deadline = setTimeout(() => socket.terminate(), 8000);
  let waiting;
  let requestId = 0;
  const disconnected = () => waiting?.reject(new Error("Conexão com o Codex local encerrada."));
  socket.on("error", disconnected);
  socket.on("close", disconnected);
  socket.on("message", (bytes) => {
    let response;
    try { response = JSON.parse(bytes); } catch { return; }
    if (!waiting || response.id !== waiting.id) return;
    const { resolve, reject } = waiting;
    waiting = undefined;
    if (response.error) reject(new Error("O Codex local não confirmou a operação na fila."));
    else resolve(response.result);
  });
  function call(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++requestId;
      waiting = { id, resolve, reject };
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  try {
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
      socket.once("close", reject);
    });
    await call("initialize", {
      clientInfo: { name: "eurobo_paperclip", title: "EuRobô.IA", version: "1.0.0" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    socket.send(JSON.stringify({ method: "initialized" }));
    const queue = await call("thread/queue/list", { threadId, limit: 1 });
    if (queue.data[0]?.id !== queueId) return null;
    const { thread } = await call("thread/resume", { threadId, excludeTurns: true });
    if (thread.status.type !== "idle") return null;
    const started = await call("thread/queue/start", { threadId, queuedSubmissionId: queueId });
    return started.turn.id;
  } finally {
    clearTimeout(deadline);
    socket.close();
  }
}

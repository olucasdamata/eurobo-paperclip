import { chmodSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { connect, enqueue, startQueuedSubmission } from "./codex.js";

import { definePlugin, runWorker } from "@paperclipai/plugin-sdk";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const config = JSON.parse(readFileSync(new URL("./config.local.json", import.meta.url), "utf8"));
const { companyId, ownerUserId, dataDirectory: folder, codexHome, workspaceDirectory, references } = config;
if (config.enabled !== true || typeof ownerUserId !== "string" || !ownerUserId ||
    !uuid.test(companyId) || ![folder, codexHome, workspaceDirectory].every((path) => typeof path === "string" && isAbsolute(path)) ||
    typeof config.codexExecutable !== "string" || !config.codexExecutable ||
    !references || typeof references !== "object" || Array.isArray(references) ||
    !Object.entries(references).every(([issueId, ids]) => uuid.test(issueId) && Array.isArray(ids) && ids.every((id) => uuid.test(id))) ||
    (config.desktopControlSocket !== null && !isAbsolute(config.desktopControlSocket))) {
  throw new Error("Configuração local do plugin Codex inválida.");
}

mkdirSync(folder, { recursive: true, mode: 0o700 });
const dbPath = join(folder, "vinculos.sqlite");
const db = new DatabaseSync(dbPath);
chmodSync(dbPath, 0o600);
db.exec(`CREATE TABLE IF NOT EXISTS links (
  issue_id TEXT NOT NULL, thread_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (issue_id, thread_id)
);
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY, issue_id TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, result TEXT, message TEXT
);`);
if (!db.prepare("PRAGMA table_info(requests)").all().some((column) => column.name === "message")) {
  db.exec("ALTER TABLE requests ADD COLUMN message TEXT");
}
if (!db.prepare("PRAGMA table_info(requests)").all().some((column) => column.name === "reply_entry")) {
  db.exec("ALTER TABLE requests ADD COLUMN reply_entry TEXT");
}
const history = new DatabaseSync(join(codexHome, "state_5.sqlite"), { readOnly: true });
const getThread = history.prepare("SELECT COALESCE(name,title) AS name, archived, rollout_path FROM threads WHERE id=?");
const putLink = db.prepare("INSERT OR IGNORE INTO links (issue_id, thread_id) VALUES (?,?)");
const linked = db.prepare("SELECT thread_id FROM links WHERE issue_id=? ORDER BY rowid DESC");
const requestById = db.prepare("SELECT * FROM requests WHERE id=?");
const unresolved = db.prepare("SELECT id FROM requests WHERE issue_id=? AND state='intent' LIMIT 1");
const newRequest = db.prepare("INSERT INTO requests (id,issue_id,digest,state,message) VALUES (?,?,?,'intent',?)");
const setResult = db.prepare("UPDATE requests SET state=?,result=? WHERE id=?");
const acceptedRequests = db.prepare("SELECT * FROM requests WHERE issue_id=? AND state='accepted' ORDER BY rowid");
const rememberReply = db.prepare("UPDATE requests SET reply_entry=? WHERE id=? AND reply_entry IS NULL");
const dispatching = new Set();
const queueStartCooldown = new Set();

let server;

async function rpc(method, params) {
  if (!server || server.child.exitCode !== null || server.child.signalCode !== null) {
    server = connect(config);
  }
  const connection = server;
  await connection.ready;
  return connection.call(method, params);
}

function startIfStillQueued(requestId, receipt) {
  if (!receipt.startWithDaemon || !receipt.queueId || receipt.turnId || queueStartCooldown.has(receipt.queueId)) {
    return;
  }
  queueStartCooldown.add(receipt.queueId);
  void startQueuedSubmission(config.desktopControlSocket, receipt.threadId, receipt.queueId).then((turnId) => {
    if (turnId) setResult.run("accepted", JSON.stringify({ ...receipt, turnId }), requestId);
  }).catch(() => {
    // A loaded Desktop thread can own the writer. Its queue entry remains intact.
  }).finally(() => {
    setTimeout(() => queueStartCooldown.delete(receipt.queueId), 15_000).unref();
  });
}

function requireOwner(context) {
  if (context.actor?.type !== "user" || context.actor.userId !== ownerUserId || context.companyId !== companyId) {
    throw new Error("A operação é restrita ao operador configurado na organização local.");
  }
}

async function issueFor(params, context, ctx) {
  requireOwner(context);
  if (typeof params.issueId !== "string" || !uuid.test(params.issueId)) throw new Error("Cartão inválido.");
  const issue = await ctx.issues.get(params.issueId, companyId);
  if (!issue || issue.companyId !== companyId || !issue.identifier || issue.hiddenAt ||
      !issue.title?.trim() || issue.conversationAgentId) {
    throw new Error("Tarefa indisponível na organização configurada.");
  }
  return { id: issue.id, identifier: issue.identifier, title: issue.title.trim() };
}

function threadsFor(issue) {
  const stored = linked.all(issue.id).map((value) => value.thread_id);
  const explicit = references[issue.id] ?? [];
  return [...new Set([...stored, ...explicit].filter((id) => uuid.test(id)))].map((id) => {
    const thread = getThread.get(id);
    return { id, title: thread?.name || id, local: Boolean(thread), archived: Boolean(thread?.archived), managed: stored.includes(id) };
  });
}

const promptPrefix = "Comando do operador enviado pela EuRobô.IA. Cartão ";
function messageDigest(issueId, route, message) {
  return createHash("sha256").update(JSON.stringify([issueId, route, message])).digest("hex");
}

// A separate app-server reconstructs open turns as interrupted. Only the
// writer's persisted abort event can confirm that the execution stopped.
function confirmedAbort(path, turnId) {
  if (!path) return false;
  let file;
  try {
    file = openSync(path, "r");
    let position = fstatSync(file).size;
    let head = Buffer.alloc(0);
    while (position > 0) {
      const size = Math.min(position, 65536);
      position -= size;
      const buffer = Buffer.allocUnsafe(size);
      const read = readSync(file, buffer, 0, size, position);
      const chunk = Buffer.concat([buffer.subarray(0, read), head]);
      let end = chunk.length;
      while (end > 0) {
        const boundary = chunk.lastIndexOf(10, end - 1);
        if (boundary < 0 && position > 0) break;
        const line = chunk.subarray(boundary + 1, end);
        if (line.includes(turnId) && (line.includes('"turn_aborted"') || line.includes('"task_started"') || line.includes('"task_complete"'))) {
          let record;
          try { record = JSON.parse(line.toString("utf8")); } catch {}
          const event = record?.type === "event_msg" && record.payload;
          if (event?.turn_id === turnId) {
            if (event.type === "turn_aborted") return true;
            if (event.type === "task_started" || event.type === "task_complete") return false;
          }
        }
        end = Math.max(0, boundary);
      }
      head = chunk.subarray(0, end);
    }
  } catch {
    // An absent or unreadable journal is not proof of interruption.
  } finally {
    if (file !== undefined) closeSync(file);
  }
  return false;
}

function findMessage(turns, issue, request, receipt) {
  const matches = [];
  for (const turn of turns) {
    if (receipt.turnId && turn.id !== receipt.turnId) continue;
    for (const [index, item] of turn.items.entries()) {
      if (item.type !== "userMessage") continue;
      const text = item.content.filter((entry) => entry.type === "text").map((entry) => entry.text).join("");
      const separator = text.indexOf("\n\n");
      if (separator < 0 || !text.startsWith(`${promptPrefix}${issue.identifier} — `)) continue;
      const header = text.slice(0, separator);
      if (request.message !== null && !header.endsWith(` [envio ${request.id}]`)) continue;
      const message = text.slice(separator + 2);
      if (messageDigest(issue.id, receipt.created ? "new" : receipt.threadId, message) !== request.digest) continue;

      const subsequent = turn.items.slice(index + 1);
      const answer = turn.status !== "completed" || subsequent.some((entry) => entry.type === "userMessage")
        ? null
        : subsequent.findLast((entry) => entry.type === "agentMessage" && entry.phase === "final_answer");
      matches.push({
        message,
        messageAt: item.startedAtMs ?? item.completedAtMs ?? (turn.startedAt == null ? null : turn.startedAt * 1000),
        reply: answer?.text ?? null,
        replyAt: answer ? answer.completedAtMs ?? answer.startedAtMs
          ?? (turn.completedAt == null ? null : turn.completedAt * 1000) : null,
        turnId: turn.id,
        turnStatus: turn.status,
      });
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

async function conversation(params, context, ctx) {
  const issue = await issueFor(params, context, ctx);
  const requests = acceptedRequests.all(issue.id);
  const receipts = new Map(requests.filter((request) => !request.reply_entry)
    .map((request) => [request.id, JSON.parse(request.result)]));
  const threadIds = [...new Set([...receipts.values()].map((receipt) => receipt.threadId))];
  const histories = new Map(await Promise.all(threadIds.map(async (threadId) => {
    try {
      const { thread } = await rpc("thread/read", { threadId, includeTurns: true });
      return [threadId, thread.turns];
    } catch {
      return [threadId, null];
    }
  })));
  return {
    entries: requests.map((request) => {
      if (request.reply_entry) return JSON.parse(request.reply_entry);
      const receipt = receipts.get(request.id);
      const turns = histories.get(receipt.threadId);
      const match = turns && findMessage(turns, issue, request, receipt);
      let state = match?.turnStatus ?? (turns ? "queued" : "unavailable");
      if (!match) startIfStillQueued(request.id, receipt);
      if (state === "interrupted" && !confirmedAbort(getThread.get(receipt.threadId)?.rollout_path, match.turnId)) {
        state = "inProgress";
      }
      const entry = {
        id: request.id,
        threadId: receipt.threadId,
        message: match?.message ?? request.message,
        messageAt: receipt.sentAt ?? match?.messageAt ?? null,
        reply: match?.reply ?? null,
        replyAt: match?.replyAt ?? null,
        state,
      };
      if (entry.reply) rememberReply.run(JSON.stringify(entry), request.id);
      return entry;
    }),
  };
}

async function send(params, context, ctx) {
  const issue = await issueFor(params, context, ctx);
  const { requestId, threadId } = params;
  const message = typeof params.message === "string" ? params.message.trim() : "";
  if (typeof requestId !== "string" || !uuid.test(requestId) || !message || message.length > 16000) {
    throw new Error("Informe um comando entre 1 e 16.000 caracteres.");
  }
  if (typeof threadId !== "string" || (threadId !== "new" && !uuid.test(threadId))) {
    throw new Error("Selecione uma thread do cartão ou abra uma nova.");
  }
  const digest = messageDigest(issue.id, threadId, message);
  const previous = requestById.get(requestId);
  if (previous) {
    if (previous.digest !== digest) throw new Error("Identificador reutilizado com outro comando.");
    if (previous.state === "accepted") return JSON.parse(previous.result);
    throw new Error("O envio anterior está sem recibo definitivo. Confira a thread antes de repetir.");
  }
  if (dispatching.has(issue.id)) throw new Error("Já há um envio sendo registrado para este cartão.");
  if (unresolved.get(issue.id)) throw new Error("Há um envio sem recibo definitivo neste cartão. Confira a thread antes de enviar novamente.");
  const destination = threadsFor(issue).find((thread) => thread.id === threadId && thread.local && !thread.archived);
  if (threadId !== "new" && !destination) throw new Error("Thread local vinculada indisponível.");
  // Only the user's explicit message and the card reference are transferred.
  const prompt = `${promptPrefix}${issue.identifier} — ${issue.title}. [envio ${requestId}]\n\n${message}`;
  dispatching.add(issue.id);
  // Persist intent before any call that could create a thread or enqueue a turn.
  try {
    newRequest.run(requestId, issue.id, digest, message);
    const sentAt = Date.now();
    let result;
    if (!destination) {
      const start = await rpc("thread/start", {
        cwd: workspaceDirectory, ephemeral: false, sandbox: "workspace-write",
      });
      const id = start.thread.id;
      putLink.run(issue.id, id);
      await rpc("thread/name/set", { threadId: id, name: `${issue.identifier} · ${issue.title}` });
      const started = await rpc("turn/start", { threadId: id, clientUserMessageId: requestId, input: [{ type: "text", text: prompt, text_elements: [] }] });
      result = { threadId: id, turnId: started.turn.id, state: "started", created: true };
    } else {
      const queue = await enqueue(config, destination.id, prompt);
      result = { threadId: destination.id, ...queue, state: "queued", created: false, startWithDaemon: Boolean(config.desktopControlSocket) };
    }
    const receipt = { ...result, sentAt };
    setResult.run("accepted", JSON.stringify(receipt), requestId);
    startIfStillQueued(requestId, receipt);
    return receipt;
  } finally {
    dispatching.delete(issue.id);
  }
}

const plugin = definePlugin({
  async setup(ctx) {
    ctx.actions.register("threads", async (params, context) => {
      const issue = await issueFor(params, context, ctx);
      return { threads: threadsFor(issue), unresolved: Boolean(unresolved.get(issue.id)) };
    });
    ctx.actions.register("send", (params, context) => send(params, context, ctx));
    ctx.actions.register("conversation", (params, context) => conversation(params, context, ctx));
  },
  async onShutdown() { server?.child.kill(); history.close(); db.close(); },
});
runWorker(plugin, import.meta.url);

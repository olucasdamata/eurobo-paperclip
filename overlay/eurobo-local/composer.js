const base = "/api/plugins/eurobo-codex-threads/actions/";
const idPattern = "[A-Z][A-Z0-9]*-\\d+|[\\da-f-]{36}";
const issuePath = new RegExp(`^/(?:[a-z][a-z0-9-]*/)?issues/(${idPattern})/?$`, "i");
let activePanel;
let probe;

async function action(name, params) {
  const response = await fetch(base + name, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ companyId: params.companyId, params }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || "O serviço de threads está indisponível.");
  return result.data;
}

async function readIssue(id) {
  const response = await fetch(`/api/issues/${encodeURIComponent(id)}`, { cache: "no-store" });
  if (!response.ok) throw new Error("Não foi possível ler este cartão.");
  const issue = await response.json();
  if (!issue.companyId || !issue.id || issue.conversationAgentId) throw new Error("O cartão não pertence à organização local.");
  return { companyId: issue.companyId, issueId: issue.id, identifier: issue.identifier, title: issue.title };
}

function placeholderName(thread) {
  if (!thread.local) return `Outra origem · ${thread.title}`;
  if (thread.archived) return `Arquivada · ${thread.title}`;
  return thread.title;
}

function threadLink(thread) {
  const link = document.createElement("a");
  link.href = `codex://threads/${thread.id}`;
  link.textContent = placeholderName(thread);
  link.className = "eurobo-thread-link";
  return link;
}

function decorateThreads(select, list, entries, preferred) {
  select.replaceChildren();
  list.replaceChildren();
  for (const entry of entries) {
    const option = new Option(placeholderName(entry), entry.id, false);
    option.disabled = !entry.local || entry.archived;
    select.add(option);
    list.append(threadLink(entry));
  }
  select.add(new Option("Abrir nova thread", "new"));
  const local = entries.filter((entry) => entry.local && !entry.archived);
  select.value = local.find((entry) => entry.id === preferred)?.id ?? local[0]?.id ?? "new";
  list.hidden = entries.length === 0;
}

const deliveryLabel = {
  queued: "Na fila do Codex",
  inProgress: "Recebida · aguardando resposta",
  completed: "Concluída sem resposta final",
  interrupted: "Interrompida",
  failed: "Execução falhou",
  unavailable: "Aguardando leitura da thread",
};

const waitingStates = new Set(["queued", "inProgress", "unavailable"]);

const messageDateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

function bubble(author, message, state, timestamp) {
  const entry = document.createElement("article");
  entry.className = author === "Você" ? "eurobo-timeline-message is-human" : "eurobo-timeline-message";
  entry.setAttribute("data-conversation-typography", "");
  const heading = document.createElement("div");
  heading.className = "eurobo-timeline-author";
  heading.textContent = author;
  const body = document.createElement("div");
  body.className = "eurobo-timeline-bubble";
  body.textContent = message;
  entry.append(heading, body);
  const details = document.createElement("div");
  details.className = "eurobo-timeline-details";
  if (timestamp != null) {
    const time = document.createElement("time");
    time.dateTime = new Date(timestamp).toISOString();
    time.textContent = messageDateFormat.format(timestamp);
    details.append(time);
  }
  if (state) details.append(state);
  if (details.childNodes.length) entry.append(details);
  return entry;
}

function placeMessages(scroller, list, rows) {
  const nativeDates = Array.from(list.children).flatMap((node) => {
    if (!node.hasAttribute("data-thread-anchor") || node.getAttribute("data-thread-item-kind") === "brief") return [];
    const timestamp = Date.parse(node.querySelector("time[datetime]")?.dateTime);
    return Number.isFinite(timestamp) ? [{ node, timestamp }] : [];
  });
  const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 32;
  let changed = false;
  let previousBoundary;
  let nextRow;
  for (const row of [...rows].reverse()) {
    const boundary = nativeDates.find((entry) => entry.timestamp > row.timestamp)?.node ?? null;
    const before = boundary === previousBoundary ? nextRow : boundary;
    if (row.node.parentNode !== list || row.node.nextSibling !== before) {
      list.insertBefore(row.node, before);
      changed = true;
    }
    previousBoundary = boundary;
    nextRow = row.node;
  }
  if (atBottom && changed) scroller.scrollTop = scroller.scrollHeight;
}

function createPanel(anchor, issueRef, context, initial) {
  const panel = document.createElement("section");
  panel.className = "eurobo-thread-composer";
  panel.innerHTML = `
    <form>
      <textarea aria-label="Comando para o Codex" placeholder="Escreva o que o Codex deve fazer nesta tarefa…" rows="3" maxlength="16000" required></textarea>
      <div class="eurobo-thread-controls">
        <select aria-label="Thread de destino" disabled><option>Carregando threads…</option></select>
        <button type="submit" disabled>Enviar ao Codex</button>
      </div>
    </form>
    <p class="eurobo-thread-status" role="status" aria-live="polite"></p>
    <div class="eurobo-thread-links" aria-label="Threads deste cartão" hidden></div>
    <button type="button" class="eurobo-original-toggle" aria-expanded="false">Comentar ou anexar no cartão</button>`;
  anchor.before(panel);
  anchor.classList.add("eurobo-native-composer-hidden");
  const form = panel.querySelector("form");
  const editor = panel.querySelector("textarea");
  const select = panel.querySelector("select");
  const sendButton = form.querySelector("button");
  const toggle = panel.querySelector(".eurobo-original-toggle");
  const status = panel.querySelector(".eurobo-thread-status");
  const list = panel.querySelector(".eurobo-thread-links");
  const key = { id: null, text: null, route: null };
  let sending = false;
  let held = false;
  let historyVersion = 0;
  let historyTimer;
  let idlePolls = 0;
  let previousHistory;
  let lastSendId;
  let rows = [];
  let messages = new Map();

  function renderHistory() {
    const thread = anchor.closest('[data-testid="task-chat-thread"]');
    const scroller = thread?.querySelector('[data-testid="task-chat-scroller"]');
    const header = scroller?.querySelector('[data-testid="task-chat-thread-header"]');
    if (header?.querySelector('[data-slot="task-title-identifier"]')?.textContent.trim() !== context?.identifier || !header) return;
    placeMessages(scroller, header.parentElement, rows);
  }

  function updateMessages(entries, states) {
    const next = new Map();
    function add(key, author, text, state, timestamp, sortAt) {
      const signature = JSON.stringify([text, state, timestamp]);
      const old = messages.get(key);
      const node = old?.signature === signature ? old.node : bubble(author, text, state, timestamp);
      next.set(key, { node, signature, timestamp: sortAt });
    }
    for (const [index, entry] of entries.entries()) {
      const state = states[index];
      const messageAt = entry.messageAt ?? entry.replyAt ?? Infinity;
      add(entry.id, "Você", entry.message ?? "Mensagem registrada no recibo.", state && (deliveryLabel[state] ?? "Recebida"), entry.messageAt, messageAt);
      if (entry.reply) add(`${entry.id}:reply`, "Codex", entry.reply, null, entry.replyAt, entry.replyAt ?? messageAt);
    }
    for (const [key, row] of messages) {
      if (next.get(key)?.node !== row.node) row.node.remove();
    }
    messages = next;
    rows = [...next.values()].sort((left, right) => left.timestamp - right.timestamp);
    renderHistory();
  }

  async function refreshHistory() {
    clearTimeout(historyTimer);
    if (!panel.isConnected) return;
    const version = ++historyVersion;
    let pending = false;
    try {
      const { entries } = await action("conversation", context);
      if (!panel.isConnected || historyVersion !== version) return;
      const states = entries.map((entry) => entry.reply ? null : entry.state);
      const snapshot = JSON.stringify([entries, states]);
      if (snapshot !== previousHistory) {
        updateMessages(entries, states);
        previousHistory = snapshot;
        idlePolls = 0;
      }
      const answered = entries.find((entry) => entry.id === lastSendId && entry.reply);
      if (answered && status.textContent !== "Resposta recebida. Abrir no Codex") {
        status.replaceChildren("Resposta recebida. ", threadLink({ id: answered.threadId, title: "Abrir no Codex", local: true }));
      }
      const lastEntry = entries.find((entry) => entry.id === lastSendId);
      if (lastEntry && !answered && status.dataset.delivery !== lastEntry.state) {
        status.replaceChildren(
          (deliveryLabel[lastEntry.state] ?? "Comando recebido") + ". ",
          threadLink({ id: lastEntry.threadId, title: "Abrir no Codex", local: true }),
        );
        status.dataset.delivery = lastEntry.state;
      }
      pending = states.some((state) => waitingStates.has(state));
    } catch {
      pending = true;
    }
    if (pending && panel.isConnected && version === historyVersion) {
      const interval = idlePolls < 15 ? 4000 : idlePolls < 35 ? 8000 : 15000;
      idlePolls++;
      historyTimer = setTimeout(refreshHistory, interval);
    }
  }

  toggle.addEventListener("click", () => {
    const hidden = anchor.classList.toggle("eurobo-native-composer-hidden");
    toggle.setAttribute("aria-expanded", String(!hidden));
  });
  async function refresh(preferred, data = null) {
    data ??= await action("threads", context);
    decorateThreads(select, list, data.threads, preferred);
    held = data.unresolved;
    select.disabled = held;
    sendButton.disabled = held;
    if (held) status.textContent = "Há um envio sem recibo definitivo. Confira as threads deste cartão antes de repetir.";
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const message = editor.value.trim();
    if (sending || held || !context || !message) return;
    const destination = select.value;
    if (key.text !== message || key.route !== destination) {
      key.id = crypto.randomUUID();
      key.text = message;
      key.route = destination;
    }
    sending = true;
    editor.readOnly = true;
    sendButton.disabled = true;
    select.disabled = true;
    status.textContent = "Enviando para o Codex…";
    try {
      const receipt = await action("send", { ...context, requestId: key.id, threadId: destination, message });
      lastSendId = key.id;
      delete status.dataset.delivery;
      idlePolls = 0;
      editor.value = "";
      key.text = null;
      const link = threadLink({ id: receipt.threadId, title: "Abrir no Codex", local: true });
      status.replaceChildren(
        receipt.state === "started" ? "Thread criada e comando iniciado. "
          : receipt.resumeWarning ? "Mensagem enfileirada. Início ainda sem confirmação. "
            : "Mensagem enfileirada na thread. ",
        link,
      );
      void refreshHistory();
      await refresh(receipt.threadId).catch(() => {});
    } catch (error) {
      status.textContent = error.message;
      await refresh(destination).catch(() => {});
    } finally {
      sending = false;
      editor.readOnly = false;
      select.disabled = held;
      sendButton.disabled = held;
    }
  });
  editor.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      form.requestSubmit();
    }
  });
  void refresh(undefined, initial);
  void refreshHistory();
  return {
    panel,
    anchor,
    issueRef,
    renderHistory,
    dispose() {
      clearTimeout(historyTimer);
      for (const row of rows) row.node.remove();
      panel.remove();
      anchor.classList.remove("eurobo-native-composer-hidden");
    },
  };
}

export function applyThreadComposer() {
  const match = location.pathname.match(issuePath);
  const field = document.querySelector('[data-testid="task-chat-composer-input"]');
  const anchor = field?.closest("[data-editor-autocomplete-anchor]");
  const issueRef = match?.[1];
  if (activePanel?.panel.isConnected && activePanel.anchor === anchor && activePanel.issueRef === issueRef) {
    activePanel.renderHistory();
    return;
  }
  if (activePanel) {
    activePanel.dispose();
    activePanel = undefined;
    probe = undefined;
  }
  if (!issueRef || !anchor) {
    probe = undefined;
    return;
  }
  if (probe?.anchor === anchor && probe.issueRef === issueRef) return;
  const target = { anchor, issueRef };
  probe = target;
  void readIssue(issueRef).then(async (context) => {
    const initial = await action("threads", context);
    if (probe !== target || !anchor.isConnected || location.pathname.match(issuePath)?.[1] !== issueRef) return;
    activePanel = createPanel(anchor, issueRef, context, initial);
  }).catch(() => {
    // The optional local plugin is inactive or this account is outside its scope.
  });
}

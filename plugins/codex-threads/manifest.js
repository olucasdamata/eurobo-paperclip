export default {
  id: "eurobo-codex-threads", apiVersion: 1, version: "1.0.0",
  displayName: "Threads Codex", author: "EuRobô.IA",
  categories: ["automation"], capabilities: ["issues.read"],
  description: "Vincula cartões às threads do Codex e envia comandos do operador ao aplicativo local.",
  entrypoints: { worker: "worker.js" },
};

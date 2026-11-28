import { readdir, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

const root = new URL("../", import.meta.url);
const sources = await readdir(root, { recursive: true, withFileTypes: true });
for (const entry of sources) {
  if (!entry.isFile() || !/\.(mjs|js)$/.test(entry.name)) continue;
  if (!/\/(overlay|plugins|scripts)(\/|$)/.test(entry.parentPath) ||
      /\/(node_modules|\.eurobo-data|\.git)(\/|$)/.test(entry.parentPath)) continue;
  const path = entry.parentPath + "/" + entry.name;
  const check = spawnSync(process.execPath, ["--check", path], { stdio: "inherit" });
  if (check.status !== 0) throw new Error("Falha de sintaxe em " + path);
}
for (const relative of ["package.json", "plugins/codex-threads/config.example.json", "overlay/eurobo-local/site.webmanifest"]) {
  JSON.parse(await readFile(new URL(relative, root), "utf8"));
}
console.log("Sintaxe dos scripts e configuração de exemplo verificadas.");

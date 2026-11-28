import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cp, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const server = join(root, "node_modules", "@paperclipai", "server");
const ui = join(server, "ui-dist");
const shell = join(ui, "index.html");

const { version } = JSON.parse(await readFile(join(server, "package.json"), "utf8"));
if (version !== "2026.1117.0") throw new Error("Versão do Paperclip incompatível.");
const original = await readFile(shell, "utf8");
const hash = createHash("sha256").update(original).digest("hex");
const marker = "<!-- EUROBO_OVERLAY_START -->";
const overlay = await readFile(join(root, "overlay", "head.html"), "utf8");
const replaceTitle = (html) => html
  .replace("<title>Paperclip</title>", "<title>EuRobô.IA</title>")
  .replace('name="apple-mobile-web-app-title" content="Paperclip"', 'name="apple-mobile-web-app-title" content="EuRobô.IA"')
  .replace('href="/site.webmanifest"', 'href="/eurobo-local/site.webmanifest"');

let patched;
if (original.includes(marker)) {
  patched = original.replace(/^[ \t]*<!-- EUROBO_OVERLAY_START -->[\s\S]*?<!-- EUROBO_OVERLAY_END -->/m, overlay.trimEnd());
  if (!patched.includes("<!-- EUROBO_OVERLAY_END -->")) throw new Error("Overlay anterior incompleto. Reexecute npm ci.");
} else {
  if (hash !== "0e08c6b0ff89ec77a72f2d2ee7e86160a446097d4700505cc561e65d86ebe81b") {
    throw new Error("O HTML base não corresponde ao pacote esperado. Reexecute npm ci.");
  }
  patched = replaceTitle(original).replace("</head>", overlay.trimEnd() + "\n  </head>");
}
const platform = process.platform === "win32" ? "windows" : process.platform;
const postgres = join(root, "node_modules", "@embedded-postgres", platform + "-" + process.arch);
const postgresPackage = JSON.parse(await readFile(join(postgres, "package.json"), "utf8"));
if (postgresPackage.scripts?.postinstall === "node scripts/hydrate-symlinks.js") {
  const hydrate = spawnSync(process.execPath, ["scripts/hydrate-symlinks.js"], { cwd: postgres, stdio: "inherit" });
  if (hydrate.status !== 0) throw new Error("Não foi possível preparar os arquivos nativos do Postgres.");
}

for (const folder of ["eurobo-local", "visao-projetos"]) {
  await cp(join(root, "overlay", folder), join(ui, folder), { recursive: true });
}
await writeFile(shell, patched);
console.log("Personalizações aplicadas à dependência local Paperclip " + version + ".");

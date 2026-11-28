import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const server = join(root, "node_modules", "@paperclipai", "server", "ui-dist", "index.html");
if (!(await readFile(server, "utf8")).includes("<!-- EUROBO_OVERLAY_START -->")) {
  throw new Error("Execute npm run build antes de iniciar.");
}

function readPort(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1024 || value > 65535) throw new Error(name + " inválida.");
  return value;
}

const host = "127.0.0.1";
const port = readPort("EUROBO_PORT", 3101);
const databasePort = readPort("EUROBO_DB_PORT", 54339);
if (port === databasePort) throw new Error("Escolha portas diferentes para o app e o Postgres.");
const data = join(root, ".eurobo-data");
const instance = join(data, "instances", "eurobo");
const configPath = join(instance, "config.json");
const config = {
  $meta: { version: 1, updatedAt: new Date().toISOString(), source: "configure" },
  database: {
    mode: "embedded-postgres",
    embeddedPostgresDataDir: join(instance, "db"),
    embeddedPostgresPort: databasePort,
    backup: { enabled: false, dir: join(instance, "backups") },
  },
  logging: { mode: "file", logDir: join(instance, "logs") },
  server: { deploymentMode: "local_trusted", exposure: "private", bind: "loopback", host, port, serveUi: true },
  storage: { provider: "local_disk", localDisk: { baseDir: join(instance, "storage") } },
  secrets: { provider: "local_encrypted", localEncrypted: { keyFilePath: join(instance, "secrets", "master.key") } },
  telemetry: { enabled: false },
  updates: { checkEnabled: false },
};
await mkdir(instance, { recursive: true, mode: 0o700 });
await writeFile(configPath, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });

const jwtPath = join(instance, "agent-jwt.key");
try {
  await writeFile(jwtPath, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error;
}
Object.assign(process.env, {
  HOST: host,
  PORT: String(port),
  PAPERCLIP_HOME: data,
  PAPERCLIP_INSTANCE_ID: "eurobo",
  PAPERCLIP_CONFIG: configPath,
  PAPERCLIP_AGENT_JWT_SECRET: (await readFile(jwtPath, "utf8")).trim(),
  PAPERCLIP_MIGRATION_PROMPT: "never",
  PAPERCLIP_MIGRATION_AUTO_APPLY: "true",
});
delete process.env.DATABASE_URL;
const { startServer } = await import("@paperclipai/server");
await startServer();

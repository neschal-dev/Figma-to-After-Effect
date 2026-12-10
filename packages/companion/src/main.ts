import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { loadConfig } from "./config.ts";
import { createCompanion } from "./server.ts";

const cfg = loadConfig();
const logDir = join(cfg.dataDir, "companion", "logs");
mkdirSync(logDir, { recursive: true });

function log(event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ t: new Date().toISOString(), event, ...fields });
  console.log(line);
  try {
    appendFileSync(join(logDir, `companion-${new Date().toISOString().slice(0, 10)}.log`), line + "\n");
  } catch {
    /* logging must never crash the companion */
  }
}

const companion = createCompanion(cfg, log);

function banner(): void {
  const mins = Math.max(0, Math.round((companion.pairing.expiry() - Date.now()) / 60000));
  console.log("");
  console.log(`  Pairing code: ${companion.pairing.display()}   (valid ~${mins} min, up to ${cfg.pairing.maxUses} uses)`);
  console.log("  Enter it once in the Figma plugin and once in the After Effects panel.");
  console.log("  Commands: 'pair' = new code, 'clients' = list paired clients, 'quit' = stop.");
  console.log("");
}

try {
  const { port, ipv6 } = await companion.start();
  console.log(`Figma-to-AE companion ${cfg.companionVersion}`);
  console.log(`  Listening on 127.0.0.1:${port}${ipv6 ? ` and [::1]:${port}` : ""} (loopback only)`);
  console.log(`  Data directory: ${cfg.dataDir}`);
  banner();
} catch (err) {
  const code = (err as NodeJS.ErrnoException).code;
  console.error(code === "EADDRINUSE" ? `Port ${cfg.port} is already in use. Is another companion running? Set FTA_PORT to change it (and update the plugin manifest).` : `Failed to start: ${String(err)}`);
  process.exit(1);
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const cmd = line.trim().toLowerCase();
  if (cmd === "pair") {
    companion.pairing.issue();
    banner();
  } else if (cmd === "clients") {
    console.table(companion.clients.list());
  } else if (cmd === "quit" || cmd === "exit") {
    void shutdown();
  }
});

async function shutdown(): Promise<void> {
  await companion.stop();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

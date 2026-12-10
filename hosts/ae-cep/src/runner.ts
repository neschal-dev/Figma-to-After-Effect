// Pure logic for the CEP panel: builds are serialised, duplicates ignored, and nothing here ever throws.
import type { StatusRecord, TransferState } from "../../../packages/transfer-protocol/src/index.ts";

/** ASCII-only JavaScript/ExtendScript string literal (non-ASCII becomes \uXXXX), safe to embed in evalScript. */
export function jsStringLiteral(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ch = s.charAt(i);
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (c === 10) out += "\\n";
    else if (c === 13) out += "\\r";
    else if (c === 9) out += "\\t";
    else if (c < 32 || c > 126) out += "\\u" + ("0000" + c.toString(16)).slice(-4);
    else out += ch;
  }
  return out + '"';
}

export function buildCall(fn: string, arg?: string): string {
  return arg === undefined ? `FigmaToAE.${fn}()` : `FigmaToAE.${fn}(${jsStringLiteral(arg.replace(/\\/g, "/"))})`;
}

export interface RunnerDeps {
  evalScript: (script: string) => Promise<string>;
  report: (transferId: string, state: TransferState, summary?: StatusRecord["summary"]) => void;
  log: (message: string) => void;
}

export interface Runner {
  enqueue(transferId: string, path: string): boolean;
  idle(): Promise<void>;
  pending(): number;
}

export function createRunner(deps: RunnerDeps): Runner {
  const seen = new Set<string>();
  const queue: Array<{ id: string; path: string }> = [];
  let running: Promise<void> | null = null;

  async function runOne(id: string, path: string): Promise<void> {
    deps.report(id, "building");
    deps.log(`Building ${id.slice(0, 8)}…`);
    let raw: string;
    try {
      raw = await deps.evalScript(buildCall("buildTransfer", path));
    } catch (e) {
      deps.report(id, "failed", { warnings: 0, errors: 1, message: `evalScript failed: ${String(e).slice(0, 200)}` });
      return;
    }
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // ExtendScript returns the literal string "EvalScript error." when the script itself failed to run
      // (for example if host/index.jsx did not load, so FigmaToAE is undefined).
      deps.report(id, "failed", { warnings: 0, errors: 1, message: `Host script did not return a result: ${String(raw).slice(0, 160)}` });
      return;
    }
    const summary: NonNullable<StatusRecord["summary"]> = {
      warnings: Number(parsed.warnings) || 0,
      errors: Number(parsed.errors) || 0,
    };
    if (typeof parsed.durationMs === "number") summary.durationMs = parsed.durationMs;
    if (typeof parsed.message === "string") summary.message = parsed.message.slice(0, 300);
    deps.report(id, parsed.ok === true ? "built" : "failed", summary);
    deps.log(`${parsed.ok === true ? "Built" : "FAILED"} ${id.slice(0, 8)} (${summary.warnings} warning(s), ${summary.errors} error(s))`);
  }

  async function drain(): Promise<void> {
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        await runOne(next.id, next.path);
      } catch (e) {
        deps.log(`Unexpected runner error: ${String(e)}`);
      }
    }
    running = null;
  }

  return {
    enqueue(transferId, path) {
      if (seen.has(transferId)) return false; // the companion re-announces pending transfers on every reconnect
      seen.add(transferId);
      queue.push({ id: transferId, path });
      if (!running) running = drain();
      return true;
    },
    idle: () => running ?? Promise.resolve(),
    pending: () => queue.length + (running ? 1 : 0),
  };
}

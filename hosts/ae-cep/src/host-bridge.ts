// Access to the CEP native bridge. CSInterface.js is a wrapper around window.__adobe_cep__; we call the
// bridge directly (feature-detected) instead of vendoring Adobe's file. Behaviour on AE 2027 is verified in
// Task 1 step 0: the panel prints which bridge functions exist.
declare global {
  interface Window {
    __adobe_cep__?: {
      evalScript?: (script: string, callback: (result: string) => void) => void;
      getHostEnvironment?: () => string;
      getCurrentApiVersion?: () => string;
      [k: string]: unknown;
    };
  }
}

export function hasBridge(): boolean {
  return typeof window.__adobe_cep__ === "object" && window.__adobe_cep__ !== null;
}

export function bridgeFunctions(): string[] {
  const b = window.__adobe_cep__;
  if (!b) return [];
  const names: string[] = [];
  for (const k in b) if (typeof b[k] === "function") names.push(k);
  return names.sort();
}

export function evalScript(script: string, timeoutMs = 10 * 60 * 1000): Promise<string> {
  return new Promise((resolve, reject) => {
    const bridge = window.__adobe_cep__;
    if (!bridge || typeof bridge.evalScript !== "function") return reject(new Error("CEP bridge (window.__adobe_cep__.evalScript) is not available"));
    const timer = setTimeout(() => reject(new Error(`ExtendScript did not respond within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    try {
      bridge.evalScript(script, (result: string) => {
        clearTimeout(timer);
        resolve(String(result));
      });
    } catch (e) {
      clearTimeout(timer);
      reject(e);
    }
  });
}

function parseJson(s: string | undefined): unknown {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}

export function hostEnvironment(): unknown {
  return parseJson(window.__adobe_cep__?.getHostEnvironment?.());
}

export function cepApiVersion(): unknown {
  return parseJson(window.__adobe_cep__?.getCurrentApiVersion?.());
}

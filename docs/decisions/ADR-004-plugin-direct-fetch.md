# ADR-004: The plugin sends data with Figma's main-thread fetch, not through the UI iframe

**Status:** accepted for Task 1; **the critical behaviours are unverified until run in Figma Desktop.**

**Context.** Routing exported bytes through `figma.ui.postMessage` would copy every asset into the iframe and then onto the network.

**Evidence.**
* Figma's typings declare a main-thread `fetch(url, { method, headers, body: Uint8Array | string })` returning `{ ok, status, json(), text(), arrayBuffer(), headersObject }`. There is no `AbortSignal`, `TextEncoder` or `crypto` in that environment (the plugin therefore has its own UTF-8 encoder and a timeout wrapper that stops waiting but cannot cancel).
* Figma's docs say plugin iframes have a null origin and that CORS applies. A community probe of Figma Desktop reports CORS being enforced for main-thread fetch too. The companion therefore answers CORS and preflight for `Origin: null`.
* Local servers belong in `devAllowedDomains`; this plugin is meant to be loaded from a manifest, never published.

**Decision.** `exportAsync` returns `Uint8Array`s; they are `PUT` straight to the companion. The UI iframe only displays state and collects the pairing code and button clicks (small messages).

**Unknowns, to be answered by the checklist (step 6).** Whether main-thread `fetch` to `http://localhost:47821` works on this machine; the `Origin` header it sends; practical body-size and memory limits in the QuickJS sandbox; whether Chrome's Local Network Access prompt appears in Figma Desktop.

**Fallbacks, in order:** (1) iframe `fetch` relay (the plugin client takes any fetch implementation, so this is a small change); (2) a UI page served by the companion itself.

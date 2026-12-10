# ADR-002: The CEP panel does not use Node.js

**Status:** accepted.

**Decision.** The panel is a browser-context page: WebSocket and `fetch` to the companion, and `evalScript` into ExtendScript. ExtendScript reads the transfer folder itself. The manifest has no `--enable-nodejs`.

**Why.** Node in the panel would tie transport and file access to CEP, which has a removal date. With a companion process and a folder contract, only the thin shell must change when CEP does. It also keeps the panel's attack surface small.

**Cost.** One more process to start (the companion). Mitigation candidates later: auto-launch from a launcher script.

**Unverified.** That a CEP panel loaded from a `file://` page can open `ws://localhost:47821` and receive CORS-approved `fetch` responses. Task 1 checklist step 5 tests it.

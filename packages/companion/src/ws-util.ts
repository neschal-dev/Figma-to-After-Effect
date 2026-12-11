/** The part of a WebSocket that terminateAfterGrace needs (kept minimal so it can be unit-tested with a fake). */
export interface Terminable {
  terminate(): void;
  once(event: "close", listener: () => void): unknown;
}

/**
 * Called when a WebSocket emits 'error'.
 *
 * For protocol errors (for example a message over the size cap) the `ws` library has ALREADY queued a close
 * frame with the right status code (1009) before it emits 'error'. Calling terminate() at that moment destroys
 * the socket while the peer may still be sending, which resets the connection; on Windows the peer then
 * discards the close frame it received but had not yet read and reports 1006 instead of 1009. So we let the
 * close handshake complete, and keep terminate() only as a delayed safety net for peers that never answer.
 */
export function terminateAfterGrace(ws: Terminable, graceMs: number): void {
  const timer = setTimeout(() => ws.terminate(), graceMs);
  timer.unref();
  ws.once("close", () => clearTimeout(timer));
}

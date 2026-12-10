/**
 * Transfer lifecycle.
 *
 * Pre-commit states exist only in the companion (staging area, invisible to After Effects).
 * Post-commit states are recorded in status.json inside the committed transfer folder.
 *
 *   receiving -> committed -> building -> built
 *        |            |           \-----> failed
 *        |            \-> expired / aborted (cleanup)
 *        \-> aborted / rejected / expired
 */
export const TRANSFER_STATES = [
  "receiving",
  "committed",
  "building",
  "built",
  "failed",
  "aborted",
  "rejected",
  "expired",
] as const;

export type TransferState = (typeof TRANSFER_STATES)[number];

const TRANSITIONS: Readonly<Record<TransferState, readonly TransferState[]>> = {
  receiving: ["committed", "aborted", "rejected", "expired"],
  committed: ["building", "expired"],
  building: ["built", "failed"],
  built: ["building", "expired"], // re-run allowed
  failed: ["building", "expired"], // retry allowed
  aborted: [],
  rejected: [],
  expired: [],
};

export function canTransition(from: TransferState, to: TransferState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isTerminal(state: TransferState): boolean {
  return TRANSITIONS[state].length === 0;
}

/** States that a CEP panel may report back to the companion. */
export const PANEL_REPORTABLE_STATES: readonly TransferState[] = ["building", "built", "failed"];

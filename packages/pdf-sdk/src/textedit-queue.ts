// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Text-edit commit queue helpers. Commits run one at a time; a commit that
 * arrives while another is running waits in a FIFO queue (never overwritten —
 * the old single slot dropped the middle one of three quick edits). A queued
 * commit carries the run as listed from the bytes BEFORE the running commit, so
 * its object indices may be stale afterwards (a direct edit removes/adds page
 * objects; a Secure bake replaces the page). It is re-found in the new bytes by
 * its text + position before it's applied — or reported, never applied blindly.
 */

export interface RunLike {
  index: number;
  text: string;
  left: number;
  bottom: number;
  right: number;
  top: number;
}

/** Find `run` among `runs` (listed from newer bytes): same text, same place
 *  (centre within `tol` points). Null when it's gone or ambiguous-far. Pure. */
export function reResolveRun<R extends RunLike>(runs: readonly R[], run: RunLike, tol = 2): R | null {
  const cx = (run.left + run.right) / 2;
  const cy = (run.bottom + run.top) / 2;
  let best: R | null = null;
  let bestD = Infinity;
  for (const r of runs) {
    if (r.text !== run.text) continue;
    const d = Math.hypot((r.left + r.right) / 2 - cx, (r.bottom + r.top) / 2 - cy);
    if (d <= tol && d < bestD) { best = r; bestD = d; }
  }
  return best;
}

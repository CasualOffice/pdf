// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Bound a version-history stack (oldest first) by entry count AND by the bytes
 * held across it plus its sibling stack (undo + redo together). Mutates `stack`
 * by dropping its OLDEST entries and returns what was dropped (the caller
 * revokes those blob URLs). The newest entry is always kept, however large —
 * the step the user just made must stay undoable.
 */
export function boundVersions(
  stack: string[],
  sibling: readonly string[],
  sizeOf: (url: string) => number,
  maxCount: number,
  maxBytes: number,
): string[] {
  const dropped: string[] = [];
  let held = 0;
  for (const u of stack) held += sizeOf(u);
  for (const u of sibling) held += sizeOf(u);
  while (stack.length > maxCount || (stack.length > 1 && held > maxBytes)) {
    const d = stack.shift();
    if (d === undefined) break;
    held -= sizeOf(d);
    dropped.push(d);
  }
  return dropped;
}

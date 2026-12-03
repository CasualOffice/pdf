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

/**
 * Run async steps one at a time, in call order. Version undo/redo bake the live
 * document (async) before they pop the stack, so two quick ⌘Z presses (key
 * repeat) used to interleave: both popped, the same stale version was pushed
 * twice and one was orphaned. Every version step goes through one of these.
 */
export function serialQueue(): <T>(step: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(step: () => Promise<T>) => {
    const run = tail.then(step, step);
    tail = run.catch(() => undefined);
    return run;
  };
}

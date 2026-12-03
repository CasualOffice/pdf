// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * `useComments` — reactive threaded comments for one open document. Reads/writes
 * the Yjs overlay's `comments` array (comments.ts). When collab is on it uses the
 * SHARED model (so comments sync peer→peer); when off it uses a local model keyed
 * by the editing SESSION — not the engine's documentId, which changes on every
 * in-place reload (bookmark edit, form save, OCR, redaction, text edit…) and used
 * to wipe every solo thread without notice. Either way the UI just calls add/reply/resolve/remove and re-renders off
 * the observed thread list. Ids + timestamps are minted here (the model stays pure).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createCasualPdfDoc, type CasualPdfDoc } from './model';
import {
  addComment as modelAddComment,
  addReply as modelAddReply,
  setResolved,
  deleteComment,
  readThreads,
  type CommentThread,
} from './comments';

export interface CommentsState {
  threads: CommentThread[];
  /** Start a thread anchored to a page (0-based) + optional rect. */
  addComment(page: number, rect: [number, number, number, number] | null, body: string): void;
  addReply(threadId: string, body: string): void;
  resolve(threadId: string, resolved: boolean): void;
  remove(id: string): void;
}

function uid(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return 'c-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
  }
}

/** Solo comment models by session id. Module-level so they also survive a host
 *  remount of the viewer for the same document (a version swap re-keys the
 *  viewer); bounded so abandoned sessions don't accumulate. */
const localModels = new Map<string, CasualPdfDoc>();
const MAX_LOCAL_SESSIONS = 8;
export function localCommentModel(sessionId: string): CasualPdfDoc {
  let m = localModels.get(sessionId);
  if (m) {
    localModels.delete(sessionId); // re-insert → most recently used
    localModels.set(sessionId, m);
    return m;
  }
  m = createCasualPdfDoc(sessionId);
  localModels.set(sessionId, m);
  while (localModels.size > MAX_LOCAL_SESSIONS) {
    const oldest = localModels.keys().next().value as string;
    localModels.get(oldest)?.doc.destroy();
    localModels.delete(oldest);
  }
  return m;
}

export function useComments(
  sessionId: string,
  sharedModel: CasualPdfDoc | null,
  author: string,
  onChange?: () => void,
): CommentsState {
  // Solo: one local model per editing session (stable across in-place reloads).
  // Ignored when a shared (collab) model is present.
  const model = useMemo(() => sharedModel ?? localCommentModel(sessionId), [sharedModel, sessionId]);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [threads, setThreads] = useState<CommentThread[]>([]);
  useEffect(() => {
    const refresh = () => setThreads(readThreads(model));
    model.comments.observeDeep(refresh);
    refresh();
    return () => model.comments.unobserveDeep(refresh);
  }, [model]);

  const addComment = useCallback(
    (page: number, rect: [number, number, number, number] | null, body: string) => {
      if (!body.trim()) return;
      modelAddComment(model, { id: uid(), page, rect, author, body: body.trim(), createdAt: Date.now() });
      onChangeRef.current?.();
    },
    [model, author],
  );
  const addReply = useCallback(
    (threadId: string, body: string) => {
      if (!body.trim()) return;
      modelAddReply(model, threadId, { id: uid(), author, body: body.trim(), createdAt: Date.now() });
      onChangeRef.current?.();
    },
    [model, author],
  );
  const resolve = useCallback((threadId: string, resolved: boolean) => { setResolved(model, threadId, resolved); onChangeRef.current?.(); }, [model]);
  const remove = useCallback((id: string) => { deleteComment(model, id); onChangeRef.current?.(); }, [model]);

  return { threads, addComment, addReply, resolve, remove };
}

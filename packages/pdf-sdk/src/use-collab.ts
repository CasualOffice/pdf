// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * `useCollab` — attach live collaboration to the annotation plugin for one open
 * document. When `collab` is set it creates a Y.Doc, connects it to the
 * services/collab room (`attachCollab`), and binds it bidirectionally to the
 * EmbedPDF annotation plugin (`bindAnnotations`). A no-op (solo, local-only) when
 * `collab` is omitted — collab is an orthogonal runtime flag, not a build.
 *
 * Suggestions: annotations created in Suggest mode are stamped `state:'suggested'`
 * in the overlay; `suggestions` surfaces the pending ones and `acceptSuggestion`/
 * `rejectSuggestion` review them (accept → applied; reject → removed everywhere).
 *
 * NOTE (source-of-truth): with collab on, the Yjs overlay is authoritative for
 * annotations, so the base PDF should be annotation-free. Seeding a base doc's
 * existing annotations into the room on first connect is a tracked follow-up.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createCasualPdfDoc, readSuggestions, acceptSuggestion, rejectSuggestion, type CasualPdfDoc, type AnnotationData } from './model';
import { annotationBridge, bindAnnotations, mergeOnJoin, Y, type AnnotationCapabilityLike } from './collab-binding';
import { attachCollab, type CollabHandle } from './collab';
import { bindFormValues, formBridge, type FormCapabilityLike } from './form-binding';
import type { Peer, PeerCursor } from './presence';
import type { CollabConfig, Identity, Mode } from './modes';

/** Live collab state exposed to the UI. Empty/no-op in solo mode. */
export interface CollabState {
  peers: Peer[];
  /** Pending suggestions in the room (Suggest-mode proposals awaiting review). */
  suggestions: AnnotationData[];
  /** Accept a suggestion by id → it becomes an applied edit (syncs to peers). */
  acceptSuggestion(id: string): void;
  /** Reject a suggestion by id → it is removed from the overlay (and all peers). */
  rejectSuggestion(id: string): void;
  /** Broadcast this client's current 1-based page to peers (presence "where"). */
  setActivePage(page: number): void;
  /** Broadcast this client's live cursor position (or null to clear it). */
  setCursor(cursor: PeerCursor | null): void;
  /** The shared Yjs overlay while connected (null in solo mode) — so threaded
   *  comments can ride the same doc and sync peer→peer without a second connection. */
  model: CasualPdfDoc | null;
}

export function useCollab(
  cap: AnnotationCapabilityLike | undefined,
  documentId: string,
  collab: CollabConfig | undefined,
  identity: Identity | undefined,
  mode?: Mode,
  formCap?: FormCapabilityLike,
): CollabState {
  const [peers, setPeers] = useState<Peer[]>([]);
  const [suggestions, setSuggestions] = useState<AnnotationData[]>([]);
  const [model, setModel] = useState<CasualPdfDoc | null>(null);
  const modelRef = useRef<CasualPdfDoc | null>(null);
  const handleRef = useRef<CollabHandle | null>(null);
  // Last page requested; flushed once the connection resolves so an early
  // broadcast (before attach completes) isn't lost.
  const pendingPageRef = useRef<number | null>(null);
  // Live mode without re-running the connection effect — the binding reads it at
  // create-time to stamp `suggested` vs `applied`.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // Hold the capability in a ref and gate the effect on its AVAILABILITY, not its
  // object identity — the plugin returns a fresh `provides` each render, so
  // depending on `cap` directly would tear down + reconnect every render (a
  // WebSocket storm). We connect once when it becomes available.
  const capRef = useRef(cap);
  capRef.current = cap;
  const hasCap = !!cap;
  // Form capability held in a ref (its `provides` object churns each render); the
  // form binding runs in a SEPARATE effect gated on availability, so it never
  // re-runs the connection effect (which would cause a reconnect storm).
  const formCapRef = useRef(formCap);
  formCapRef.current = formCap;
  const hasFormCap = !!formCap;

  const url = collab?.url;
  const room = collab?.room;
  const token = collab?.token;
  const name = identity?.name;
  const color = identity?.color;

  useEffect(() => {
    const cap = capRef.current;
    if (!cap || !url || !room) {
      setPeers([]);
      setSuggestions([]);
      setModel(null);
      return;
    }
    const cfg: CollabConfig = { url, room, token };
    const id: Identity | undefined = name ? { name, color } : undefined;

    const ydoc = new Y.Doc();
    const model = createCasualPdfDoc(room, ydoc);
    modelRef.current = model;
    setModel(model); // expose to consumers (threaded comments ride this doc)
    const bridge = annotationBridge(cap, documentId);
    // MERGE, don't replace: the opened file's own annotations survive joining a
    // room that already has content, and are added to it once synced.
    const join = mergeOnJoin(bridge, model, name ?? 'anonymous');
    const unbind = bindAnnotations(bridge, model, {
      author: name ?? 'anonymous',
      getState: () => (modeRef.current === 'suggest' ? 'suggested' : 'applied'),
      protectIds: join.protectIds,
      onLoaded: join.onLoaded,
    });

    const refreshSuggestions = () => setSuggestions(readSuggestions(model));
    model.annotations.observeDeep(refreshSuggestions);
    refreshSuggestions();

    let handle: CollabHandle | null = null;
    let offPresence: (() => void) | null = null;
    let offSynced: (() => void) | null = null;
    let cancelled = false;
    attachCollab(ydoc, cfg, id)
      .then((h) => {
        if (cancelled) {
          h.disconnect();
          return;
        }
        handle = h;
        handleRef.current = h;
        if (pendingPageRef.current != null) h.setActivePage(pendingPageRef.current);
        offPresence = h.onPresence(setPeers);
        // Source-of-truth merge: once the room has synced, publish the opened
        // file's annotations that the room doesn't have yet (idempotent by id),
        // whether the room was empty or not.
        offSynced = h.onSynced(() => {
          join.onSynced();
          if (!model.meta.get('seeded')) model.doc.transact(() => model.meta.set('seeded', true));
        });
      })
      .catch(() => {
        /* offline / bad URL → the binding still keeps the local Y.Doc in sync */
      });

    return () => {
      cancelled = true;
      offPresence?.();
      offSynced?.();
      model.annotations.unobserveDeep(refreshSuggestions);
      unbind();
      handle?.disconnect();
      handleRef.current = null;
      ydoc.destroy();
      modelRef.current = null;
      setModel(null);
      setPeers([]);
      setSuggestions([]);
    };
    // Availability + primitive config only — NOT the `cap` object identity.
  }, [hasCap, documentId, url, room, token, name, color]);

  // Bind AcroForm field values to the shared doc once both the model (from the
  // connection effect) and the form capability are available. Separate from the
  // connection effect so form-cap churn can't trigger a reconnect.
  useEffect(() => {
    const fc = formCapRef.current;
    if (!model || !fc) return;
    return bindFormValues(formBridge(fc, documentId), model);
  }, [model, hasFormCap, documentId]);

  const accept = useCallback(
    (sid: string) => {
      if (modelRef.current) acceptSuggestion(modelRef.current, sid, name ?? 'anonymous');
    },
    [name],
  );
  const reject = useCallback((sid: string) => {
    if (modelRef.current) rejectSuggestion(modelRef.current, sid);
  }, []);
  const setActivePage = useCallback((page: number) => {
    pendingPageRef.current = page;
    handleRef.current?.setActivePage(page);
  }, []);
  // Cursor is ephemeral — if the connection isn't up yet, dropping an update is fine.
  const setCursor = useCallback((cursor: PeerCursor | null) => {
    handleRef.current?.setCursor(cursor);
  }, []);

  return { peers, suggestions, acceptSuggestion: accept, rejectSuggestion: reject, setActivePage, setCursor, model };
}

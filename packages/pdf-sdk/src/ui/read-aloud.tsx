// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Read aloud (Web Speech API `speechSynthesis`) — Edge/Acrobat-style:
 * reads the current page or from the selection, one sentence per utterance
 * (engines cut very long utterances), highlights the spoken sentence on the
 * page, and continues onto the next page. Play/pause/stop, speed and voice;
 * the choice of speed and voice is remembered on this device.
 *
 * Everything runs on the device: the browser's own voices, no network.
 * A browser with no speech engine or no voices gets a plain message, never a
 * dead Play button.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import type { PageText } from '../extract';
import { rangeRects, sentenceAt, splitSentences, offsetOfSelection, type FracRect, type SentenceSpan } from '../read-aloud-core';

export type ReadAloudPhase = 'idle' | 'loading' | 'playing' | 'paused';
export interface ReadAloudState {
  open: boolean;
  phase: ReadAloudPhase;
  pageIndex: number;
  sentence: number;
  sentences: number;
  rects: FracRect[];
  error: string | null;
  voices: SpeechSynthesisVoice[];
  voiceURI: string;
  rate: number;
}
export interface ReadAloud extends ReadAloudState {
  /** Open the bar and start reading at a page (optionally from a selected string). */
  start(pageIndex: number, fromText?: string): void;
  pause(): void;
  resume(): void;
  stop(): void;
  close(): void;
  setRate(r: number): void;
  setVoice(uri: string): void;
}

export const READ_RATES = [0.75, 1, 1.25, 1.5, 2];
const PREFS_KEY = 'casualpdf.readAloud';
function loadPrefs(): { rate?: number; voiceURI?: string } {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as { rate?: number; voiceURI?: string }; } catch { return {}; }
}
function savePrefs(p: { rate: number; voiceURI: string }) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* private window: per-session only */ }
}
const synth = (): SpeechSynthesis | null => (typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null);

const NO_ENGINE = 'Read aloud isn’t available: this browser has no speech engine.';
const NO_VOICES = 'Read aloud isn’t available: this browser has no speech voices installed. Install a voice in your system’s speech settings, or try another browser.';

type PageCache = { text: PageText; spans: SentenceSpan[] };

export function useReadAloud({
  documentId,
  totalPages,
  getPageText,
  gotoPage,
}: {
  documentId: string;
  totalPages: number;
  getPageText: (pageIndex: number) => Promise<PageText | null>;
  gotoPage: (pageIndex: number) => void;
}): ReadAloud {
  const prefs = useRef(loadPrefs());
  const [st, setSt] = useState<ReadAloudState>(() => ({
    open: false, phase: 'idle', pageIndex: 0, sentence: 0, sentences: 0, rects: [], error: null, voices: [],
    voiceURI: prefs.current.voiceURI ?? '', rate: prefs.current.rate ?? 1,
  }));
  const stRef = useRef(st);
  stRef.current = st;
  const gen = useRef(0);
  const cache = useRef(new Map<number, PageCache>());
  const pos = useRef({ page: 0, sentence: 0 });
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const deps = useRef({ getPageText, gotoPage, totalPages });
  deps.current = { getPageText, gotoPage, totalPages };

  // A new document (edit reload, open) invalidates the text; stop reading.
  useEffect(() => {
    cache.current.clear();
    setSt((p) => (p.phase === 'idle' && !p.rects.length ? p : { ...p, phase: 'idle', rects: [] }));
    return () => { gen.current++; synth()?.cancel(); };
  }, [documentId]);

  const loadVoices = useCallback((): SpeechSynthesisVoice[] => {
    const s = synth();
    const list = s ? s.getVoices() : [];
    voicesRef.current = list;
    setSt((p) => ({ ...p, voices: list }));
    return list;
  }, []);
  useEffect(() => {
    const s = synth();
    if (!s || !st.open) return;
    loadVoices();
    s.addEventListener?.('voiceschanged', loadVoices);
    return () => s.removeEventListener?.('voiceschanged', loadVoices);
  }, [st.open, loadVoices]);

  const page = useCallback(async (i: number): Promise<PageCache | null> => {
    const hit = cache.current.get(i);
    if (hit) return hit;
    const text = await deps.current.getPageText(i);
    if (!text) return null;
    const entry = { text, spans: splitSentences(text.text) };
    cache.current.set(i, entry);
    return entry;
  }, []);

  const speak = useCallback(async (pageIndex: number, sentence: number, myGen: number, skipped = 0): Promise<void> => {
    const s = synth();
    if (!s || myGen !== gen.current) return;
    let pc: PageCache | null;
    try { pc = await page(pageIndex); } catch { pc = null; }
    if (myGen !== gen.current) return;
    if (!pc) { setSt((p) => ({ ...p, phase: 'idle', rects: [], error: 'Couldn’t read the text of this document.' })); return; }
    if (sentence >= pc.spans.length) {
      // Page done (or has no text) → the next page, or finish.
      if (pageIndex + 1 < deps.current.totalPages) {
        const nextSkipped = pc.spans.length ? 0 : skipped + 1;
        deps.current.gotoPage(pageIndex + 1);
        void speak(pageIndex + 1, 0, myGen, nextSkipped);
        return;
      }
      const never = skipped > 0 && skipped + 1 >= deps.current.totalPages;
      setSt((p) => ({ ...p, phase: 'idle', rects: [], error: never || (!pc.spans.length && skipped === 0 && deps.current.totalPages === 1) ? 'There’s no text to read — this looks like a scan. Run Recognize text (OCR) first.' : null }));
      return;
    }
    pos.current = { page: pageIndex, sentence };
    const span = pc.spans[sentence]!;
    const u = new SpeechSynthesisUtterance(span.text);
    const cur = stRef.current;
    u.rate = cur.rate;
    const v = voicesRef.current.find((x) => x.voiceURI === cur.voiceURI);
    if (v) { u.voice = v; u.lang = v.lang; }
    u.onend = () => { if (myGen === gen.current) void speak(pageIndex, sentence + 1, myGen); };
    u.onerror = (e) => {
      if (myGen !== gen.current) return;
      const err = (e as SpeechSynthesisErrorEvent).error;
      if (err === 'interrupted' || err === 'canceled') return;
      setSt((p) => ({ ...p, phase: 'idle', rects: [], error: `Read aloud stopped: the speech engine reported “${err}”.` }));
    };
    setSt((p) => ({ ...p, phase: 'playing', pageIndex, sentence, sentences: pc.spans.length, rects: rangeRects(pc.text.runs, span.start, span.end), error: null }));
    s.speak(u);
  }, [page]);

  const restartHere = useCallback(() => {
    const s = synth();
    if (!s || stRef.current.phase === 'idle') return;
    const myGen = ++gen.current;
    s.cancel();
    void speak(pos.current.page, pos.current.sentence, myGen);
  }, [speak]);

  const start = useCallback((pageIndex: number, fromText?: string) => {
    const s = synth();
    setSt((p) => ({ ...p, open: true }));
    if (!s) { setSt((p) => ({ ...p, open: true, phase: 'idle', error: NO_ENGINE })); return; }
    const myGen = ++gen.current;
    s.cancel();
    setSt((p) => ({ ...p, phase: 'loading', pageIndex, error: null, rects: [] }));
    void (async () => {
      // Voices load asynchronously in Chromium; give them a moment.
      let list = loadVoices();
      for (let i = 0; !list.length && i < 10; i++) {
        await new Promise((r) => setTimeout(r, 150));
        if (myGen !== gen.current) return;
        list = loadVoices();
      }
      if (!list.length) { setSt((p) => ({ ...p, phase: 'idle', error: NO_VOICES })); return; }
      let sentence = 0;
      if (fromText) {
        const pc = await page(pageIndex).catch(() => null);
        if (pc) sentence = Math.max(0, sentenceAt(pc.spans, offsetOfSelection(pc.text.text, fromText)));
      }
      if (myGen !== gen.current) return;
      deps.current.gotoPage(pageIndex);
      void speak(pageIndex, sentence, myGen);
    })();
  }, [loadVoices, page, speak]);

  const pause = useCallback(() => { synth()?.pause(); setSt((p) => (p.phase === 'playing' ? { ...p, phase: 'paused' } : p)); }, []);
  const resume = useCallback(() => {
    const s = synth();
    if (!s) return;
    if (s.paused) s.resume();
    // Some engines lose a paused utterance (Chromium on Linux/Android): if
    // nothing resumes, start the current sentence again.
    if (!s.speaking || !s.paused) setTimeout(() => { if (stRef.current.phase === 'playing' && !s.speaking) restartHere(); }, 250);
    setSt((p) => ({ ...p, phase: 'playing' }));
  }, [restartHere]);
  const stop = useCallback(() => { gen.current++; synth()?.cancel(); setSt((p) => ({ ...p, phase: 'idle', rects: [] })); }, []);
  const close = useCallback(() => { gen.current++; synth()?.cancel(); setSt((p) => ({ ...p, open: false, phase: 'idle', rects: [], error: null })); }, []);
  const setRate = useCallback((rate: number) => {
    setSt((p) => ({ ...p, rate }));
    stRef.current = { ...stRef.current, rate };
    savePrefs({ rate, voiceURI: stRef.current.voiceURI });
    if (stRef.current.phase === 'playing') restartHere();
  }, [restartHere]);
  const setVoice = useCallback((voiceURI: string) => {
    setSt((p) => ({ ...p, voiceURI }));
    stRef.current = { ...stRef.current, voiceURI };
    savePrefs({ rate: stRef.current.rate, voiceURI });
    if (stRef.current.phase === 'playing') restartHere();
  }, [restartHere]);

  return { ...st, start, pause, resume, stop, close, setRate, setVoice };
}

/** The floating Read aloud controls. */
export function ReadAloudBar({ ra, currentPage }: { ra: ReadAloud; currentPage: number }) {
  if (!ra.open) return null;
  const playing = ra.phase === 'playing';
  const busy = ra.phase === 'loading';
  const status = ra.error
    ? ra.error
    : busy ? 'Preparing…'
    : ra.phase === 'idle' ? 'Read the page aloud'
    : `Page ${ra.pageIndex + 1} · ${ra.sentence + 1} of ${ra.sentences}${ra.phase === 'paused' ? ' · paused' : ''}`;
  const unavailable = !!ra.error && (ra.error.startsWith('Read aloud isn’t available'));
  // Voices grouped: the document's/UI language first would need detection —
  // list them by language then name, the default voice marked.
  const voices = [...ra.voices].sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
  return (
    <div className="cpdf__readaloud" role="toolbar" aria-label="Read aloud" data-testid="read-aloud" data-phase={ra.phase}>
      <button
        type="button"
        className="cpdf-iconbtn cpdf__ra-play"
        aria-label={playing ? 'Pause reading' : ra.phase === 'paused' ? 'Resume reading' : 'Start reading'}
        title={playing ? 'Pause' : ra.phase === 'paused' ? 'Resume' : 'Play'}
        disabled={busy || unavailable}
        onClick={() => (playing ? ra.pause() : ra.phase === 'paused' ? ra.resume() : ra.start(currentPage))}
      >
        <Icon name={playing ? 'pause' : 'play'} />
      </button>
      <button type="button" className="cpdf-iconbtn" aria-label="Stop reading" title="Stop" disabled={ra.phase === 'idle'} onClick={ra.stop}>
        <Icon name="stop" />
      </button>
      <span className="cpdf__ra-status" role="status" aria-live="polite" data-error={ra.error ? 'true' : undefined}>{status}</span>
      {!unavailable && (
        <>
          <span className="cpdf__ra-field">
            <select aria-label="Reading speed" value={String(ra.rate)} onChange={(e) => ra.setRate(Number(e.target.value))}>
              {READ_RATES.map((r) => <option key={r} value={r}>{r}×</option>)}
            </select>
          </span>
          {voices.length > 0 && (
            <span className="cpdf__ra-field cpdf__ra-voice">
              <select aria-label="Voice" value={ra.voiceURI} onChange={(e) => ra.setVoice(e.target.value)}>
                <option value="">Default voice</option>
                {voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang}){v.localService ? '' : ' · online'}</option>)}
              </select>
            </span>
          )}
        </>
      )}
      <button type="button" className="cpdf-iconbtn" aria-label="Close read aloud" title="Close" onClick={ra.close}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/** The spoken sentence, highlighted on its page (follows the reading). */
export function ReadAloudHighlight({ rects }: { rects: FracRect[] }) {
  const first = useRef<HTMLDivElement>(null);
  useEffect(() => {
    first.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [rects]);
  if (!rects.length) return null;
  return (
    <div className="cpdf__ra-layer" aria-hidden="true">
      {rects.map((r, i) => (
        <div
          key={i}
          ref={i === 0 ? first : undefined}
          className="cpdf__ra-mark"
          data-testid="read-aloud-mark"
          style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}
        />
      ))}
    </div>
  );
}

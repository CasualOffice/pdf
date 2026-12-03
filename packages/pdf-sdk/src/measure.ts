// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Measurement math for the Measure tools (distance · perimeter · area).
 *
 * Measurements are ordinary LINE / POLYLINE / POLYGON annotations tagged with
 * the PDF measurement intents (`LineDimension` / `PolyLineDimension` /
 * `PolygonDimension`), the computed value in `/Contents` and the scale in the
 * annotation's custom data, plus a FreeText label drawn on the page. All
 * geometry is in PDF points (1/72 in); the scale maps paper length to real
 * length ("1 in = 10 ft"). Pure + dependency-free so it's unit-tested in Node.
 */

export type PaperUnit = 'pt' | 'in' | 'mm' | 'cm';
export type RealUnit = 'pt' | 'in' | 'ft' | 'yd' | 'mi' | 'mm' | 'cm' | 'm' | 'km';
export type MeasureKind = 'distance' | 'perimeter' | 'area';

export interface MeasureScale {
  paperValue: number;
  paperUnit: PaperUnit;
  realValue: number;
  realUnit: RealUnit;
}

export interface Pt {
  x: number;
  y: number;
}

export const PAPER_UNITS: PaperUnit[] = ['in', 'cm', 'mm', 'pt'];
export const REAL_UNITS: RealUnit[] = ['in', 'ft', 'yd', 'mi', 'mm', 'cm', 'm', 'km', 'pt'];
export const DEFAULT_SCALE: MeasureScale = { paperValue: 1, paperUnit: 'in', realValue: 1, realUnit: 'in' };

/** The annotation intent each measure kind is stored with (ISO 32000 §12.5.6). */
export const MEASURE_INTENT: Record<MeasureKind, string> = {
  distance: 'LineDimension',
  perimeter: 'PolyLineDimension',
  area: 'PolygonDimension',
};
export const kindForIntent = (intent?: string): MeasureKind | null =>
  intent === 'LineDimension' ? 'distance' : intent === 'PolyLineDimension' ? 'perimeter' : intent === 'PolygonDimension' ? 'area' : null;

const PT_PER_PAPER: Record<PaperUnit, number> = { pt: 1, in: 72, mm: 72 / 25.4, cm: 72 / 2.54 };

export function distance(a: Pt, b: Pt): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Sum of segment lengths along an open path. */
export function pathLength(pts: readonly Pt[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += distance(pts[i - 1], pts[i]);
  return s;
}

/** Closed-polygon perimeter (includes the closing edge). */
export function perimeter(pts: readonly Pt[]): number {
  if (pts.length < 2) return 0;
  return pathLength(pts) + (pts.length > 2 ? distance(pts[pts.length - 1], pts[0]) : 0);
}

/** Polygon area by the shoelace formula (absolute — orientation-free). */
export function polygonArea(pts: readonly Pt[]): number {
  if (pts.length < 3) return 0;
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** Real-world length per PDF point under `scale`. */
export function realPerPoint(scale: MeasureScale): number {
  const paperPts = scale.paperValue * PT_PER_PAPER[scale.paperUnit];
  return paperPts > 0 ? scale.realValue / paperPts : 0;
}

export interface Measurement {
  kind: MeasureKind;
  /** Numeric value in `unit` (area: square units). */
  value: number;
  /** e.g. "ft" or "ft²". */
  unit: string;
  /** Display label, e.g. "12.5 ft" / "Area 40 ft²". */
  label: string;
}

/** Trim to ≤ 2 decimals without trailing zeros ("12.50" → "12.5"). */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  const digits = abs >= 100 ? 1 : 2;
  return Number(n.toFixed(digits)).toLocaleString('en-US', { maximumFractionDigits: digits });
}

export function measure(kind: MeasureKind, pts: readonly Pt[], scale: MeasureScale): Measurement {
  const k = realPerPoint(scale);
  if (kind === 'area') {
    const value = polygonArea(pts) * k * k;
    const unit = `${scale.realUnit}²`;
    return { kind, value, unit, label: `${formatNumber(value)} ${unit}` };
  }
  const len = kind === 'distance' ? (pts.length >= 2 ? distance(pts[0], pts[pts.length - 1]) : 0) : pathLength(pts);
  const value = len * k;
  return { kind, value, unit: scale.realUnit, label: `${formatNumber(value)} ${scale.realUnit}` };
}

export function formatScale(s: MeasureScale): string {
  return `${formatNumber(s.paperValue)} ${s.paperUnit} = ${formatNumber(s.realValue)} ${s.realUnit}`;
}

/** Parse "1 in = 10 ft" (also "1in=10ft", "2.5 cm = 1 m"). Null when invalid. */
export function parseScale(text: string): MeasureScale | null {
  const m = /^\s*([\d.]+)\s*([a-z]+)\s*=\s*([\d.]+)\s*([a-z]+)\s*$/i.exec(text);
  if (!m) return null;
  const paperValue = parseFloat(m[1]);
  const realValue = parseFloat(m[3]);
  const paperUnit = m[2].toLowerCase() as PaperUnit;
  const realUnit = m[4].toLowerCase() as RealUnit;
  if (!(paperValue > 0) || !(realValue > 0)) return null;
  if (!PAPER_UNITS.includes(paperUnit) || !REAL_UNITS.includes(realUnit)) return null;
  return { paperValue, paperUnit, realValue, realUnit };
}

/** A sane scale from untrusted (stored) data, else the default. */
export function coerceScale(x: unknown): MeasureScale {
  const s = x as Partial<MeasureScale> | null;
  if (
    s && typeof s === 'object' &&
    typeof s.paperValue === 'number' && s.paperValue > 0 &&
    typeof s.realValue === 'number' && s.realValue > 0 &&
    PAPER_UNITS.includes(s.paperUnit as PaperUnit) && REAL_UNITS.includes(s.realUnit as RealUnit)
  ) return { paperValue: s.paperValue, paperUnit: s.paperUnit as PaperUnit, realValue: s.realValue, realUnit: s.realUnit as RealUnit };
  return { ...DEFAULT_SCALE };
}

/** Where a measurement's label sits (top-left origin, PDF points): above the
 *  middle of a distance line, beside the last vertex of a perimeter, centred
 *  on an area's centroid. `w`/`h` is the label box size. */
export function labelRect(kind: MeasureKind, pts: readonly Pt[], w: number, h: number): { x: number; y: number; w: number; h: number } {
  if (!pts.length) return { x: 0, y: 0, w, h };
  let cx: number;
  let cy: number;
  if (kind === 'distance') {
    const a = pts[0];
    const b = pts[pts.length - 1];
    cx = (a.x + b.x) / 2;
    cy = (a.y + b.y) / 2 - h / 2 - 4;
  } else if (kind === 'perimeter') {
    const last = pts[pts.length - 1];
    cx = last.x + w / 2 + 6;
    cy = last.y;
  } else {
    cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  }
  return { x: Math.max(0, cx - w / 2), y: Math.max(0, cy - h / 2), w, h };
}

/** Rough text box for a label in Helvetica at `fontSize` (pdf-free estimate). */
export function labelSize(text: string, fontSize: number): { w: number; h: number } {
  return { w: Math.ceil(text.length * fontSize * 0.56 + 10), h: Math.ceil(fontSize * 1.5 + 4) };
}

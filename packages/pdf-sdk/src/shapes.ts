// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Cloud (cloudy-border) geometry for POLYGON annotations. The scalloped path
 * itself comes from EmbedPDF's PDFBox-derived generator — the same one its
 * renderer and the Cloud tool's pointer handler use — so a border we toggle
 * programmatically (Properties → Line style → Cloudy) gets the exact Rect and
 * /RD the drawing tool would have produced.
 */
import { generateCloudyPolygonPath, getCloudyBorderExtent } from '@embedpdf/plugin-annotation';

export interface Vertex {
  x: number;
  y: number;
}
export interface CloudGeometry {
  rect: { origin: Vertex; size: { width: number; height: number } };
  rectangleDifferences?: { left: number; top: number; right: number; bottom: number };
  /** SVG path of the scalloped border (page coordinates, top-left origin). */
  path: string;
  /** How far the scallops reach beyond the vertices. */
  pad: number;
}

/** Default scallop intensity for the Cloud tool (PDF /BE /I). */
export const CLOUD_INTENSITY = 2;

/**
 * Rect, /RD and path for a polygon with (intensity > 0) or without a cloudy
 * border. Matches the plugin's polygon handler: the Rect is the vertex bbox
 * grown by the scallop extent (or half the stroke for a plain border).
 */
export function cloudGeometry(vertices: readonly Vertex[], strokeWidth: number, intensity = CLOUD_INTENSITY): CloudGeometry {
  const xs = vertices.map((v) => v.x);
  const ys = vertices.map((v) => v.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  const cloudy = intensity > 0;
  const pad = cloudy ? getCloudyBorderExtent(intensity, strokeWidth, false) : strokeWidth / 2;
  const rect = { origin: { x: minX - pad, y: minY - pad }, size: { width: maxX - minX + 2 * pad, height: maxY - minY + 2 * pad } };
  const path = cloudy
    ? generateCloudyPolygonPath(vertices, { x: 0, y: 0 }, intensity, strokeWidth).path
    : `M ${vertices.map((v) => `${v.x} ${v.y}`).join(' L ')} Z`;
  return { rect, rectangleDifferences: cloudy ? { left: pad, top: pad, right: pad, bottom: pad } : undefined, path, pad };
}

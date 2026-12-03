// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Extra annotation tools registered on EmbedPDF's annotation plugin, beyond
 * its defaults (pen, shapes, line, polyline, polygon, callout, stamp…):
 *
 *  - `cloud`             — a polygon with a cloudy border (/BE /S /C);
 *  - `measureDistance`   — a LINE tagged `LineDimension`;
 *  - `measurePerimeter`  — a POLYLINE tagged `PolyLineDimension`;
 *  - `measureArea`       — a POLYGON tagged `PolygonDimension`;
 *  - `eraser`            — no annotation of its own: it only claims an
 *                          interaction mode, which the viewer's InkEraser
 *                          layer listens on (chrome.tsx).
 *
 * Each drawing tool reuses the plugin's own pointer handler for its subtype
 * (resolved from `defaults.type`) and its patch function for move/resize, so
 * previews, vertex editing and rotation behave exactly like the built-ins.
 * Tools must be declared in the plugin CONFIG (not `addTool` later): page
 * pointer handlers are bound per tool when a page registers.
 */
import { patching } from '@embedpdf/plugin-annotation';
import { PdfAnnotationBorderStyle, PdfAnnotationLineEnding, PdfAnnotationSubtype, type PdfAnnotationObject } from '@embedpdf/models';
import { CLOUD_INTENSITY } from './shapes';
import { MEASURE_INTENT } from './measure';

type Anno = PdfAnnotationObject & { intent?: string; cloudyBorderIntensity?: number };

const MEASURE_COLOR = '#1a5fc8';
const groupAspect = (a: Anno) => {
  const r = (((a.rotation ?? 0) % 90) + 90) % 90;
  return r >= 6 && r <= 84;
};
const vertexInteraction = {
  exclusive: false,
  cursor: 'crosshair',
  isDraggable: true,
  isResizable: false,
  lockAspectRatio: false,
  isGroupResizable: true,
  lockGroupAspectRatio: groupAspect,
};

export const EXTRA_TOOLS = [
  {
    id: 'cloud',
    name: 'Cloud',
    categories: ['annotation', 'shape'],
    matchScore: (a: Anno) => (a.type === PdfAnnotationSubtype.POLYGON && (a.cloudyBorderIntensity ?? 0) > 0 && !a.intent ? 10 : 0),
    interaction: vertexInteraction,
    defaults: {
      type: PdfAnnotationSubtype.POLYGON,
      color: 'transparent',
      opacity: 1,
      strokeWidth: 2,
      strokeColor: '#e8453c',
      strokeStyle: PdfAnnotationBorderStyle.SOLID,
      cloudyBorderIntensity: CLOUD_INTENSITY,
    },
    transform: patching.patchPolygon,
  },
  {
    id: 'measureDistance',
    name: 'Distance',
    categories: ['annotation', 'shape', 'measure'],
    matchScore: (a: Anno) => (a.type === PdfAnnotationSubtype.LINE && a.intent === MEASURE_INTENT.distance ? 20 : 0),
    interaction: vertexInteraction,
    defaults: {
      type: PdfAnnotationSubtype.LINE,
      intent: MEASURE_INTENT.distance,
      color: 'transparent',
      opacity: 1,
      strokeWidth: 1.5,
      strokeColor: MEASURE_COLOR,
      lineEndings: { start: PdfAnnotationLineEnding.Butt, end: PdfAnnotationLineEnding.Butt },
    },
    // A click alone would drop a 100pt "measurement" — measuring needs a drag.
    clickBehavior: { enabled: false, defaultLength: 100, defaultAngle: 0 },
    transform: patching.patchLine,
  },
  {
    id: 'measurePerimeter',
    name: 'Perimeter',
    categories: ['annotation', 'shape', 'measure'],
    matchScore: (a: Anno) => (a.type === PdfAnnotationSubtype.POLYLINE && a.intent === MEASURE_INTENT.perimeter ? 20 : 0),
    interaction: vertexInteraction,
    defaults: {
      type: PdfAnnotationSubtype.POLYLINE,
      intent: MEASURE_INTENT.perimeter,
      color: 'transparent',
      opacity: 1,
      strokeWidth: 1.5,
      strokeColor: MEASURE_COLOR,
    },
    transform: patching.patchPolyline,
  },
  {
    id: 'measureArea',
    name: 'Area',
    categories: ['annotation', 'shape', 'measure'],
    matchScore: (a: Anno) => (a.type === PdfAnnotationSubtype.POLYGON && a.intent === MEASURE_INTENT.area ? 20 : 0),
    interaction: vertexInteraction,
    defaults: {
      type: PdfAnnotationSubtype.POLYGON,
      intent: MEASURE_INTENT.area,
      color: 'transparent',
      opacity: 1,
      strokeWidth: 1.5,
      strokeColor: MEASURE_COLOR,
      strokeStyle: PdfAnnotationBorderStyle.SOLID,
    },
    transform: patching.patchPolygon,
  },
  {
    id: 'eraser',
    name: 'Eraser',
    categories: ['annotation'],
    matchScore: () => 0,
    interaction: { mode: 'eraser', exclusive: false, cursor: 'cell' },
    defaults: {},
  },
] as unknown as never[];

// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
// One import + one array entry per tool. Order within a category = display order.
import type { ToolDef } from './types';
import { tool as split } from './split';
import { tool as pdfToImages } from './pdf-to-images';
import { tool as imagesToPdf } from './images-to-pdf';
import { tool as rotate } from './rotate';
import { tool as crop } from './crop';
import { tool as flatten } from './flatten';
import { tool as properties } from './properties';
import { tool as compress } from './compress';
import { tool as compare } from './compare';
import { tool as protect } from './protect';
import { tool as unlock } from './unlock';

export const TOOLS: ToolDef[] = [
  split,
  pdfToImages,
  imagesToPdf,
  rotate,
  crop,
  flatten,
  properties,
  compress,
  compare,
  protect,
  unlock,
];

export const CATEGORY_LABEL: Record<ToolDef['category'], string> = {
  organize: 'Organize',
  optimize: 'Optimize',
  convert: 'Convert',
  edit: 'Edit',
  security: 'Security',
};

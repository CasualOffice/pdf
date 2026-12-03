// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
// One import + one array entry per tool. Order within a category = display order.
import type { ToolDef } from './types';
import { tool as split } from './split';
import { tool as pdfToImages } from './pdf-to-images';
import { tool as imagesToPdf } from './images-to-pdf';
import { tool as scanToPdf } from './scan-to-pdf';
import { tool as scanToEditable } from './scan-to-editable';
import { tool as rotate } from './rotate';
import { tool as crop } from './crop';
import { tool as flatten } from './flatten';
import { tool as properties } from './properties';
import { tool as compress } from './compress';
import { tool as compare } from './compare';
import { tool as protect } from './protect';
import { tool as unlock } from './unlock';
import { tool as pageNumbers } from './page-numbers';
import { nupTool, bookletTool, resizeTool } from './layout';
import { tool as removeBlank } from './remove-blank';
import { tool as alternateMix } from './alternate-mix';
import { tool as attachments } from './attachments';
import { tool as batch } from './batch';
import { tool as officeToPdf } from './office-to-pdf';
import { tool as pdfToOffice } from './pdf-to-office';
import { tool as pdfToPdfa } from './pdf-to-pdfa';
import { tool as validatePdf } from './validate-pdf';

export const TOOLS: ToolDef[] = [
  batch,
  officeToPdf,
  pdfToOffice,
  pdfToPdfa,
  validatePdf,

export const TOOLS: ToolDef[] = [
  batch,
  split,
  removeBlank,
  alternateMix,
  nupTool,
  bookletTool,
  resizeTool,
  pdfToImages,
  imagesToPdf,
  scanToPdf,
import { tool as batch } from './batch';
import { tool as officeToPdf } from './office-to-pdf';
import { tool as pdfToOffice } from './pdf-to-office';
import { tool as pdfToPdfa } from './pdf-to-pdfa';
import { tool as validatePdf } from './validate-pdf';

export const TOOLS: ToolDef[] = [
  batch,
  officeToPdf,
  pdfToOffice,
  pdfToPdfa,
  validatePdf,
  rotate,
  crop,
  pageNumbers,
  attachments,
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

// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
// One import + one array entry per tool. Order within a category = display order.
import type { ToolDef } from './types';
import { tool as compare } from './compare';
import { tool as protect } from './protect';
import { tool as unlock } from './unlock';

export const TOOLS: ToolDef[] = [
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

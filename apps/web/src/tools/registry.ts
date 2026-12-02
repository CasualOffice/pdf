// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
// One import + one array entry per tool. Order within a category = display order.
import type { ToolDef } from './types';
import { tool as rotate } from './rotate';
import { tool as crop } from './crop';
import { tool as flatten } from './flatten';
import { tool as properties } from './properties';

export const TOOLS: ToolDef[] = [rotate, crop, flatten, properties];

export const CATEGORY_LABEL: Record<ToolDef['category'], string> = {
  organize: 'Organize',
  optimize: 'Optimize',
  convert: 'Convert',
  edit: 'Edit',
  security: 'Security',
};

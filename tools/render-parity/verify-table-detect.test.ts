// Unit tests for borderless / half-ruled table detection and CSV / Markdown
// export (packages/pdf-sdk/src/ocr/table-core.ts, table-export.ts).
// Run: node --experimental-transform-types --test tools/render-parity/verify-table-detect.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectTables, groupRows, isNumeric, rowCells, tableRows, toCsv, toMarkdown, mdText, type TItem } from '../../packages/pdf-sdk/src/ocr/table-core.ts';
import { pagesToMarkdown } from '../../packages/pdf-sdk/src/ocr/table-export.ts';

/** Words of a text at (x, baseline y) — 11 pt, ~0.5 em per character, like the fixture. */
const W = (text: string, x: number, y: number, opts: { size?: number; bold?: boolean; anchor?: 'end' } = {}): TItem[] => {
  const size = opts.size ?? 11;
  const cw = size * 0.5;
  const total = text.length * cw;
  let cx = opts.anchor === 'end' ? x - total : x;
  return text.split(' ').map((w) => {
    const it = { text: w, x0: cx, x1: cx + w.length * cw, y0: y - size * 0.8, y1: y + size * 0.25, bold: opts.bold };
    cx += (w.length + 1) * cw;
    return it;
  });
};

const invoice = (): TItem[] => {
  const rows = [['Item', 'Qty', 'Unit price', 'Amount'], ['Laser printer', '2', '240.00', '480.00'], ['Annual maintenance plan', '1', '180.00', '180.00'], ['Toner cartridge', '6', '35.50', '213.00'], ['Delivery', '1', '15.00', '15.00']];
  const ys = [150, 172, 194, 229, 251];
  const out: TItem[] = [];
  rows.forEach((r, i) => {
    out.push(...W(r[0], 60, ys[i], { bold: i === 0 }), ...W(r[1], 360, ys[i], { bold: i === 0, anchor: 'end' }), ...W(r[2], 450, ys[i], { bold: i === 0, anchor: 'end' }), ...W(r[3], 535, ys[i], { bold: i === 0, anchor: 'end' }));
  });
  out.push(...W('for two printers', 60, 207));
  return out;
};
const UNIT = 11 * 1.05;

test('isNumeric: amounts, counts, percentages; not words', () => {
  for (const s of ['2', '240.00', '1,280.00', '-5', '11%', '(15.00)', '€ 30', '—']) assert.ok(isNumeric(s), s);
  for (const s of ['Qty', 'A4', 'page 2', '']) assert.ok(!isNumeric(s), s);
});

test('rowCells: word spaces stay in a cell, gutters split cells', () => {
  const [row] = groupRows(W('Unit price', 400, 100).concat(W('240.00', 535, 100, { anchor: 'end' })));
  assert.deepEqual(rowCells(row, UNIT * 1.1).map((c) => c.map((t) => t.text).join(' ')), ['Unit price', '240.00']);
});

test('borderless invoice: columns from whitespace channels, wrapped cell joined, numbers right, bold header', () => {
  const t = detectTables(groupRows(invoice()), UNIT);
  assert.equal(t.length, 1);
  assert.deepEqual(tableRows(t[0]), [
    ['Item', 'Qty', 'Unit price', 'Amount'],
    ['Laser printer', '2', '240.00', '480.00'],
    ['Annual maintenance plan for two printers', '1', '180.00', '180.00'],
    ['Toner cartridge', '6', '35.50', '213.00'],
    ['Delivery', '1', '15.00', '15.00'],
  ]);
  assert.deepEqual(t[0].align, ['left', 'right', 'right', 'right']);
  assert.equal(t[0].header, true);
  assert.equal(t[0].ruled, 'none');
  assert.equal(t[0].xs.length, 5);
  // The column boundary sits in the gutter between "Item" text and the Qty column.
  assert.ok(t[0].xs[1] > 60 + 'Annual maintenance plan'.length * 5.5 && t[0].xs[1] < 354);
});

test('header-only-ruled table: the rule makes the (plain) first row a header', () => {
  const rows = [['Name', 'Role', 'Office'], ['Maria Lopez', 'Director', 'Madrid'], ['Tom Becker', 'Accountant', 'Berlin'], ['Ana Silva', 'Support lead', 'Lisbon']];
  const ys = [365, 389, 409, 429];
  const items = rows.flatMap((r, i) => [...W(r[0], 60, ys[i]), ...W(r[1], 220, ys[i]), ...W(r[2], 380, ys[i])]);
  const [noRule] = detectTables(groupRows(items), UNIT);
  assert.equal(noRule.header, false, 'all text columns, no bold, no rule → no header');
  const [t] = detectTables(groupRows(items), UNIT, [{ x0: 60, x1: 535, y: 372 }]);
  assert.deepEqual(tableRows(t), rows);
  assert.equal(t.header, true);
  assert.equal(t.ruled, 'partial');
});

test('two columns of prose are not a table; nor is a single paragraph', () => {
  const left = ['The northern offices handled most', 'of the winter orders and kept their', 'stock levels high through careful', 'planning and weekly reviews.'];
  const right = ['The southern offices grew faster', 'than expected thanks to new partners', 'in the port cities and a better', 'schedule for the small shops.'];
  const items = left.flatMap((s, i) => W(s, 60, 490 + i * 15)).concat(right.flatMap((s, i) => W(s, 320, 490 + i * 15)));
  assert.equal(detectTables(groupRows(items), UNIT).length, 0);
  const para = ['Thank you for your order. The items', 'below were delivered on 3 March.'].flatMap((s, i) => W(s, 60, 100 + i * 14));
  assert.equal(detectTables(groupRows(para), UNIT).length, 0);
});

test('a table needs three rows', () => {
  const items = [...W('A', 60, 100), ...W('1', 300, 100), ...W('B', 60, 120), ...W('2', 300, 120)];
  assert.equal(detectTables(groupRows(items), UNIT).length, 0);
});

test('toCsv: RFC 4180 quoting', () => {
  assert.equal(toCsv([['a', 'b,c'], ['say "hi"', 'line\nbreak'], [' pad', '']]), 'a,"b,c"\r\n"say ""hi""","line\nbreak"\r\n" pad",\r\n');
});

test('toMarkdown: header, alignment, pipe / newline / backslash escaping, empty header when none', () => {
  assert.equal(toMarkdown([['Item', 'Amount'], ['a|b', '1\n2']], { header: true, align: ['left', 'right'] }), '| Item | Amount |\n| --- | ---: |\n| a\\|b | 1<br>2 |\n');
  assert.equal(toMarkdown([['x', 'y\\z']]), '|  |  |\n| --- | --- |\n| x | y\\\\z |\n');
  assert.equal(mdText('# not *a* heading'), '\\# not \\*a\\* heading');
});

test('pagesToMarkdown: headings, paragraphs, lists and tables in reading order; furniture skipped', () => {
  const tb = (kind: string, text: string, extra = {}) => ({ kind, text, tokens: [], lines: [], box: { x0: 0, y0: 0, x1: 1, y1: 1 }, col: { x0: 0, y0: 0, x1: 1, y1: 1 }, align: 'left', indent: 0, size: 10, bold: false, italic: false, serif: false, color: [0, 0, 0], pitch: 0, ...extra });
  const cell = (text: string) => [{ text, y0: 0, x0: 0 }];
  const blocks = [
    tb('heading', 'Invoice 2291', { level: 1 }),
    tb('paragraph', 'Thank you.'),
    tb('list-item', 'First', { marker: '•' }),
    tb('list-item', 'Second', { marker: '•' }),
    { kind: 'table', box: { x0: 0, y0: 0, x1: 1, y1: 1 }, grid: { xs: [0, 1, 2], ys: [0, 1, 2], x0: 0, y0: 0, x1: 2, y1: 2, header: true, align: ['left', 'right'], cells: [[cell('Item'), cell('Qty')], [cell('Pen'), cell('2')]] } },
    tb('footer', 'Page 1 of 1'),
  ];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const md = pagesToMarkdown([{ blocks: blocks as any }]);
  assert.equal(md, '# Invoice 2291\n\nThank you.\n\n- First\n- Second\n\n| Item | Qty |\n| --- | ---: |\n| Pen | 2 |\n');
});

test('ruled invoice: vertical column lines win over a narrow whitespace gap (FUN-5)', () => {
  // ReportLab invoice grid: Item | Description | Qty | Unit | Total with column
  // lines at 58/118/348/388/458/538. "SKU-4400" ends 14 pt before the
  // description — less than the whitespace gutter threshold for 13-pt runs.
  const items: TItem[] = [];
  const row = (y: number, cells: [number, number, string][]) => cells.forEach(([x0, x1, text]) => items.push({ text, x0, x1, y0: y, y1: y + 13 }));
  row(134, [[64, 83, 'Item'], [124, 174, 'Description'], [354, 369, 'Qty'], [394, 411, 'Unit'], [464, 486, 'Total']]);
  for (let i = 0; i < 6; i++) row(152 + i * 18, [[64, 110, `SKU-440${i}`], [124, 300, `Widget model ${'ABCDEF'[i]} with extended warranty`], [354, 359, `${i + 2}`], [394, 424, `$${30 + i}.00`], [464, 500, `$${(30 + i) * (i + 2)}.00`]]);
  const vrules = [58, 118, 348, 388, 458, 538].map((x) => ({ x, y0: 130, y1: 260 }));
  const hrules = [130, 148, 260].map((y) => ({ x0: 58, x1: 538, y }));
  const unit = 13;
  const without = detectTables(groupRows(items), unit, hrules);
  assert.equal(without.length, 1);
  assert.equal(without[0]!.xs.length - 1, 4, 'whitespace alone merges Item + Description (the bug this guards)');
  const [t] = detectTables(groupRows(items), unit, hrules, vrules);
  const rows = tableRows(t!);
  assert.deepEqual(rows[0], ['Item', 'Description', 'Qty', 'Unit', 'Total']);
  assert.deepEqual(rows[1], ['SKU-4400', 'Widget model A with extended warranty', '2', '$30.00', '$60.00']);
  assert.equal(rows.length, 7);
  // Text extraction often joins "SKU-4400 Widget model …" into ONE run across
  // the column line: it is split at the word break nearest the line.
  const joined: TItem[] = items.filter((it) => !/^(SKU|Widget)/.test(it.text));
  for (let i = 0; i < 6; i++) joined.push({ text: `SKU-440${i} Widget model ${'ABCDEF'[i]} with extended warranty`, x0: 64, x1: 300, y0: 152 + i * 18, y1: 165 + i * 18 });
  const [tj] = detectTables(groupRows(joined), unit, hrules, vrules);
  assert.deepEqual(tableRows(tj!)[1], ['SKU-4400', 'Widget model A with extended warranty', '2', '$30.00', '$60.00']);
  // A decorative line that doesn't run down the table is ignored.
  const [t2] = detectTables(groupRows(items), unit, hrules, [{ x: 200, y0: 130, y1: 140 }]);
  assert.equal(t2!.xs.length - 1, 4);
});

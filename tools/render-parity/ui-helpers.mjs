// Shared E2E helpers for the Acrobat-style workspace: quick tools + right rail
// buttons are on screen; tool sub-commands live in the All tools panel; view
// commands live in the rail's "Page display" menu; the app menus live in the
// single ☰ "Menu". These find a command wherever it lives and click it.

const MAP = {
  // test name → where it lives now
  Note: { quick: 'Add comment (N)' },
  'Organize pages': { panel: 'organize', row: 'Open page organizer' },
  Properties: { rail: 'Properties' },
};

async function visibleButton(page, name) {
  const btn = page.getByRole('button', { name, exact: typeof name === 'string' });
  const n = await btn.count();
  for (let i = 0; i < n; i++) if (await btn.nth(i).isVisible()) return btn.nth(i);
  return null;
}

/** Open the All tools panel on a category (`edit`, `comment`, `organize`…). */
export async function toolPanel(page, cat) {
  const panel = page.locator('#cpdf-tools-panel');
  if (!(await panel.count())) {
    await page.locator('.cpdf__tab[data-tab="all"]').click();
    await panel.waitFor({ state: 'visible' });
  }
  if ((await panel.getAttribute('data-cat')) === cat) return panel;
  if ((await panel.getAttribute('data-cat')) !== 'all') await page.getByRole('button', { name: 'Back to all tools' }).click();
  await panel.locator(`.cpdf__tp-cat[data-cat="${cat}"]`).click();
  return panel;
}

/** Click a tool / command by name, wherever the Acrobat layout keeps it. */
export async function tool(page, name) {
  const mapped = typeof name === 'string' ? MAP[name] : null;
  if (mapped?.quick) return (await visibleButton(page, mapped.quick))?.click();
  if (mapped?.rail) return page.getByRole('button', { name: mapped.rail, exact: true }).click();
  if (mapped?.panel === 'organize') {
    // Picking the category opens the page organizer itself (Acrobat).
    const panel = page.locator('#cpdf-tools-panel');
    if ((await panel.count()) && (await panel.getAttribute('data-cat')) === 'organize') return panel.locator('.cpdf__tp-row', { hasText: mapped.row }).first().click();
    return toolPanel(page, 'organize');
  }
  if (mapped?.panel) {
    const panel = await toolPanel(page, mapped.panel);
    return panel.locator('.cpdf__tp-row', { hasText: mapped.row }).first().click();
  }
  // Quick text edits → Edit a PDF → Edit text (toggles; "Stop editing text").
  if (name instanceof RegExp && /Quick text edits/.test(name.source)) {
    const panel = await toolPanel(page, 'edit');
    return panel.locator('.cpdf__tp-row', { hasText: /^(Edit text|Stop editing text)/ }).first().click();
  }
  const btn = await visibleButton(page, name);
  if (btn) return btn.click();
  // View commands: the rail's "Page display" menu.
  await page.getByRole('button', { name: 'Page display' }).click();
  const menu = page.getByRole('menu', { name: 'Page display' });
  await menu.waitFor({ state: 'visible' });
  await menu.locator('[role^="menuitem"]').filter({ hasText: name }).first().click();
}

/** Open the app's ☰ Menu. */
export async function appMenu(page) {
  await page.getByRole('button', { name: 'Menu', exact: true }).first().click();
}

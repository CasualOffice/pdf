// Shared E2E helpers for the Chrome-style single bar: second-tier tools and
// view commands live in the ⋮ "More tools" menu; the app menus live in the
// single ☰ "Menu". These open the right place and click by name.

/** Click a tool by name: a visible bar button if there is one, else the ⋮ More item. */
export async function tool(page, name) {
  const btn = page.getByRole('button', { name, exact: typeof name === 'string' });
  if ((await btn.count()) && (await btn.first().isVisible())) return btn.first().click();
  await page.getByRole('button', { name: 'More tools' }).click();
  const menu = page.getByRole('menu', { name: 'More tools' });
  const label = name instanceof RegExp && /Quick text edits/.test(name.source) ? /^(Edit text|Stop editing text)/ : name;
  await menu.locator('[role^="menuitem"]').filter({ hasText: label }).first().click();
}

/** Open the app's ☰ Menu (it replaced the File/Edit/View/Pages/Protect/Help bar). */
export async function appMenu(page) {
  await page.getByRole('button', { name: 'Menu', exact: true }).first().click();
}

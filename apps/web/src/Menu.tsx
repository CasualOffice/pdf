// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * A Google-Docs-style menu bar (File / View / Help …). One menu open at a time;
 * hovering switches between open menus. Accessible: each top button is a
 * `aria-haspopup` menu trigger, items are `role="menuitem"` (or
 * `menuitemcheckbox` for toggles), Escape closes — however the menu was opened.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { setFocusReturn, keyLabel } from '@casualoffice/pdf';

export interface MenuItemDef {
  label?: string;
  shortcut?: string;
  onSelect?: () => void;
  disabled?: boolean;
  checked?: boolean;
  divider?: boolean;
  /** A non-interactive group heading. */
  heading?: string;
  /** A submenu (e.g. the ☰ Menu's File ▸ / Edit ▸ …). Opens beside the item on
   *  wide screens and replaces the list (with a Back row) on phones. */
  submenu?: MenuItemDef[] | (() => MenuItemDef[]);
}
export interface MenuDef {
  label: string;
  /** Optional icon shown instead of the label text (button keeps `label` as its
   *  accessible name). */
  icon?: ReactNode;
  /** Items, or a function evaluated when the menu renders open — so entries
   *  that mirror editor state (checked, disabled) are always current. */
  items: MenuItemDef[] | (() => MenuItemDef[]);
}

export const menuItemsOf = (m: MenuDef): MenuItemDef[] => (typeof m.items === 'function' ? m.items() : m.items);
const subItemsOf = (it: MenuItemDef): MenuItemDef[] => (typeof it.submenu === 'function' ? it.submenu() : it.submenu ?? []);
/** Phones drill into a submenu instead of opening a flyout beside it. */
const isNarrow = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 40rem)').matches;
const CheckMark = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" focusable="false">
    <polyline points="5 12.5 10 17.5 19 6.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function MenuBar({ menus }: { menus: MenuDef[] }) {
  const [open, setOpen] = useState<number | null>(null);
  // Open submenu (index of its parent item) — flyout on wide screens, drilled-in
  // list on phones. `subTop` places the flyout level with its parent item.
  const [sub, setSub] = useState<number | null>(null);
  const [subTop, setSubTop] = useState(0);
  const [subLeft, setSubLeft] = useState(0);
  const [drill, setDrill] = useState(false);
  const subRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setSub(null); setDrill(false); }, [open]);
  // Tracks whether the last open was via keyboard, so we only pull focus into the
  // dropdown for keyboard users (a mouse hover-switch shouldn't steal focus).
  const keyboardOpenRef = useRef(false);
  const ref = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (open === null) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(null);
    };
    // Escape closes the menu however it was opened: a mouse-opened menu doesn't
    // hold focus, so the dropdown's own key handler would never see the key.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      // Esc steps out of a submenu first, then closes the menu.
      if (sub !== null) { closeSub(true); return; }
      const trigger = triggerRefs.current[open];
      setOpen(null);
      trigger?.focus();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, sub]);

  // Move focus onto the first enabled item when a menu opens via keyboard.
  useEffect(() => {
    if (open === null || !keyboardOpenRef.current) return;
    menuItems()[0]?.focus();
  }, [open]);

  const menuItems = (root: HTMLElement | null = dropdownRef.current) =>
    Array.from(root?.querySelectorAll<HTMLButtonElement>(':scope > [role^="menuitem"]:not([disabled])') ?? []);
  const parentBtn = (j: number) => dropdownRef.current?.querySelector<HTMLButtonElement>(`[data-sub-index="${j}"]`) ?? null;
  const openSub = (j: number, focusFirst: boolean) => {
    const btn = parentBtn(j);
    const dd = dropdownRef.current;
    if (btn && dd) {
      setSubTop(btn.offsetTop - dd.scrollTop);
      // Beside the parent list; flip to its left when there's no room.
      const r = dd.getBoundingClientRect();
      const room = window.innerWidth - r.right;
      setSubLeft(room >= 240 ? dd.offsetLeft + dd.offsetWidth - 4 : dd.offsetLeft - 244);
    }
    setDrill(isNarrow());
    setSub(j);
    if (focusFirst) requestAnimationFrame(() => menuItems(subRef.current)[0]?.focus());
  };
  const closeSub = (refocus: boolean) => {
    const j = sub;
    setSub(null);
    setDrill(false);
    if (refocus && j !== null) requestAnimationFrame(() => parentBtn(j)?.focus());
  };
  const onSubKeyDown = (e: React.KeyboardEvent) => {
    const items = menuItems(subRef.current);
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); closeSub(true); return; }
    if (e.key === 'Tab') { setOpen(null); return; }
    if (!items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); items[(idx + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); items[(idx - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); items[0].focus(); }
    else if (e.key === 'End') { e.preventDefault(); e.stopPropagation(); items[items.length - 1].focus(); }
  };

  const openMenu = (i: number, viaKeyboard: boolean) => {
    keyboardOpenRef.current = viaKeyboard;
    setOpen(i);
  };

  const onTriggerKeyDown = (e: React.KeyboardEvent, i: number) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(i, true); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); openMenu(i, true); }
    else if (e.key === 'ArrowRight' && menus.length > 1) { e.preventDefault(); openMenu((i + 1) % menus.length, true); }
    else if (e.key === 'ArrowLeft' && menus.length > 1) { e.preventDefault(); openMenu((i - 1 + menus.length) % menus.length, true); }
  };

  const onDropdownKeyDown = (e: React.KeyboardEvent, i: number) => {
    const items = menuItems();
    if (e.key === 'Tab') { setOpen(null); return; } // let focus leave naturally
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(idx + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(idx - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
    else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
    else if (e.key === 'ArrowRight' && (document.activeElement as HTMLElement)?.dataset.subIndex !== undefined) {
      e.preventDefault();
      openSub(Number((document.activeElement as HTMLElement).dataset.subIndex), true);
    }
    else if (e.key === 'ArrowRight' && menus.length > 1) { e.preventDefault(); openMenu((i + 1) % menus.length, true); }
    else if (e.key === 'ArrowLeft' && menus.length > 1) { e.preventDefault(); openMenu((i - 1 + menus.length) % menus.length, true); }
  };

  const run = (i: number, it: MenuItemDef) => {
    // Focus goes back to the trigger BEFORE the command runs: the item is about
    // to unmount, and a dialog the command opens must hand focus back to
    // something real when it closes.
    const trigger = triggerRefs.current[i];
    setOpen(null);
    trigger?.focus();
    setFocusReturn(trigger ?? null);
    it.onSelect?.();
  };

  return (
    <div className="menubar" ref={ref}>
      {menus.map((m, i) => (
        <div className="menubar__menu" key={m.label}>
          <button
            type="button"
            ref={(el) => { triggerRefs.current[i] = el; }}
            className={m.icon ? 'menubar__btn menubar__btn--icon' : 'menubar__btn'}
            data-open={open === i ? 'true' : undefined}
            aria-haspopup="menu"
            aria-expanded={open === i}
            aria-label={m.label}
            onClick={() => (open === i ? setOpen(null) : openMenu(i, false))}
            onKeyDown={(e) => onTriggerKeyDown(e, i)}
            onMouseEnter={() => open !== null && openMenu(i, false)}
          >
            {m.icon ? <>{m.icon}<span className="menubar__btn-label">{m.label}</span></> : m.label}
          </button>
          {open === i && (() => {
            const items = menuItemsOf(m);
            const subItems = sub !== null && items[sub]?.submenu ? subItemsOf(items[sub]) : null;
            const renderItems = (list: MenuItemDef[], inSub: boolean) =>
              list.map((it, j) =>
                it.divider ? (
                  <div className="menubar__divider" key={j} role="separator" />
                ) : it.heading ? (
                  <div className="menubar__heading" key={j} role="presentation">{it.heading}</div>
                ) : it.submenu && !inSub ? (
                  <button
                    key={j}
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={sub === j}
                    data-sub-index={j}
                    data-open={sub === j ? 'true' : undefined}
                    className="menubar__item menubar__item--sub"
                    disabled={it.disabled}
                    onClick={() => { if (sub !== j) openSub(j, false); }}
                    onMouseEnter={() => { if (!isNarrow() && sub !== j) openSub(j, false); }}
                  >
                    <span className="menubar__check" aria-hidden="true" />
                    <span className="menubar__item-label">{it.label}</span>
                    <span className="menubar__chev" aria-hidden="true">›</span>
                  </button>
                ) : (
                  <button
                    key={j}
                    type="button"
                    role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                    aria-checked={it.checked === undefined ? undefined : it.checked}
                    className="menubar__item"
                    data-checked={it.checked ? 'true' : undefined}
                    disabled={it.disabled}
                    onClick={() => run(i, it)}
                    onMouseEnter={() => { if (!inSub && sub !== null && !drill) setSub(null); }}
                  >
                    <span className="menubar__check" aria-hidden="true">{it.checked && <CheckMark />}</span>
                    <span className="menubar__item-label">{it.label}</span>
                    {it.shortcut && <span className="menubar__item-sc">{keyLabel(it.shortcut)}</span>}
                  </button>
                ),
              );
            return (
              <>
                <div className="menubar__dropdown" role="menu" aria-label={m.label} ref={dropdownRef} onKeyDown={(e) => onDropdownKeyDown(e, i)} hidden={drill && !!subItems}>
                  {renderItems(items, false)}
                </div>
                {subItems && (
                  <div
                    className={drill ? 'menubar__dropdown menubar__dropdown--drill' : 'menubar__dropdown menubar__sub'}
                    role="menu"
                    aria-label={items[sub!].label}
                    ref={subRef}
                    style={drill ? undefined : { top: `calc(100% + 0.25rem + ${subTop}px)`, left: `${subLeft}px` }}
                    onKeyDown={onSubKeyDown}
                  >
                    {drill && (
                      <button type="button" className="menubar__item menubar__back" onClick={() => closeSub(true)}>
                        <span className="menubar__check" aria-hidden="true">‹</span>
                        <span className="menubar__item-label">{items[sub!].label}</span>
                      </button>
                    )}
                    {renderItems(subItems, true)}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      ))}
    </div>
  );
}

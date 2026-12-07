import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Icon } from "./Icon";

/** What a control says on hover, in the app's own tooltip (`Tips`): its name and, as key caps, the
 * shortcuts that do the same (bindings such as `Shift+V`). */
export function tipProps(label: string, keys?: string[]): Record<string, string> {
  const bound = keys?.filter(Boolean) ?? [];
  return bound.length ? { "data-tip": label, "data-keys": bound.join("|") } : { "data-tip": label };
}

export function Segmented<T extends string>(props: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div className={`segmented ${props.className ?? ""}`} role="tablist">
      {props.options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={o.value === props.value}
          className={o.value === props.value ? "on" : ""}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A number in `text` typed by hand: a comma may be the decimal point, a unit after it is left out. */
export function typedNumber(text: string): number | null {
  const m = /^\s*([-−+]?\s*(?:\d+(?:[.,]\d*)?|[.,]\d+))\s*[^\d.,]*$/.exec(text);
  return m ? Number(m[1].replace(/[−\s]/g, (c) => (c === "−" ? "-" : "")).replace(",", ".")) : null;
}

/** A slider whose value also stands in a field to type it in: Enter or leaving the field sets it, Escape puts it
 * back, ↑ and ↓ step. The field shows the value times `scale` (a share as a percentage), to `digits` decimals,
 * followed by `unit`; a number typed in is held to the slider's range but not to its steps. `onStart` and `onEnd`
 * bracket a drag of the slider and a visit to the field, the changes made in one go. */
export function NumberSlider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  scale?: number;
  digits?: number;
  unit?: string;
  className?: string;
  onStart?: () => void;
  onEnd?: () => void;
  onDoubleClick?: () => void;
}) {
  const scale = props.scale ?? 1;
  const digits = props.digits ?? 0;
  const shown = String(Number((props.value * scale).toFixed(digits)));
  const [text, setText] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  // Escape leaves the field without setting what was typed in it.
  const dropping = useRef(false);
  const clamp = (v: number) => Math.min(props.max, Math.max(props.min, v));
  const set = (v: number) => {
    const value = clamp(Number(v.toFixed(6)));
    if (value !== props.value) props.onChange(value);
  };
  const typed = text === null ? null : typedNumber(text);
  return (
    <span className={`slider-value ${props.className ?? ""}`}>
      <input
        className="slider"
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        aria-label={props.label}
        onPointerDown={props.onStart}
        onPointerUp={props.onEnd}
        onDoubleClick={props.onDoubleClick}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      <label className={`num-field ${bad ? "bad" : ""}`}>
        <input
          value={text ?? shown}
          inputMode="decimal"
          spellCheck={false}
          autoComplete="off"
          size={Math.max(2, shown.length)}
          aria-label={props.label}
          aria-invalid={bad}
          data-own-escape=""
          onFocus={(e) => {
            e.currentTarget.select();
            props.onStart?.();
          }}
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (text !== null && typed === null) setBad(true);
              else e.currentTarget.blur();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              dropping.current = true;
              e.currentTarget.blur();
            } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const step = props.step * (e.shiftKey ? 10 : 1) * (e.key === "ArrowUp" ? 1 : -1);
              set((typed === null ? props.value : Number(typed.toFixed(digits)) / scale) + step);
              setText(null);
              setBad(false);
            }
          }}
          onBlur={() => {
            if (!dropping.current && typed !== null) set(Number(typed.toFixed(digits)) / scale);
            dropping.current = false;
            setText(null);
            setBad(false);
            props.onEnd?.();
          }}
        />
        {props.unit && <span>{props.unit}</span>}
      </label>
    </span>
  );
}
export function Stars(props: { value: number; onChange?: (value: number) => void; size?: number; tips?: { label: string; key: string }[] }) {
  const size = props.size ?? 18;
  const [hovered, setHovered] = useState(0);
  const interactive = !!props.onChange;
  return (
    <div className="stars" role="radiogroup" onPointerLeave={() => setHovered(0)}>
      {[1, 2, 3, 4, 5].map((n) => {
        const on = n <= props.value;
        const preview = interactive && hovered > 0 && n <= hovered;
        const clearing = interactive && hovered > 0 && hovered === props.value && n <= props.value;
        return (
          <button
            key={n}
            className={`${on ? "on" : ""} ${preview && !on ? "preview" : ""} ${clearing ? "clearing" : ""}`}
            aria-label={`${n}`}
            {...(props.tips ? tipProps(props.tips[n - 1].label, [props.tips[n - 1].key]) : {})}
            aria-checked={n === props.value}
            role="radio"
            tabIndex={-1}
            disabled={!interactive}
            onPointerEnter={(e) => interactive && e.pointerType !== "touch" && setHovered(n)}
            // Tapping the current rating clears it.
            onClick={() => props.onChange?.(n === props.value ? 0 : n)}
          >
            <Icon name="star" size={size} fill={on || preview} />
          </button>
        );
      })}
    </div>
  );
}

export function Toggle(props: { checked: boolean; onChange: (checked: boolean) => void; label?: string }) {
  return (
    <button
      className={`switch ${props.checked ? "on" : ""}`}
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      onClick={() => props.onChange(!props.checked)}
    >
      <span />
    </button>
  );
}

export function IconButton(props: {
  icon: string;
  label: string;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
  size?: number;
  className?: string;
  /** Bindings of the shortcuts that do the same, shown on hover. */
  keys?: string[];
}) {
  return (
    <button
      className={`icon-button ${props.active ? "on" : ""} ${props.className ?? ""}`}
      {...tipProps(props.label, props.keys)}
      aria-label={props.label}
      aria-pressed={props.active}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <Icon name={props.icon} size={props.size ?? 20} />
    </button>
  );
}

/** The least room kept between a menu and the edge of the window, in pixels. */
const EDGE = 8;

/** Keeps an open menu inside the window: one that opens upwards is centred on its button whatever its
 * width, and any menu that would cross an edge of the window is moved back inside. A menu opening downwards
 * in a box that scrolls or clips (a sheet) opens upwards instead when it would be cut off below and there is
 * more room above. `again` changes when the menu's contents do. */
export function useInsideWindow(menu: RefObject<HTMLElement | null>, open: boolean, again?: unknown) {
  useLayoutEffect(() => {
    const el = menu.current;
    if (!open || !el) return;
    el.style.translate = "";
    el.classList.remove("above");
    if (el.classList.contains("up")) el.style.marginLeft = `${-el.offsetWidth / 2}px`;
    const r = el.getBoundingClientRect();
    // The rectangle is still growing with the opening animation; its centre is not.
    const left = (r.left + r.right - el.offsetWidth) / 2;
    const out = Math.max(0, left + el.offsetWidth - (window.innerWidth - EDGE)) || Math.min(0, left - EDGE);
    if (out) el.style.translate = `${-out}px 0`;
    const anchor = el.parentElement;
    if (el.classList.contains("up") || !anchor) return;
    let box: Element | null = anchor.parentElement;
    while (box && box !== document.body && getComputedStyle(box).overflowY === "visible") box = box.parentElement;
    const a = anchor.getBoundingClientRect();
    const bounds = box && box !== document.body ? box.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const below = Math.min(bounds.bottom, window.innerHeight) - a.bottom;
    const above = a.top - Math.max(bounds.top, 0);
    if (el.offsetHeight + EDGE > below && above > below) el.classList.add("above");
  }, [menu, open, again]);
}

export type MenuItem =
  | { label: string; onSelect: () => void; checked?: boolean; icon?: string; badge?: ReactNode; danger?: boolean; hint?: string; disabled?: boolean; keepOpen?: boolean }
  /** A level further down: choosing it shows `items` in place of the menu, with a way back. */
  | { label: string; items: MenuItem[]; checked?: boolean; icon?: string; badge?: ReactNode; hint?: string }
  | { section: string }
  | { custom: ReactNode }
  | "divider";

/** A field at the top of a menu: while something is typed in it the menu shows what `find` gives. */
export type MenuSearch = { placeholder: string; find: (query: string) => MenuItem[] };

/** The entries of a menu. `close` runs before an entry's action unless it keeps the menu open; `down` opens a level. */
function MenuEntries(props: { items: MenuItem[]; close: () => void; down?: (label: string) => void }) {
  return (
    <>
      {props.items.map((item, i) =>
        item === "divider" ? (
          <hr key={i} />
        ) : "section" in item ? (
          <div key={i} className="menu-section">
            {item.section}
          </div>
        ) : "custom" in item ? (
          <div key={i} className="menu-custom">
            {item.custom}
          </div>
        ) : "items" in item ? (
          <button key={i} role="menuitem" aria-haspopup="menu" className="menu-level" onClick={() => props.down?.(item.label)}>
            <span className="menu-check">{item.icon ? <Icon name={item.icon} size={15} /> : null}</span>
            {item.badge}
            <span className="menu-label">{item.label}</span>
            {item.checked && <span className="menu-dot level-dot" aria-hidden="true" />}
            {item.hint && <span className="menu-hint">{item.hint}</span>}
            <Icon name="chevronRight" size={13} />
          </button>
        ) : (
          <button
            key={i}
            role="menuitem"
            disabled={item.disabled}
            className={item.danger ? "danger" : undefined}
            onClick={() => {
              if (!item.keepOpen) props.close();
              item.onSelect();
            }}
          >
            <span className="menu-check">{item.checked ? <Icon name="check" size={14} /> : item.icon ? <Icon name={item.icon} size={15} /> : null}</span>
            {item.badge}
            <span className="menu-label">{item.label}</span>
            {item.hint && <span className="menu-hint">{item.hint}</span>}
          </button>
        ),
      )}
    </>
  );
}

/** The entries `trail` leads to, by the labels of the levels gone down; a level that is no longer there ends it. */
function levelOf(items: MenuItem[], trail: string[]): { items: MenuItem[]; depth: number } {
  let at = items;
  let depth = 0;
  for (const label of trail) {
    const next = at.find((i): i is Extract<MenuItem, { items: MenuItem[] }> => typeof i === "object" && "items" in i && i.label === label);
    if (!next) break;
    at = next.items;
    depth++;
  }
  return { items: at, depth };
}

/** Moves keyboard focus among menu items when ArrowUp / ArrowDown / Home / End are pressed. */
function stepMenuFocus(container: HTMLElement | null, key: string): boolean {
  if (!container) return false;
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
  if (!buttons.length) return false;
  const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
  let next = -1;
  if (key === "ArrowDown") next = i < 0 ? 0 : (i + 1) % buttons.length;
  else if (key === "ArrowUp") next = i <= 0 ? buttons.length - 1 : i - 1;
  else if (key === "Home") next = 0;
  else if (key === "End") next = buttons.length - 1;
  else return false;
  buttons[next].focus();
  return true;
}

/** A button that opens a small popover menu. Entries with `items` lead a level down (→ opens, ← or the first
 * row goes back); with `search` a field at the top finds entries at any level. */
export function Menu(props: { button: ReactNode; label: string; items: MenuItem[]; align?: "left" | "right"; up?: boolean; className?: string; keys?: string[]; search?: MenuSearch }) {
  const [open, setOpenState] = useState(false);
  const [trail, setTrail] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    setTrail([]);
    setQuery("");
  };
  const level = levelOf(props.items, trail);
  const searching = !!props.search && !!query.trim() && !level.depth;
  const shown = searching ? props.search!.find(query.trim()) : level.items;
  const up = () => setTrail((t) => t.slice(0, level.depth - 1));
  const down = (label: string) => setTrail((t) => [...t.slice(0, level.depth), label]);
  useInsideWindow(menu, open, `${trail.join("/")}|${searching}`);
  // A level that opens starts at its first entry for the keys, and the menu keeps its corner on screen.
  const moved = useRef(false);
  useLayoutEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    menu.current?.querySelector<HTMLButtonElement>(level.depth ? '.menu-back + [role="menuitem"], .menu-back ~ [role="menuitem"]' : '[role="menuitem"]')?.focus();
  }, [trail, level.depth]);
  useEffect(() => {
    if (!open) return;
    const onEvent = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        const field = (e.target as Element | null)?.closest?.(".menu-search");
        if (e.key === "Escape") {
          // Escape closes only the menu, not the screen underneath, nor full screen; a level or a search goes first.
          e.stopPropagation();
          e.preventDefault();
          if (field && (e.target as HTMLInputElement).value) setQuery("");
          else if (level.depth) {
            moved.current = true;
            up();
          } else setOpen(false);
          return;
        }
        const focused = document.activeElement as HTMLElement | null;
        if (!field && e.key === "ArrowRight" && focused?.getAttribute("aria-haspopup") === "menu") {
          e.stopPropagation();
          e.preventDefault();
          moved.current = true;
          focused.click();
          return;
        }
        if (!field && (e.key === "ArrowLeft" || e.key === "Backspace") && level.depth) {
          e.stopPropagation();
          e.preventDefault();
          moved.current = true;
          up();
          return;
        }
        if (stepMenuFocus(menu.current, e.key)) {
          e.stopPropagation();
          e.preventDefault();
        }
      } else if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onEvent, true);
    window.addEventListener("keydown", onEvent, true);
    return () => {
      window.removeEventListener("pointerdown", onEvent, true);
      window.removeEventListener("keydown", onEvent, true);
    };
  }, [open, level.depth]);
  return (
    <div className={`menu-anchor ${props.className ?? ""}`} ref={ref}>
      <button className={`icon-button ${open ? "on" : ""}`} {...tipProps(props.label, props.keys)} aria-label={props.label} aria-expanded={open} onClick={() => setOpen(!open)}>
        {props.button}
      </button>
      {open && (
        <div ref={menu} className={`menu solid ${props.align === "left" ? "left" : "right"} ${props.up ? "up" : ""} ${props.search ? "searchable" : ""}`} role="menu">
          {props.search && !level.depth && (
            <label className="menu-search">
              <Icon name="search" size={13} />
              <input
                value={query}
                placeholder={props.search.placeholder}
                aria-label={props.search.placeholder}
                spellCheck={false}
                autoComplete="off"
                data-own-escape=""
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.click();
                }}
              />
            </label>
          )}
          {level.depth > 0 && (
            <>
              <button role="menuitem" className="menu-back" onClick={() => ((moved.current = true), up())}>
                <span className="menu-check">
                  <Icon name="back" size={14} />
                </span>
                <span className="menu-label">{trail[level.depth - 1]}</span>
              </button>
              <hr />
            </>
          )}
          <MenuEntries items={shown} close={() => setOpen(false)} down={(label) => ((moved.current = true), down(label))} />
        </div>
      )}
    </div>
  );
}

/** A menu opened at pointer coordinates (right-click), clamped inside the window. */
export function ContextMenu(props: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.min(window.innerWidth - w - EDGE, Math.max(EDGE, props.x));
    const top = Math.min(window.innerHeight - h - EDGE, Math.max(EDGE, props.y));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [props.x, props.y, props.items.length]);

  useEffect(() => {
    const onEvent = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          props.onClose();
          return;
        }
        if (stepMenuFocus(menu.current, e.key)) {
          e.stopPropagation();
          e.preventDefault();
        }
      } else if (!menu.current?.contains(e.target as Node)) {
        props.onClose();
      }
    };
    window.addEventListener("pointerdown", onEvent, true);
    window.addEventListener("keydown", onEvent, true);
    window.addEventListener("wheel", props.onClose, { capture: true, passive: true });
    window.addEventListener("blur", props.onClose);
    return () => {
      window.removeEventListener("pointerdown", onEvent, true);
      window.removeEventListener("keydown", onEvent, true);
      window.removeEventListener("wheel", props.onClose, true);
      window.removeEventListener("blur", props.onClose);
    };
  }, [props.onClose]);

  return (
    <div ref={menu} className="menu solid context-menu" role="menu" style={{ left: props.x, top: props.y }}>
      <MenuEntries items={props.items.filter((i) => typeof i !== "object" || !("items" in i))} close={props.onClose} />
    </div>
  );
}

/** Without `onClose` the sheet stays until whatever it shows has finished. `tabs` stay put above what scrolls. */
export function Sheet(props: { title: string; sectionTitle?: string; onClose?: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; tabs?: ReactNode; sidebar?: ReactNode; className?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A field that puts back what was typed on Escape gets it first.
      if (e.key === "Escape" && !(e.target as Element | null)?.closest?.("[data-own-escape]")) {
        e.stopPropagation();
        if (!props.onClose) return;
        e.preventDefault();
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [props.onClose]);
  return (
    <div className="sheet-backdrop" onPointerDown={(e) => e.target === e.currentTarget && props.onClose?.()}>
      <section className={`sheet solid ${props.wide ? "wide" : ""} ${props.tabs ? "tabbed" : ""} ${props.sidebar ? "with-sidebar" : ""} ${props.className ?? ""}`} role="dialog" aria-modal="true" aria-label={props.title}>
        {props.sidebar ? (
          <div className="sheet-split">
            <aside className="sheet-sidebar">
              <h2>{props.title}</h2>
              {props.sidebar}
            </aside>
            <div className="sheet-content">
              <div className="sheet-content-head">
                <h3>{props.sectionTitle ?? ""}</h3>
                {props.onClose && (
                  <button className="sheet-close" aria-label="Close" onClick={props.onClose}>
                    <Icon name="x" size={14} />
                  </button>
                )}
              </div>
              <div className="sheet-body">{props.children}</div>
              {props.footer && <footer>{props.footer}</footer>}
            </div>
          </div>
        ) : (
          <>
            <header>
              <h2>{props.title}</h2>
              {props.onClose && (
                <button className="sheet-close" aria-label="Close" onClick={props.onClose}>
                  <Icon name="x" size={14} />
                </button>
              )}
            </header>
            {props.tabs && <div className="sheet-tabs">{props.tabs}</div>}
            <div className="sheet-body">{props.children}</div>
            {props.footer && <footer>{props.footer}</footer>}
          </>
        )}
      </section>
    </div>
  );
}

export function Row(props: { label: ReactNode; hint?: ReactNode; children?: ReactNode; onClick?: () => void }) {
  return (
    <div className={`row ${props.onClick ? "tappable" : ""}`} onClick={props.onClick}>
      <div className="row-label">
        <span>{props.label}</span>
        {props.hint && <small>{props.hint}</small>}
      </div>
      {props.children && <div className="row-value">{props.children}</div>}
    </div>
  );
}

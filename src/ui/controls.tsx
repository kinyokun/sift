import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Icon } from "./Icon";
import { useT } from "../lib/i18n";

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
 * followed by `unit`; a number typed in is held to the slider's range but not to its steps. */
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
          onFocus={(e) => e.currentTarget.select()}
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

/** Keep popovers attached to the trigger (or right-click point) as the
 * contents, available space and on-screen keyboard change. The top layer
 * escapes sheet clipping without losing the viewer's theme or DOM ancestry. */
export function useInsideWindow(menu: RefObject<HTMLElement | null>, open: boolean, again?: unknown, point?: { x: number; y: number }) {
  const place = useRef<(() => void) | null>(null);
  const x = point?.x, y = point?.y;
  useLayoutEffect(() => {
    const el = menu.current;
    if (!open || !el) return;
    const anchor = x === undefined ? el.parentElement : null;
    const topLayer = typeof el.showPopover === "function";
    if (topLayer) {
      el.popover = "manual";
      el.showPopover();
    }
    const viewport = window.visualViewport;
    const layout = () => {
      const a = anchor?.getBoundingClientRect();
      let left = (viewport?.offsetLeft ?? 0) + EDGE;
      let top = (viewport?.offsetTop ?? 0) + EDGE;
      let right = left + (viewport?.width ?? window.innerWidth) - 2 * EDGE;
      let bottom = top + (viewport?.height ?? window.innerHeight) - 2 * EDGE;
      if (!topLayer) {
        // Older WebViews still position menus relative to their anchor.
        for (let box = anchor?.parentElement; box && box !== document.body; box = box.parentElement) {
          const css = getComputedStyle(box);
          if (css.overflowY === "visible" && css.overflowX === "visible") continue;
          const r = box.getBoundingClientRect();
          left = Math.max(left, r.left + EDGE);
          top = Math.max(top, r.top + EDGE);
          right = Math.min(right, r.right - EDGE);
          bottom = Math.min(bottom, r.bottom - EDGE);
        }
      }
      const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));
      el.style.setProperty("--menu-width", `${Math.max(0, right - left)}px`);
      const max = Math.min(560, bottom - top);
      let px = x ?? left, py = y ?? top;
      if (a) {
        const up = el.classList.contains("up");
        const gap = up ? 10 : 6;
        const above = a.top - gap - top, below = bottom - a.bottom - gap;
        const needed = Math.min(max, el.scrollHeight + 2);
        const flip = up ? above >= needed || above >= below : below < needed && above > below;
        const available = Math.min(max, Math.max(112, flip ? above : below));
        el.style.maxHeight = `${Math.max(0, available)}px`;
        px = up ? (a.left + a.right - el.offsetWidth) / 2 : el.classList.contains("left") ? a.left : a.right - el.offsetWidth;
        py = flip ? a.top - el.offsetHeight - gap : a.bottom + gap;
      } else {
        el.style.maxHeight = `${Math.max(0, max)}px`;
      }
      const local = a && !topLayer;
      el.style.left = `${clamp(px, left, right - el.offsetWidth) - (local ? a.left : 0)}px`;
      el.style.top = `${clamp(py, top, bottom - el.offsetHeight) - (local ? a.top : 0)}px`;
    };
    place.current = layout;
    const observer = new ResizeObserver(layout);
    observer.observe(el);
    if (anchor) observer.observe(anchor);
    const onScroll = (event: Event) => {
      if (!el.contains(event.target as Node)) layout();
    };
    window.addEventListener("resize", layout);
    document.addEventListener("scroll", onScroll, true);
    viewport?.addEventListener("resize", layout);
    viewport?.addEventListener("scroll", layout);
    return () => {
      place.current = null;
      observer.disconnect();
      window.removeEventListener("resize", layout);
      document.removeEventListener("scroll", onScroll, true);
      viewport?.removeEventListener("resize", layout);
      viewport?.removeEventListener("scroll", layout);
      if (topLayer && el.isConnected) el.hidePopover();
    };
  }, [menu, open, x, y]);
  useLayoutEffect(() => place.current?.(), [menu, open, again, x, y]);
}

export type MenuItem =
  | { label: string; onSelect: () => void; checked?: boolean | "mixed"; toggle?: boolean; icon?: string; badge?: ReactNode; danger?: boolean; hint?: string; disabled?: boolean; keepOpen?: boolean }
  | { label: string; items: MenuItem[]; search?: MenuSearch; checked?: boolean; icon?: string; badge?: ReactNode; hint?: string; disabled?: boolean }
  | { section: string }
  | { custom: ReactNode }
  | "divider";

export type MenuSearch = { placeholder: string; find: (query: string) => MenuItem[] };

type Branch = Extract<MenuItem, { items: MenuItem[] }>;
type TrailStep = { label: string; index: number; query: string; scroll: number };
type Start = "first" | "last" | "search";
type Snapshot = { items: MenuItem[]; search?: MenuSearch; label?: string };

const branch = (item?: MenuItem): item is Branch => !!item && typeof item === "object" && "items" in item;
const results = (level: Snapshot, query: string) => level.search && query.trim() ? level.search.find(query.trim()) : level.items;

/** Resolve each step against the current items, so counts, checkmarks and
 * callbacks stay current. Two adjacent submenus can have the same name. */
function levelOf(root: Snapshot, trail: TrailStep[]) {
  let level = root, depth = 0;
  for (const step of trail) {
    const list = results(level, step.query);
    const at = list[step.index];
    const next = branch(at) && at.label === step.label ? at : list.find((item): item is Branch => branch(item) && item.label === step.label);
    if (!next || next.disabled) break;
    level = next;
    depth++;
  }
  return { level, depth };
}

function MenuEntries(props: { items: MenuItem[]; close: () => void; down: (index: number, label: string) => void }) {
  return (
    <>
      {props.items.map((item, i) => {
        if (item === "divider") return <hr key={i} />;
        if ("section" in item) return <div key={i} className="menu-section">{item.section}</div>;
        if ("custom" in item) return <div key={i} className="menu-custom">{item.custom}</div>;
        const deeper = branch(item);
        const toggle = !deeper && item.checked !== undefined && (item.toggle || item.keepOpen);
        return (
          <button
            key={i}
            type="button"
            role={toggle ? "menuitemcheckbox" : "menuitem"}
            aria-checked={toggle ? item.checked : undefined}
            aria-current={!toggle && item.checked === true ? true : undefined}
            data-menu-index={i}
            aria-haspopup={deeper ? "menu" : undefined}
            disabled={item.disabled}
            className={deeper ? "menu-level" : item.danger ? "danger" : undefined}
            onClick={() => {
              if (deeper) return props.down(i, item.label);
              if (!item.keepOpen) props.close();
              item.onSelect();
            }}
          >
            <span className="menu-check">
              {item.checked === "mixed" ? "–" : !deeper && item.checked ? <Icon name="check" size={14} /> : item.icon ? <Icon name={item.icon} size={15} /> : null}
            </span>
            {item.badge}
            <span className="menu-label">{item.label}</span>
            {deeper && item.checked && <span className="menu-dot level-dot" aria-hidden="true" />}
            {item.hint && <span className="menu-hint">{item.hint}</span>}
            {deeper && <Icon name="chevronRight" size={13} />}
          </button>
        );
      })}
    </>
  );
}

const controls = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(
  'button:enabled, input:enabled:not([type="hidden"]), textarea:enabled, select:enabled, [contenteditable="true"]',
)].filter((item) => item.getClientRects().length > 0);

/** Only scroll the menu. Scrolling a parent sheet can move the opener. */
function focusInside(el: HTMLElement, target: HTMLElement) {
  target.focus({ preventScroll: true });
  if (target === el || target.closest(".menu-head")) return;
  const panel = el.getBoundingClientRect();
  const entry = target.getBoundingClientRect();
  const top = panel.top + (el.querySelector<HTMLElement>(".menu-head")?.offsetHeight ?? 0) + 5;
  if (entry.top < top) el.scrollTop -= top - entry.top;
  else if (entry.bottom > panel.bottom - 5) el.scrollTop += entry.bottom - panel.bottom + 5;
}

function MenuSurface(props: Snapshot & {
  id?: string; trigger?: RefObject<HTMLButtonElement | null>; point?: { x: number; y: number };
  align?: "left" | "right"; up?: boolean; start: Start; close: () => void;
}) {
  const t = useT();
  const menu = useRef<HTMLDivElement>(null);
  const [trail, setTrail] = useState<TrailStep[]>([]);
  const [query, setQuery] = useState("");
  const { level, depth } = levelOf(props, trail);
  const field = useRef<HTMLInputElement>(null);
  const pending = useRef<Start | TrailStep | null>(props.start);
  const opener = useRef<HTMLElement | null>(null);
  const release = useRef(true);
  const dismiss = (restore = true) => {
    release.current = restore;
    props.close();
  };
  const back = () => {
    const previous = trail[depth - 1];
    if (!previous) return dismiss();
    pending.current = previous;
    setQuery(previous.query);
    setTrail(trail.slice(0, depth - 1));
  };
  const enter = (index: number, label: string) => {
    pending.current = window.matchMedia("(pointer: coarse)").matches ? "first" : "search";
    setTrail([...trail.slice(0, depth), { label, index, query, scroll: menu.current?.scrollTop ?? 0 }]);
    setQuery("");
  };

  useLayoutEffect(() => {
    const el = menu.current!;
    const active = document.activeElement;
    opener.current = props.trigger?.current ?? (active instanceof HTMLElement ? active : null);
    return () => {
      const target = opener.current;
      if (release.current && target?.isConnected && (el.contains(document.activeElement) || document.activeElement === document.body)) {
        target.focus({ preventScroll: true });
      }
    };
  }, [props.trigger]);
  useInsideWindow(menu, true, `${depth}:${query}`, props.point);

  useLayoutEffect(() => {
    const el = menu.current!;
    if (trail.length !== depth) {
      pending.current = trail[depth];
      setQuery(trail[depth].query);
      setTrail(trail.slice(0, depth));
      return;
    }
    const next = pending.current;
    if (!next && el.contains(document.activeElement)) return;
    pending.current = null;
    const list = controls(el).filter((entry) => !entry.closest(".menu-head"));
    const restore = typeof next === "object" && next;
    if (next) el.scrollTop = restore ? restore.scroll : 0;
    const parent = restore && (list.find((b) => b.dataset.menuIndex === String(restore.index) && b.querySelector(".menu-label")?.textContent === restore.label)
      ?? list.find((b) => b.classList.contains("menu-level") && b.querySelector(".menu-label")?.textContent === restore.label));
    const target = parent || (next === "search" && field.current) || (next === "last" ? list.at(-1) : list[0]);
    focusInside(el, target || field.current || el.querySelector<HTMLElement>(".menu-back") || el);
  });

  useEffect(() => {
    const el = menu.current!;
    const outside = (event: Event) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!el.contains(target) && !props.trigger?.current?.contains(target)) dismiss(event.type === "wheel");
    };
    const blur = () => dismiss(false);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("wheel", outside, { capture: true, passive: true });
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("wheel", outside, true);
      window.removeEventListener("blur", blur);
    };
  }, [props.close, props.trigger]);

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Let native editing and custom controls process their own keys first.
    // Nothing from this menu should trigger photo, viewer or app commands.
    e.stopPropagation();
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const el = e.currentTarget;
    const active = e.target as HTMLElement;
    const searching = active === field.current;
    if (e.key === "Escape") {
      e.preventDefault();
      if (query) {
        setQuery("");
        el.scrollTop = 0;
        field.current?.focus({ preventScroll: true });
      } else back();
      return;
    }
    if (e.key === "Tab") {
      const list = controls(el);
      const next = list.indexOf(active) + (e.shiftKey ? -1 : 1);
      if (list[next]) {
        e.preventDefault();
        focusInside(el, list[next]);
      } else {
        dismiss();
      }
      return;
    }
    if (searching) {
      if (depth && !query && e.key === "ArrowLeft") {
        e.preventDefault();
        return back();
      }
      if (!["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;
      e.preventDefault();
      const list = controls(el).filter((b) => !b.closest(".menu-head"));
      if (e.key === "Enter") list.find((b) => b.matches("[data-menu-index]"))?.click();
      else {
        const target = e.key === "ArrowUp" ? list.at(-1) : list[0];
        if (target) focusInside(el, target);
      }
      return;
    }
    if (active.closest("input,textarea,select,[contenteditable=true],[role=slider]")) return;
    if ((e.key === "ArrowLeft" || e.key === "Backspace") && depth) {
      e.preventDefault();
      back();
    } else if (e.key === "ArrowRight" && active.matches(".menu-level")) {
      e.preventDefault();
      active.click();
    } else if (["Home", "End", "ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      const list = controls(el);
      const i = list.indexOf(active);
      const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : e.key === "ArrowUp" ? i - 1 : i + 1;
      const target = list[(next + list.length) % list.length];
      if (target) focusInside(el, target);
    }
  };
  return (
    <div
      ref={menu}
      id={props.id}
      className={`menu solid menu-panel ${props.point ? "context-menu" : props.align === "left" ? "left" : "right"} ${props.up ? "up" : ""} ${level.search ? "searchable" : ""}`}
      role="menu"
      aria-label={level.label ?? t.more}
      data-own-escape=""
      tabIndex={-1}
      onKeyDown={onKey}
      onKeyUp={(e) => e.stopPropagation()}
      onBlur={(e) => {
        // A number field commits or cancels by blurring itself. Keep the next
        // key (especially Escape in a sheet) inside this level.
        const el = e.currentTarget;
        if (!e.relatedTarget) queueMicrotask(() => {
          if (el.isConnected && release.current && document.activeElement === document.body) el.focus({ preventScroll: true });
        });
      }}
      onWheel={(e) => e.stopPropagation()}
      onMouseDown={(e) => { if (!(e.target as HTMLElement).closest("button,input,label,textarea,select,[contenteditable=true]")) e.preventDefault(); }}
    >
      {(depth > 0 || level.search) && (
        <div className="menu-head">
          {depth > 0 && (
            <button type="button" role="menuitem" className="menu-back" onClick={back}>
              <span className="menu-check"><Icon name="back" size={14} /></span>
              <span className="menu-label">{level.label}</span>
              <span className="menu-hint">{t.back}</span>
            </button>
          )}
          {level.search && (
            <label className="menu-search">
              <Icon name="search" size={13} />
              <input
                ref={field}
                value={query}
                placeholder={level.search.placeholder}
                aria-label={level.search.placeholder}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (menu.current) menu.current.scrollTop = 0;
                }}
              />
            </label>
          )}
        </div>
      )}
      <MenuEntries key={depth} items={results(level, query)} close={dismiss} down={enter} />
    </div>
  );
}

/** A toolbar button and a menu share the anchor so a click on the button toggles the menu. */
export function Menu(props: { button: ReactNode; label: string; items: MenuItem[]; align?: "left" | "right"; up?: boolean; className?: string; keys?: string[]; search?: MenuSearch }) {
  const [start, setStart] = useState<Start | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <div className={`menu-anchor ${props.className ?? ""}`}>
      <button
        ref={trigger}
        type="button"
        className={`icon-button ${start ? "on" : ""}`}
        {...tipProps(props.label, props.keys)}
        aria-label={props.label}
        aria-controls={start ? id : undefined}
        aria-expanded={!!start}
        aria-haspopup="menu"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            setStart(e.key === "ArrowUp" ? "last" : "first");
          } else if (e.key === "Enter" || e.key === " ") e.stopPropagation();
        }}
        onClick={(e) => setStart(start ? null : !e.detail || !window.matchMedia("(pointer: coarse)").matches ? "search" : "first")}
      >
        {props.button}
      </button>
      {start && <MenuSurface {...props} id={id} trigger={trigger} start={start} close={() => setStart(null)} />}
    </div>
  );
}

/** The same navigation, keyboard handling and positioning at a context-click point. */
export function ContextMenu(props: { x: number; y: number; items: MenuItem[]; onClose: () => void; label?: string; search?: MenuSearch }) {
  return <MenuSurface key={`${props.x}:${props.y}`} {...props} point={props} start="first" close={props.onClose} />;
}

/** Without `onClose` the sheet stays until whatever it shows has finished. `tabs` stay put above what scrolls. */
export function Sheet(props: { title: string; sectionTitle?: string; onClose?: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; tabs?: ReactNode; sidebar?: ReactNode; className?: string }) {
  const t = useT();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A field that puts back what was typed on Escape gets it first.
      if (e.key === "Escape" && !e.isComposing && !(e.target as Element | null)?.closest?.("[data-own-escape]")) {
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
                  <button className="sheet-close" aria-label={t.close} onClick={props.onClose}>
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
                <button className="sheet-close" aria-label={t.close} onClick={props.onClose}>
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
  if (props.onClick) return (
    <button type="button" className="row tappable" onClick={props.onClick}>
      <span className="row-label">
        <span>{props.label}</span>
        {props.hint && <small>{props.hint}</small>}
      </span>
      {props.children && <span className="row-value">{props.children}</span>}
    </button>
  );
  return (
    <div className="row">
      <div className="row-label">
        <span>{props.label}</span>
        {props.hint && <small>{props.hint}</small>}
      </div>
      {props.children && <div className="row-value">{props.children}</div>}
    </div>
  );
}

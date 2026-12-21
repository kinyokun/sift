import { useEffect, useMemo, useRef, useState } from "react";
import { PRESETS, type LookInfo } from "../lib/api";
import { useT } from "../lib/i18n";
import { SEARCH_GROUPS_AT, addGroup, addPresets, collectionLooks, collectionName, importLooks, inCollection, lookName, metaOf, patchLooks, removeGroup, removeLooks, renameGroup, type Collection } from "../lib/looks";
import { useStore, type LookSort } from "../lib/store";
import { Icon } from "../ui/Icon";
import { Menu, Sheet, tipProps, type MenuItem } from "../ui/controls";

const SMART: Collection[] = ["all", "starred", "recent"];
const KINDS: Collection[] = ["np3", "lut"];
const SOURCES: Collection[] = ["preset", "photo", "file"];
const SORTS: LookSort[] = ["name", "added", "used", "kind"];

/** A group's name being typed: a new one (for the looks in \`assign\`, if any) or another name for \`from\`. */
type Naming = { text: string; from?: string; assign?: string[] };

/** The look library: collections and groups on the left, the looks of the one chosen on the right, with
 * stars, pins, notes and groups, one look at a time or several at once. */
export function LooksSheet(props: { onClose: () => void }) {
  const t = useT();
  const library = useStore((s) => s.library);
  const meta = useStore((s) => s.settings.lookMeta);
  const groups = useStore((s) => s.settings.lookGroups);
  const sort = useStore((s) => s.settings.lookSort);
  const mobile = useStore((s) => !!s.info?.mobile);
  const [at, setAt] = useState<Collection>("all");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [confirming, setConfirming] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);

  // A group taken away, or renamed, is no longer where the sheet stands.
  const here: Collection = at.startsWith("group:") && !groups.includes(at.slice(6)) ? "all" : at;
  const count = (c: Collection) => library.filter((l) => inCollection(l, metaOf(meta, l.id), c, groups)).length;
  const q = query.trim().toLocaleLowerCase();
  const shown = useMemo(
    () =>
      collectionLooks(library, meta, here, groups, sort, t).filter(
        (l) => !q || lookName(l, t).toLocaleLowerCase().includes(q) || (metaOf(meta, l.id).note ?? "").toLocaleLowerCase().includes(q),
      ),
    [library, meta, here, groups, sort, t, q],
  );
  const chosen = [...picked].filter((id) => library.some((l) => l.id === id));
  useEffect(() => setConfirming(false), [picked]);
  useEffect(() => {
    if (naming) nameField.current?.focus();
  }, [!!naming]);

  const go = (c: Collection) => {
    setAt(c);
    setPicked(new Set());
  };
  const toggle = (id: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const finishNaming = () => {
    if (!naming) return;
    if (naming.from) {
      if (renameGroup(naming.from, naming.text) && here === `group:${naming.from}`) setAt(`group:${naming.text.trim()}`);
    } else {
      const group = addGroup(naming.text);
      if (group && naming.assign?.length) patchLooks(naming.assign, (m) => ({ ...m, group }));
      if (group && !naming.assign) setAt(`group:${group}`);
    }
    setNaming(null);
  };
  const groupMenu = (ids: string[]) => {
    const current = metaOf(meta, ids[0]).group;
    const shared = ids.every((id) => metaOf(meta, id).group === current);
    const move = (group?: string) => patchLooks(ids, (m) => ({ ...m, group }));
    const create = (text = ""): MenuItem => ({
      label: t.lookNewGroup, icon: "plus", onSelect: () => setNaming({ text: text.slice(0, 40), assign: ids }),
    });
    const rows = groups.map((g) => ({ label: g, icon: "folder", checked: shared && current === g, onSelect: () => move(g) }));
    const items: MenuItem[] = [
      create(),
      { label: t.lookNoGroup, checked: shared && !current, onSelect: () => move() },
      ...(rows.length ? ["divider" as const, ...rows] : []),
    ];
    const search = groups.length < SEARCH_GROUPS_AT ? undefined : {
      placeholder: t.findLookGroup,
      find: (query: string): MenuItem[] => {
        const q = query.trim().toLocaleLowerCase();
        const matches = rows.filter((row) => row.label.toLocaleLowerCase().includes(q));
        return matches.length ? matches : [{ label: t.menuGroups.empty, disabled: true, onSelect: () => {} }, create(query.trim())];
      },
    };
    return { items, search };
  };
  const presetItems: MenuItem[] = [
    ...PRESETS.map((key) => {
      const have = library.some((l) => l.preset === key);
      return { label: t.presetNames[key], checked: have, disabled: have, onSelect: () => void addPresets([key]) };
    }),
    "divider",
    { label: t.presetsAll, icon: "plus", disabled: PRESETS.every((key) => library.some((l) => l.preset === key)), onSelect: () => void addPresets([...PRESETS]) },
  ];
  const addItems: MenuItem[] = [
    { label: t.lookImport, icon: "plus", onSelect: importLooks },
    { label: t.presetsAdd, icon: "camera", items: presetItems },
    ...(mobile ? [{ label: t.lookNewGroup, icon: "folder", onSelect: () => setNaming({ text: "" }) }] : []),
  ];
  const sortItems: MenuItem[] = SORTS.map((s) => ({ label: t.lookSorts[s], checked: sort === s, onSelect: () => useStore.getState().setSettings({ lookSort: s }) }));

  const navItem = (c: Collection, icon: string) => {
    const n = count(c);
    return (
      <button key={c} className={`settings-nav-item looks-nav-item ${here === c ? "on" : ""}`} aria-pressed={here === c} onClick={() => go(c)}>
        <Icon name={icon} size={14} />
        <span className="looks-nav-name">{collectionName(c, t)}</span>
        <span className="looks-nav-count">{n}</span>
      </button>
    );
  };
  const nameInput = naming && (
    <input
      ref={nameField}
      className="looks-group-field"
      value={naming.text}
      placeholder={t.lookGroupName}
      aria-label={t.lookGroupName}
      maxLength={40}
      spellCheck={false}
      data-own-escape=""
      onChange={(e) => setNaming({ ...naming, text: e.target.value })}
      onBlur={finishNaming}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setNaming(null);
        }
      }}
    />
  );
  const sources = SOURCES.filter((c) => count(c) > 0);
  const kinds = KINDS.filter((c) => count(c) > 0);
  const sidebar = (
    <nav className="looks-nav" aria-label={t.lookLibrary}>
      {SMART.map((c) => navItem(c, c === "starred" ? "star" : c === "recent" ? "undo" : "look"))}
      {kinds.length > 1 && (
        <>
          <h5>{t.lookByKind}</h5>
          {kinds.map((c) => navItem(c, "sliders"))}
        </>
      )}
      {sources.length > 1 && (
        <>
          <h5>{t.lookBySource}</h5>
          {sources.map((c) => navItem(c, c === "preset" ? "camera" : c === "photo" ? "photo" : "folder"))}
        </>
      )}
      <h5>
        {t.lookGroups}
        <button className="looks-nav-add" aria-label={t.lookNewGroup} {...tipProps(t.lookNewGroup)} onClick={() => setNaming({ text: "" })}>
          <Icon name="plus" size={13} />
        </button>
      </h5>
      {groups.map((g) => (naming?.from === g ? <div key={g}>{nameInput}</div> : navItem(`group:${g}`, "folder")))}
      {naming && !naming.from && nameInput}
      {groups.length > 0 && navItem("ungrouped", "look")}
      {!groups.length && !naming && <p className="looks-nav-hint">{t.lookGroupsHint}</p>}
    </nav>
  );
  const tabs = mobile ? (
    <div className="chips looks-chips">
      {[...SMART, ...(kinds.length > 1 ? kinds : []), ...(sources.length > 1 ? sources : []), ...groups.map((g) => `group:${g}` as Collection), ...(groups.length ? ["ungrouped" as const] : [])].map((c) => (
        <button key={c} className={here === c ? "on" : ""} onClick={() => go(c)}>
          {collectionName(c, t)}
        </button>
      ))}
    </div>
  ) : undefined;

  const row = (l: LookInfo) => {
    const m = metaOf(meta, l.id);
    const on = picked.has(l.id);
    return (
      <div key={l.id} className={`look-row ${on ? "picked" : ""}`}>
        <button className={`look-pick ${on ? "on" : ""}`} role="checkbox" aria-checked={on} aria-label={lookName(l, t)} onClick={() => toggle(l.id)}>
          {on && <Icon name="check" size={12} />}
        </button>
        <button
          className={`look-toggle star ${m.starred ? "on" : ""}`}
          aria-pressed={!!m.starred}
          aria-label={m.starred ? t.lookUnstar : t.lookStar}
          {...tipProps(m.starred ? t.lookUnstar : t.lookStarHint)}
          onClick={() => patchLooks([l.id], (x) => ({ ...x, starred: !x.starred }))}
        >
          <Icon name="star" size={15} fill={!!m.starred} />
        </button>
        <div className="look-row-main" onDoubleClick={() => setNote({ id: l.id, text: m.note ?? "" })}>
          <span className="look-row-name">{lookName(l, t)}</span>
          {note?.id === l.id ? (
            <input
              className="look-row-note-field"
              autoFocus
              value={note.text}
              placeholder={t.lookNote}
              aria-label={t.lookNote}
              maxLength={200}
              data-own-escape=""
              onChange={(e) => setNote({ id: l.id, text: e.target.value })}
              onBlur={() => {
                patchLooks([l.id], (x) => ({ ...x, note: note.text.trim() || undefined }));
                setNote(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setNote(null);
                }
              }}
            />
          ) : (
            <button className={`look-row-note ${m.note ? "" : "blank"}`} onClick={() => setNote({ id: l.id, text: m.note ?? "" })}>
              {m.note || t.lookAddNote}
            </button>
          )}
        </div>
        {m.group && groups.includes(m.group) && !here.startsWith("group:") && <span className="look-group-chip">{m.group}</span>}
        <button
          className={`look-toggle pin ${m.pinned ? "on" : ""}`}
          aria-pressed={!!m.pinned}
          aria-label={m.pinned ? t.lookUnpin : t.lookPin}
          {...tipProps(m.pinned ? t.lookUnpin : t.lookPinHint)}
          onClick={() => patchLooks([l.id], (x) => ({ ...x, pinned: !x.pinned }))}
        >
          <Icon name="pin" size={14} />
        </button>
        <Menu label={t.lookMoveTo} {...groupMenu([l.id])} button={<Icon name="folder" size={15} />} className="look-row-menu" />
        <button className="look-toggle remove" aria-label={t.remove} {...tipProps(t.remove)} onClick={() => void removeLooks([l.id])}>
          <Icon name="trash" size={14} />
        </button>
      </div>
    );
  };

  const allShown = shown.length > 0 && shown.every((l) => picked.has(l.id));
  const starAll = chosen.some((id) => !metaOf(meta, id).starred);
  const pinAll = chosen.some((id) => !metaOf(meta, id).pinned);
  return (
    <Sheet title={t.lookLibrary} sectionTitle={collectionName(here, t)} onClose={props.onClose} sidebar={mobile ? undefined : sidebar} tabs={tabs} className="looks-sheet">
      <div className="looks-toolbar">
        <label className="looks-search">
          <Icon name="search" size={13} />
          <input value={query} placeholder={t.filterLooks} aria-label={t.filterLooks} spellCheck={false}
            data-own-escape={query ? "" : undefined}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || e.nativeEvent.isComposing || !query) return;
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
            }}
          />
        </label>
        <Menu label={t.lookSortBy} items={sortItems} button={<Icon name="sort" />} />
        <Menu label={t.lookAdd} items={addItems} button={<Icon name="plus" />} />
        {here.startsWith("group:") && (
          <Menu
            label={t.lookGroupActions}
            items={[
              { label: t.lookRenameGroup, icon: "rename", onSelect: () => setNaming({ text: here.slice(6), from: here.slice(6) }) },
              { label: t.lookRemoveGroup, icon: "trash", danger: true, onSelect: () => removeGroup(here.slice(6)) },
            ]}
            button={<Icon name="more" />}
          />
        )}
      </div>
      {mobile && naming && <div className="looks-mobile-name">{nameInput}</div>}
      {shown.length > 0 && (
        <div className={`looks-batch ${chosen.length ? "on" : ""}`}>
          <button className={`look-pick ${allShown ? "on" : ""}`} role="checkbox" aria-checked={allShown} aria-label={t.selectAll} {...tipProps(t.selectAll)} onClick={() => setPicked(allShown ? new Set() : new Set(shown.map((l) => l.id)))}>
            {allShown && <Icon name="check" size={12} />}
          </button>
          {chosen.length ? (
            <>
              <span className="looks-batch-count">{t.lookPicked(chosen.length)}</span>
              <button className="button" onClick={() => patchLooks(chosen, (m) => ({ ...m, starred: starAll }))}>
                <Icon name="star" size={13} fill={starAll} />
                {starAll ? t.lookStar : t.lookUnstar}
              </button>
              <button className="button" onClick={() => patchLooks(chosen, (m) => ({ ...m, pinned: pinAll }))}>
                <Icon name="pin" size={13} />
                {pinAll ? t.lookPin : t.lookUnpin}
              </button>
              <Menu label={t.lookMoveTo} {...groupMenu(chosen)} button={<><Icon name="folder" size={14} /><span>{t.lookMoveTo}</span></>} className="wide" />
              <span className="spacer" />
              <button className={`button ${confirming ? "primary danger" : ""}`} onClick={() => (confirming ? (void removeLooks(chosen), setPicked(new Set())) : setConfirming(true))}>
                <Icon name="trash" size={13} />
                {confirming ? t.lookRemoveConfirm(chosen.length) : t.remove}
              </button>
            </>
          ) : (
            <span className="looks-batch-count dim">{t.lookCount(shown.length)}</span>
          )}
        </div>
      )}
      <div className="looks-list">
        {shown.map(row)}
        {!library.length && (
          <div className="looks-empty">
            <p>{t.lookEmpty}</p>
            <div className="looks-empty-actions">
              <button className="button" onClick={importLooks}>
                {t.lookImport}
              </button>
              <button className="button" onClick={() => void addPresets([...PRESETS])}>
                {t.presetsAll}
              </button>
            </div>
          </div>
        )}
        {library.length > 0 && !shown.length && <p className="note center">{q ? t.noMatchingLooks : t.lookCollectionEmpty}</p>}
      </div>
    </Sheet>
  );
}

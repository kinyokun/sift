import { useEffect, useRef, useState, type ReactNode } from "react";
import { imageUrl, isHeifPath, type Item, type Meta, type Tag } from "../lib/api";
import { useT } from "../lib/i18n";
import { tiltOf } from "../lib/level";
import { flagOf, turnOf, useStore } from "../lib/store";
import { IconButton, Stars, tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";
import { Histogram } from "./Histogram";
import { TagDot } from "./Tags";

export function formatShutter(s: number): string {
  return s >= 1 ? `${Number(s.toFixed(1))}s` : `1/${Math.round(1 / s)}s`;
}

export function exposureLine(meta: Meta): string {
  const x = meta.exif;
  return [
    x.focal ? `${Math.round(x.focal)}mm` : "",
    x.aperture ? `f/${Number(x.aperture.toFixed(1))}` : "",
    x.shutter ? formatShutter(x.shutter) : "",
    x.iso ? `ISO ${x.iso}` : "",
    x.bias ? `${x.bias > 0 ? "+" : ""}${Number(x.bias.toFixed(1))} EV` : "",
  ]
    .filter(Boolean)
    .join("  ");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1048576) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}

type InfoRow = {
  id: string;
  label: string;
  value: ReactNode;
  copy: string;
  action?: ReactNode;
};

export type PhotoInspectorProps = {
  item: Item;
  meta: Meta | null;
  /** "viewer-docked" | "viewer-floating" | "library" */
  variant: "viewer-docked" | "viewer-floating" | "library";
  /** The confirmed crop, as a rectangle of the upright photo. */
  crop: [number, number, number, number] | null;
  tags: Tag[];
  /** What the histogram is taken from; `null` while a look is still rendering. */
  histogram: { path: string; look: string | null; edge: number } | null;
  /** Keeps the in-camera recipe as a look of its own; absent when the photo has none to keep. */
  onSaveLook?: () => void;
  /** Shows the file in Finder or Explorer; absent where there is none. */
  onReveal?: () => void;
  /** Opens the Tag popover menu when clicking "+" next to tags. */
  onOpenTags?: () => void;
  /** Interactive clipping warning toggle on Histogram. */
  clippingOn?: boolean;
  onToggleClipping?: () => void;
  /** Library quick-cull interactions (preview thumbnail, stars, flags, open in viewer). */
  onOpenViewer?: () => void;
  onRate?: (stars: number) => void;
  onFlag?: (value: number) => void;
  rating?: number;
  flag?: number;
};

/** Unified Apple-native Photo Inspector for both Viewer and Library quick inspection. */
export function PhotoInspector(props: PhotoInspectorProps) {
  const { item, meta, variant, crop, tags, histogram, onSaveLook, onReveal, onOpenTags, clippingOn, onToggleClipping, onOpenViewer, onRate, onFlag } = props;
  const t = useT();
  const platform = useStore((s) => s.info?.platform);
  const keys = useStore((s) => s.settings.keys);
  const turns = useStore((s) => s.turns);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const x = meta?.exif;
  const camera = x ? [x.make?.split(" ")[0], x.model].filter((v, i, a) => v && !(i === 0 && (a[1]?.toUpperCase().includes(v.toUpperCase()) || a[1]?.startsWith("PENTAX ")))).join(" ") : "";
  const look = meta?.look;
  const tilt = tiltOf(meta);
  const equivalent = x?.focal35 && x.focal && Math.abs(x.focal35 - x.focal) > 1 ? t.equiv(x.focal35) : "";
  const shooting = [t.programs[x?.program ?? 0], t.meterings[x?.metering ?? 0], x?.flash ? t.flashFired : ""].filter(Boolean).join("  ·  ");

  const copyText = (id: string, text: string) => {
    if (!text) return;
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedId(id);
        window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1200);
        useStore.getState().notify("copiedValue");
      })
      .catch(() => {});
  };

  const fileLabel = [...item.paths, ...(item.live && !item.paths.includes(item.live) ? [item.live] : [])].map((p) => p.split(/[\\/]/).pop()).join("  +  ");
  const exposureText = meta ? [exposureLine(meta), equivalent].filter(Boolean).join("  ·  ") : "";
  const hasExposureGrid = !!(x?.focal || x?.aperture || x?.shutter || x?.iso);
  const biasText = x?.bias ? `${x.bias > 0 ? "+" : ""}${Number(x.bias.toFixed(1))} EV` : "";
  const pxW = x?.width || (meta && !meta.raw ? meta.preview_width : 0) || 0;
  const pxH = x?.height || (meta && !meta.raw ? meta.preview_height : 0) || 0;
  const mp = pxW && pxH ? (pxW * pxH) / 1_000_000 : 0;
  const dimText = pxW && pxH ? `${pxW} × ${pxH}${mp >= 1 ? ` · ${mp.toFixed(1)} MP` : ""}` : "";
  const sizeText = formatBytes(item.size);
  const formatBadge = item.raw ? (!item.paired ? "RAW" : item.paths.some(isHeifPath) ? "RAW+HEIF" : "RAW+JPG") : "";
  const folderPath = item.id.replace(/[\\/][^\\/]*$/, "");
  const wbText = x?.manual_wb == null ? "" : x.manual_wb ? t.wbManual : t.wbAuto;
  const hdrText = meta?.hdr ? t.hdrKinds[meta.hdr] : "";
  const levelText = tilt !== null ? t.levelLine(tilt, meta?.level?.pitch ?? null) : "";

  const focalValue = x?.focal ? `${Math.round(x.focal)}mm` : "";
  const apertureValue = x?.aperture ? `f/${Number(x.aperture.toFixed(1))}` : "";
  const shutterValue = x?.shutter ? formatShutter(x.shutter) : "";
  const isoValue = x?.iso ? `ISO ${x.iso}` : "";
  const turn = turnOf(turns, item);

  const cameraRows: InfoRow[] = [
    camera && { id: "camera", label: t.camera, value: camera, copy: camera },
    x?.lens && { id: "lens", label: t.lens, value: x.lens, copy: x.lens },
    shooting && { id: "shooting", label: t.shooting, value: shooting, copy: shooting },
    wbText && { id: "wb", label: t.whiteBalance, value: wbText, copy: wbText },
    hdrText && { id: "hdr", label: t.hdr, value: hdrText, copy: hdrText },
    look && {
      id: "look",
      label: t.look,
      value: (
        <>
          {look.name}
          <em className={look.custom ? "recipe" : ""}>{look.custom ? t.lookRecipe : t.lookBuiltIn}</em>
        </>
      ),
      copy: look.name,
      action: onSaveLook && (
        <button
          className="link save-look"
          onClick={(e) => {
            e.stopPropagation();
            onSaveLook();
          }}
        >
          {t.lookSave}
        </button>
      ),
    },
    meta?.af?.mode && { id: "af", label: t.afMode, value: meta.af.mode, copy: meta.af.mode },
    levelText && {
      id: "level",
      label: t.level,
      value: (
        <span className="info-level-val">
          <span>{levelText}</span>
          {tilt !== null && (
            <span className={`mini-level ${Math.abs(tilt) < 0.25 ? "flat" : ""}`} aria-hidden="true">
              <i style={{ transform: `rotate(${Math.max(-25, Math.min(25, -tilt))}deg)` }} />
            </span>
          )}
        </span>
      ),
      copy: levelText,
    },
  ].filter(Boolean) as InfoRow[];

  const fileRows: InfoRow[] = [
    x?.datetime && { id: "taken", label: t.taken, value: x.datetime, copy: x.datetime },
    dimText && { id: "dim", label: t.dimensions, value: dimText, copy: dimText },
    sizeText && { id: "size", label: t.fileSize, value: sizeText, copy: sizeText },
    x?.artist && { id: "artist", label: t.artist, value: x.artist, copy: x.artist },
    x?.copyright && { id: "copyright", label: t.copyright, value: x.copyright, copy: x.copyright },
    folderPath && {
      id: "location",
      label: t.location,
      value: <span className="info-path">{folderPath}</span>,
      copy: folderPath,
      action: onReveal && (
        <button
          className="info-row-action"
          aria-label={t.revealIn(platform)}
          {...tipProps(t.revealIn(platform), [keys.reveal])}
          onClick={(e) => {
            e.stopPropagation();
            onReveal();
          }}
        >
          <Icon name="folder" size={14} />
        </button>
      ),
    },
  ].filter(Boolean) as InfoRow[];

  const renderRow = (row: InfoRow) => {
    const copied = copiedId === row.id;
    return (
      <div className={`info-row-wrap ${copied ? "copied" : ""}`} key={row.id}>
        <button className="info-row" {...tipProps(copied ? t.valueCopied : t.copyValue)} onClick={() => copyText(row.id, row.copy)}>
          <small>{row.label}</small>
          <span className="info-row-val">{row.value}</span>
          <span className="info-copy-mark" aria-hidden="true">
            <Icon name={copied ? "check" : "copy"} size={12} />
          </span>
        </button>
        {row.action}
      </div>
    );
  };

  const cls = variant === "viewer-docked" ? "info-side" : variant === "viewer-floating" ? "info-panel solid" : "lib-inspector-inner";

  return (
    <aside className={cls}>
      {variant === "library" && (
        <div className="lib-insp-hero">
          <button
            className={`lib-insp-thumb ${turn ? `turned ${turn % 2 ? "quarter" : ""}` : ""}`}
            style={turn ? ({ "--turn": `${turn * 90}deg` } as React.CSSProperties) : undefined}
            {...tipProps(t.openInViewer, ["Enter"])}
            onClick={onOpenViewer}
          >
            <img src={imageUrl("thumb", item.id, item.mtime, 512)} alt="" draggable={false} />
            <span className="lib-insp-open-badge">
              <Icon name="photo" size={12} />
              {t.openInViewer}
            </span>
          </button>
          {(onRate || onFlag) && (
            <div className="lib-insp-cull">
              {onRate && <Stars value={props.rating ?? 0} size={17} onChange={onRate} />}
              {onFlag && (
                <div className="lib-insp-flags">
                  <button
                    className={`flag-button ${props.flag === 1 ? "pick" : ""}`}
                    aria-label={t.pick}
                    aria-pressed={props.flag === 1}
                    {...tipProps(t.pick, [keys.pick])}
                    onClick={() => onFlag(props.flag === 1 ? 0 : 1)}
                  >
                    <Icon name="check" size={14} />
                  </button>
                  <button
                    className={`flag-button ${props.flag === -1 ? "reject" : ""}`}
                    aria-label={t.reject}
                    aria-pressed={props.flag === -1}
                    {...tipProps(t.reject, [keys.reject])}
                    onClick={() => onFlag(props.flag === -1 ? 0 : -1)}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="info-head">
        <div className="info-head-main">
          <button
            className={`copyable info-filename ${copiedId === "filename" ? "copied" : ""}`}
            {...tipProps(copiedId === "filename" ? t.valueCopied : t.copyValue)}
            onClick={() => copyText("filename", fileLabel)}
          >
            <span>{fileLabel}</span>
            <Icon name={copiedId === "filename" ? "check" : "copy"} size={12} className="info-inline-copy" />
          </button>
          {(formatBadge || meta?.hdr || item.live || biasText) && (
            <div className="info-badges">
              {formatBadge && (
                <button className={`info-badge-btn ${copiedId === "badge-fmt" ? "copied" : ""}`} {...tipProps(t.copyValue)} onClick={() => copyText("badge-fmt", formatBadge)}>
                  {formatBadge}
                </button>
              )}
              {meta?.hdr && (
                <button className={`info-badge-btn hdr ${copiedId === "badge-hdr" ? "copied" : ""}`} {...tipProps(t.copyValue)} onClick={() => copyText("badge-hdr", hdrText || "HDR")}>
                  HDR
                </button>
              )}
              {item.live && (
                <button className={`info-badge-btn live ${copiedId === "badge-live" ? "copied" : ""}`} {...tipProps(t.copyValue)} onClick={() => copyText("badge-live", "LIVE")}>
                  LIVE
                </button>
              )}
              {biasText && (
                <button className={`info-badge-btn ev ${copiedId === "badge-ev" ? "copied" : ""}`} {...tipProps(t.copyValue)} onClick={() => copyText("badge-ev", biasText)}>
                  {biasText}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="info-hist-card">
        <Histogram request={histogram} crop={crop} clippingOn={clippingOn} onToggleClipping={onToggleClipping} />
      </div>

      {hasExposureGrid && (
        <section className="info-section">
          <div className="info-section-head">
            <header>{t.exposure}</header>
            {exposureText && (
              <button className={`info-copy-all ${copiedId === "exposure-all" ? "copied" : ""}`} onClick={() => copyText("exposure-all", exposureText)}>
                <Icon name={copiedId === "exposure-all" ? "check" : "copy"} size={11} />
                <span>{copiedId === "exposure-all" ? t.valueCopied : t.copyExposure}</span>
              </button>
            )}
          </div>
          <div className="exif-grid">
            <button
              className={`exif-tile ${copiedId === "focal" ? "copied" : ""}`}
              disabled={!focalValue}
              {...tipProps(focalValue ? (copiedId === "focal" ? t.valueCopied : t.copyValue) : "")}
              onClick={() => copyText("focal", [focalValue, equivalent].filter(Boolean).join(" "))}
            >
              <small>{t.focalLabel}</small>
              <strong>{focalValue || "—"}</strong>
              {equivalent && <em>{equivalent}</em>}
            </button>
            <button
              className={`exif-tile ${copiedId === "aperture" ? "copied" : ""}`}
              disabled={!apertureValue}
              {...tipProps(apertureValue ? (copiedId === "aperture" ? t.valueCopied : t.copyValue) : "")}
              onClick={() => copyText("aperture", apertureValue)}
            >
              <small>{t.apertureLabel}</small>
              <strong>{apertureValue || "—"}</strong>
            </button>
            <button
              className={`exif-tile ${copiedId === "shutter" ? "copied" : ""}`}
              disabled={!shutterValue}
              {...tipProps(shutterValue ? (copiedId === "shutter" ? t.valueCopied : t.copyValue) : "")}
              onClick={() => copyText("shutter", shutterValue)}
            >
              <small>{t.shutterLabel}</small>
              <strong>{shutterValue || "—"}</strong>
            </button>
            <button
              className={`exif-tile ${copiedId === "iso" ? "copied" : ""}`}
              disabled={!isoValue}
              {...tipProps(isoValue ? (copiedId === "iso" ? t.valueCopied : t.copyValue) : "")}
              onClick={() => copyText("iso", isoValue)}
            >
              <small>{t.isoLabel}</small>
              <strong>{x?.iso ? `${x.iso}` : "—"}</strong>
            </button>
          </div>
        </section>
      )}

      {(tags.length > 0 || onOpenTags) && (
        <section className="info-section">
          <div className="info-section-head">
            <header>{t.tags}</header>
            {onOpenTags && (
              <button className="info-copy-all" onClick={onOpenTags} {...tipProps(t.addTag, [keys.tags])}>
                <Icon name="plus" size={11} />
                <span>{t.addTag}</span>
              </button>
            )}
          </div>
          {tags.length > 0 && (
            <div className="info-tags">
              {tags.map((tag) => (
                <button
                  key={tag.id}
                  className={copiedId === `tag-${tag.id}` ? "copied" : ""}
                  {...tipProps(copiedId === `tag-${tag.id}` ? t.valueCopied : t.copyValue)}
                  onClick={() => copyText(`tag-${tag.id}`, tag.name)}
                >
                  <TagDot color={tag.color} />
                  {tag.name}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {cameraRows.length > 0 && (
        <section className="info-section">
          <header>{t.inspectorCamera}</header>
          <div className="info-rows">{cameraRows.map(renderRow)}</div>
        </section>
      )}

      {fileRows.length > 0 && (
        <section className="info-section">
          <header>{t.inspectorFile}</header>
          <div className="info-rows">{fileRows.map(renderRow)}</div>
        </section>
      )}

      {crop && (
        <section className="info-section">
          <header>{t.cropBefore}</header>
          <div className="before-crop">
            <img src={imageUrl("thumb", item.id, item.mtime, 512)} alt="" draggable={false} />
            <i style={{ left: `${crop[0] * 100}%`, top: `${crop[1] * 100}%`, width: `${crop[2] * 100}%`, height: `${crop[3] * 100}%` }} />
          </div>
        </section>
      )}
    </aside>
  );
}

/** Multi-selection summary card shown in the Library Quick Inspector when 2+ photos are selected. */
export function BatchInspector(props: {
  items: Item[];
  onRate: (n: number) => void;
  onFlag: (v: number) => void;
  onCompare?: () => void;
  onExport: () => void;
  onRotate: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  const flags = useStore((s) => s.flags);
  const ratings = useStore((s) => s.ratings);
  const { items } = props;
  const totalBytes = items.reduce((sum, it) => sum + it.size, 0);
  const pickedCount = items.filter((it) => flagOf(flags, it) === 1).length;
  const rejectedCount = items.filter((it) => flagOf(flags, it) === -1).length;
  const rawCount = items.filter((it) => it.raw).length;
  const commonRating = items.length && items.every((it) => (ratings[it.id] || 0) === (ratings[items[0].id] || 0)) ? ratings[items[0].id] || 0 : 0;

  return (
    <aside className="lib-inspector-inner batch-inspector">
      <div className="batch-stack-preview" aria-hidden="true">
        {items.slice(0, 4).map((it, idx) => (
          <img
            key={it.id}
            src={imageUrl("thumb", it.id, it.mtime, 256)}
            alt=""
            draggable={false}
            style={{ zIndex: 4 - idx, transform: `translate(${(idx - 1.5) * 14}px, ${idx * 2}px) rotate(${(idx - 1.5) * 4}deg)` }}
          />
        ))}
      </div>

      <div className="batch-title">
        <strong>{t.multiSelectionTitle(items.length)}</strong>
        <span>{formatBytes(totalBytes)}</span>
      </div>

      <div className="lib-insp-cull">
        <Stars value={commonRating} size={18} onChange={props.onRate} />
        <div className="lib-insp-flags">
          <button className="flag-button pick" aria-label={t.pick} {...tipProps(t.pick)} onClick={() => props.onFlag(1)}>
            <Icon name="check" size={14} />
          </button>
          <button className="flag-button reject" aria-label={t.reject} {...tipProps(t.reject)} onClick={() => props.onFlag(-1)}>
            <Icon name="x" size={14} />
          </button>
          <button className="flag-button" aria-label={t.actions.unflag} {...tipProps(t.actions.unflag)} onClick={() => props.onFlag(0)}>
            <Icon name="flagOff" size={14} />
          </button>
        </div>
      </div>

      <section className="info-section">
        <header>{t.inspectorFile}</header>
        <div className="info-rows">
          <div className="info-row-wrap">
            <div className="info-row">
              <small>{t.filterPicked}</small>
              <span className="info-row-val tabular">{pickedCount}</span>
            </div>
          </div>
          <div className="info-row-wrap">
            <div className="info-row">
              <small>{t.filterRejected}</small>
              <span className="info-row-val tabular">{rejectedCount}</span>
            </div>
          </div>
          {rawCount > 0 && (
            <div className="info-row-wrap">
              <div className="info-row">
                <small>RAW</small>
                <span className="info-row-val tabular">{rawCount}</span>
              </div>
            </div>
          )}
          <div className="info-row-wrap">
            <div className="info-row">
              <small>{t.totalSize}</small>
              <span className="info-row-val tabular">{formatBytes(totalBytes)}</span>
            </div>
          </div>
        </div>
      </section>

      <section className="info-section">
        <header>{t.quickActions}</header>
        <div className="batch-actions">
          {props.onCompare && (
            <button className="button" onClick={props.onCompare}>
              <Icon name="compare" size={15} />
              {t.compareSelected}
            </button>
          )}
          <button className="button" onClick={props.onRotate}>
            <Icon name="rotate" size={15} />
            {t.actions.rotateRight}
          </button>
          <button className="button primary" onClick={props.onExport}>
            <Icon name="export" size={15} />
            {t.exportSelected}
          </button>
          <IconButton icon="trash" label={t.delete} className="danger batch-del" onClick={props.onDelete} />
        </div>
      </section>
    </aside>
  );
}

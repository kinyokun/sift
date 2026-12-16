import { openUrl } from "@tauri-apps/plugin-opener";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { imageUrl, isHeifPath, type CameraCrop, type GpsInfo, type Item, type Meta, type Tag } from "../lib/api";
import { copyText as writeText } from "../lib/clipboard";
import { useT } from "../lib/i18n";
import { tiltOf } from "../lib/level";
import { flagOf, turnOf, useStore, type InspectorCardId, type InspectorFieldId } from "../lib/store";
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

function formatDistance(m: number): string {
  if (m < 10) return `${Number(m.toFixed(2))} m`;
  if (m < 100) return `${Number(m.toFixed(1))} m`;
  return `${Math.round(m)} m`;
}

function compassLabel(deg: number): string {
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return `${Math.round(deg)}° ${dirs[idx]}`;
}

function formatGps(gps: GpsInfo): string {
  const ns = gps.lat >= 0 ? "N" : "S";
  const ew = gps.lon >= 0 ? "E" : "W";
  return `${Math.abs(gps.lat).toFixed(4)}° ${ns}, ${Math.abs(gps.lon).toFixed(4)}° ${ew}`;
}

function formatPct(v: number): string {
  return v < 0.1 && v > 0 ? `${v.toFixed(2)}%` : `${v.toFixed(1)}%`;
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
  /** What the histogram is taken from; `null` while a look or RAW EV is still rendering. */
  histogram: { path: string; look: string | null; edge: number; ev?: number; curve?: string | null } | null;
  /** Keeps the in-camera recipe as a look of its own; absent when the photo has none to keep. */
  onSaveLook?: () => void;
  /** Applies the camera's recorded crop region (e.g. DX / 1:1 / APS-C) as a non-destructive crop. */
  onApplyCameraCrop?: (crop: CameraCrop) => void;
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
  const {
    item,
    meta,
    variant,
    crop,
    tags,
    histogram,
    onSaveLook,
    onApplyCameraCrop,
    onReveal,
    onOpenTags,
    clippingOn,
    onToggleClipping,
    onOpenViewer,
    onRate,
    onFlag,
  } = props;
  const t = useT();
  const platform = useStore((s) => s.info?.platform);
  const keys = useStore((s) => s.settings.keys);
  const layout = useStore((s) => s.settings.inspector);
  const turns = useStore((s) => s.turns);
  const rawClip = useStore((s) => s.rawClip[item.id]);
  const checkRawClip = useStore((s) => s.checkRawClip);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const hiddenCards = new Set<InspectorCardId>(layout.hiddenCards);
  const hiddenFields = new Set<InspectorFieldId>(layout.hiddenFields);
  const showField = (id: InspectorFieldId) => !hiddenFields.has(id);

  const x = meta?.exif;
  const d = meta?.details ?? null;
  const camera = x ? [x.make?.split(" ")[0], x.model].filter((v, i, a) => v && !(i === 0 && (a[1]?.toUpperCase().includes(v.toUpperCase()) || a[1]?.startsWith("PENTAX ")))).join(" ") : "";
  const look = meta?.look;
  const tilt = tiltOf(meta);
  const equivalent = x?.focal35 && x.focal && Math.abs(x.focal35 - x.focal) > 1 ? t.equiv(x.focal35) : "";

  const flashLabel = (() => {
    if (!x?.flash) return "";
    const mode = x.flash_raw != null ? (x.flash_raw >> 3) & 3 : 0;
    const redEye = x.flash_raw != null && (x.flash_raw & 0x40) !== 0;
    const base = mode === 1 ? t.flashCompulsory : mode === 3 ? t.flashAutoFired : t.flashFired;
    const extras = [
      redEye ? t.flashRedEye : "",
      d?.flash_bias ? `${d.flash_bias > 0 ? "+" : ""}${Number(d.flash_bias.toFixed(1))} EV` : "",
    ].filter(Boolean);
    return extras.length ? `${base} (${extras.join(", ")})` : base;
  })();

  const shooting = [t.programs[x?.program ?? 0], t.meterings[x?.metering ?? 0], flashLabel].filter(Boolean).join("  ·  ");

  const copyText = async (id: string, text: string) => {
    if (!text) return;
    try {
      await writeText(text);
      setCopiedId(id);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1200);
      useStore.getState().notify("copiedValue");
    } catch {
      useStore.getState().notify("copyTextFailed");
    }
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
  const formatBadge = item.raw ? (!item.paired ? (d?.raw_format || "RAW") : item.paths.some(isHeifPath) ? "RAW+HEIF" : "RAW+JPG") : "";
  const pairedRawFormatBadge = item.raw && item.paired && d?.raw_format ? d.raw_format : "";
  const folderPath = item.id.replace(/[\\/][^\\/]*$/, "");

  const wbText = (() => {
    const mode = d?.wb_mode ? t.localizeCameraValue(d.wb_mode) : x?.manual_wb == null ? "" : x.manual_wb ? t.wbManual : t.wbAuto;
    const parts = [mode, d?.wb_kelvin ? `${d.wb_kelvin}K` : "", d?.wb_shift ?? ""].filter(Boolean);
    return parts.join("  ·  ");
  })();

  const hdrText = meta?.hdr ? t.hdrKinds[meta.hdr] : "";
  const levelText = tilt !== null ? t.levelLine(tilt, meta?.level?.pitch ?? null) : "";

  const shutterDetail = (() => {
    if (!d) return "";
    const kind = d.shutter_type ? (t.shutterTypes[d.shutter_type] ?? d.shutter_type) : "";
    const count = d.shutter_count != null ? t.shutterCountVal(d.shutter_count) : "";
    const mech =
      d.mechanical_shutter_count != null && d.mechanical_shutter_count !== d.shutter_count
        ? `(${t.mechShutterNote(d.mechanical_shutter_count)})`
        : "";
    return [kind, [count, mech].filter(Boolean).join(" ")].filter(Boolean).join("  ·  ");
  })();

  const focusDof = (() => {
    if (!d) return null;
    const dist = d.focus_infinity
      ? t.focusInfinity
      : d.focus_range
        ? `${formatDistance(d.focus_range[0])}–${formatDistance(d.focus_range[1])}`
        : d.focus_distance != null
          ? formatDistance(d.focus_distance)
          : "";
    const dof =
      d.dof_near != null
        ? `${t.dofLabel} ${formatDistance(d.dof_near)}–${d.dof_far != null ? formatDistance(d.dof_far) : "∞"}`
        : "";
    const hyp = d.hyperfocal != null ? t.hyperfocalLabel(formatDistance(d.hyperfocal)) : "";
    if (!dist && !dof && !hyp) return null;
    const primary = [dist, dof].filter(Boolean).join("  ·  ") || hyp;
    const secondary = dist || dof ? hyp : "";
    const copy = [dist, dof, hyp].filter(Boolean).join(" · ");
    return { primary, secondary, copy };
  })();

  const takenDisplay = (() => {
    if (!x?.datetime) return "";
    const sub = x.subsec ? `.${x.subsec.slice(0, 3)}` : "";
    const tz = x.tz_offset ? ` (${x.tz_offset})` : "";
    return `${x.datetime}${sub}${tz}`;
  })();

  const gpsText = (() => {
    if (!x?.gps) return null;
    const coords = formatGps(x.gps);
    const extras = [
      x.gps.altitude != null ? t.gpsAltitude(x.gps.altitude) : "",
      x.gps.direction != null ? compassLabel(x.gps.direction) : "",
    ].filter(Boolean);
    const copy = `${x.gps.lat.toFixed(6)}, ${x.gps.lon.toFixed(6)}`;
    const mapsUrl = `https://maps.apple.com/?ll=${x.gps.lat.toFixed(6)},${x.gps.lon.toFixed(6)}&q=${encodeURIComponent(item.name)}`;
    return { coords, extras: extras.join(" · "), copy, mapsUrl };
  })();

  const recipe = d?.recipe ?? [];
  const recipeCopyText = recipe.length
    ? [look?.name, ...recipe.map((r) => `${t.recipeKeys[r.key] ?? r.key}: ${t.localizeCameraValue(r.value)}`)].filter(Boolean).join("  ·  ")
    : "";
  const cropModeLabel = d?.crop_mode ? t.localizeCameraValue(d.crop_mode) : "";
  const stabLabel = d?.stabilization ? t.localizeCameraValue(d.stabilization) : "";
  const drLabel = d?.dynamic_range && d.dynamic_range !== "Off" ? t.localizeCameraValue(d.dynamic_range) : "";

  const focalValue = x?.focal ? `${Math.round(x.focal)}mm` : "";
  const apertureValue = x?.aperture ? `f/${Number(x.aperture.toFixed(1))}` : "";
  const shutterValue = x?.shutter ? formatShutter(x.shutter) : "";
  const isoValue = x?.iso ? `ISO ${x.iso}` : "";
  const turn = turnOf(turns, item);

  const cameraRows: InfoRow[] = [
    showField("camera") && camera && { id: "camera", label: t.camera, value: camera, copy: camera },
    showField("lens") && x?.lens && { id: "lens", label: t.lens, value: x.lens, copy: x.lens },
    showField("shooting") && shooting && { id: "shooting", label: t.shooting, value: shooting, copy: shooting },
    showField("shutter") && shutterDetail && { id: "shutter-detail", label: t.shutterInfo, value: shutterDetail, copy: shutterDetail },
    showField("focus") && focusDof && {
      id: "focus-dof",
      label: t.focusDistance,
      value: (
        <span className="info-stack-val">
          <span>{focusDof.primary}</span>
          {focusDof.secondary && <span className="info-sub-val">{focusDof.secondary}</span>}
        </span>
      ),
      copy: focusDof.copy,
    },
    showField("cropMode") && cropModeLabel && {
      id: "crop-mode",
      label: t.cropMode,
      value: cropModeLabel,
      copy: cropModeLabel,
      action: d?.camera_crop && onApplyCameraCrop && (
        <button
          className="link save-look"
          onClick={(e) => {
            e.stopPropagation();
            onApplyCameraCrop(d.camera_crop!);
          }}
        >
          {t.applyCameraCrop}
        </button>
      ),
    },
    showField("stab") && stabLabel && { id: "stab", label: t.stabilization, value: stabLabel, copy: stabLabel },
    showField("dr") && drLabel && { id: "dr", label: t.dynamicRange, value: drLabel, copy: drLabel },
    showField("wb") && wbText && { id: "wb", label: t.whiteBalance, value: wbText, copy: wbText },
    showField("hdr") && hdrText && { id: "hdr", label: t.hdr, value: hdrText, copy: hdrText },
    showField("look") && look && {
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
    showField("af") && meta?.af?.mode && { id: "af", label: t.afMode, value: meta.af.mode, copy: meta.af.mode },
    showField("level") && levelText && {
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
    showField("temp") && d?.temperature_c != null && { id: "temp", label: t.temperature, value: `${d.temperature_c} °C`, copy: `${d.temperature_c} °C` },
  ].filter(Boolean) as InfoRow[];

  const fileRows: InfoRow[] = [
    showField("taken") && takenDisplay && { id: "taken", label: t.taken, value: takenDisplay, copy: takenDisplay },
    showField("gps") && gpsText && {
      id: "gps",
      label: t.gpsLocation,
      value: (
        <span className="info-stack-val">
          <span>{gpsText.coords}</span>
          {gpsText.extras && <span className="info-sub-val">{gpsText.extras}</span>}
        </span>
      ),
      copy: gpsText.copy,
      action: (
        <button
          className="info-row-action"
          aria-label={t.openInMaps}
          {...tipProps(t.openInMaps)}
          onClick={(e) => {
            e.stopPropagation();
            openUrl(gpsText.mapsUrl).catch(() => {});
          }}
        >
          <Icon name="mapPin" size={14} />
        </button>
      ),
    },
    showField("dim") && dimText && { id: "dim", label: t.dimensions, value: dimText, copy: dimText },
    showField("size") && sizeText && { id: "size", label: t.fileSize, value: sizeText, copy: sizeText },
    showField("rawFormat") && d?.raw_format && { id: "raw-fmt", label: t.rawFormat, value: d.raw_format, copy: d.raw_format },
    showField("serial") && x?.body_serial && { id: "body-serial", label: t.bodySerial, value: x.body_serial, copy: x.body_serial },
    showField("serial") && x?.lens_serial && { id: "lens-serial", label: t.lensSerial, value: x.lens_serial, copy: x.lens_serial },
    showField("firmware") && d?.firmware && { id: "firmware", label: t.firmware, value: d.firmware, copy: d.firmware },
    showField("author") && x?.artist && { id: "artist", label: t.artist, value: x.artist, copy: x.artist },
    showField("author") && x?.copyright && { id: "copyright", label: t.copyright, value: x.copyright, copy: x.copyright },
    showField("location") && folderPath && {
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

  const cards: Record<InspectorCardId, ReactNode> = {
    histogram: (
      <div className="info-hist-card" data-card="histogram">
        <Histogram request={histogram} crop={crop} clippingOn={clippingOn} onToggleClipping={onToggleClipping} />
        {item.raw && meta?.raw_clip_supported && showField("rawClip") && (
          <div className="raw-clip-slot">
            {!rawClip && (
              <button className="raw-clip-trigger" {...tipProps(t.rawCheckHint)} onClick={() => void checkRawClip(item.id)}>
                <Icon name="activity" size={12} />
                <span>{t.rawCheck}</span>
              </button>
            )}
            {rawClip === "loading" && (
              <div className="raw-clip-bar loading">
                <i className="raw-clip-dot" />
                <span>{t.rawChecking}</span>
              </div>
            )}
            {rawClip === "error" && (
              <div className="raw-clip-bar muted">
                <span>{t.rawUnsupported}</span>
              </div>
            )}
            {rawClip && typeof rawClip === "object" && (
              <div className={`raw-clip-bar ${rawClip.hard_clipped ? "clipped" : "safe"}`}>
                <div className="raw-clip-main">
                  <i className="raw-clip-dot" />
                  <strong>
                    {rawClip.hard_clipped
                      ? t.rawClipped(rawClip.clipped_pct)
                      : rawClip.headroom_ev >= 0.15
                        ? t.rawHeadroom(rawClip.headroom_ev)
                        : t.rawSafe}
                  </strong>
                  <span className="raw-clip-bits">{rawClip.bit_depth}-bit</span>
                </div>
                {(rawClip.hard_clipped || rawClip.crushed_pct >= 0.5) && (
                  <div className="raw-clip-sub tabular">
                    {rawClip.hard_clipped && (
                      <span className="raw-clip-ch">
                        <span className="ch-r">R {formatPct(rawClip.channel_clipped_pct[0])}</span>
                        <span className="ch-g">G {formatPct(rawClip.channel_clipped_pct[1])}</span>
                        <span className="ch-b">B {formatPct(rawClip.channel_clipped_pct[2])}</span>
                      </span>
                    )}
                    {rawClip.crushed_pct >= 0.5 && <span>{t.rawCrushed(rawClip.crushed_pct)}</span>}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    ),
    exposure: hasExposureGrid ? (
      <section className="info-section" data-card="exposure">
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
    ) : null,
    tags:
      tags.length > 0 || onOpenTags ? (
        <section className="info-section" data-card="tags">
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
      ) : null,
    camera:
      cameraRows.length > 0 ? (
        <section className="info-section" data-card="camera">
          <header>{t.inspectorCamera}</header>
          <div className="info-rows">{cameraRows.map(renderRow)}</div>
        </section>
      ) : null,
    recipe:
      recipe.length > 0 ? (
        <section className="info-section" data-card="recipe">
          <div className="info-section-head">
            <header>{t.recipeCard}</header>
            <button className={`info-copy-all ${copiedId === "recipe-all" ? "copied" : ""}`} onClick={() => copyText("recipe-all", recipeCopyText)}>
              <Icon name={copiedId === "recipe-all" ? "check" : "copy"} size={11} />
              <span>{copiedId === "recipe-all" ? t.valueCopied : t.copyRecipe}</span>
            </button>
          </div>
          <div className="recipe-grid">
            {recipe.map((p) => {
              const label = t.recipeKeys[p.key] ?? p.key;
              const val = t.localizeCameraValue(p.value);
              const isNonZero = p.value !== "0" && p.value !== "Off";
              return (
                <button
                  key={p.key}
                  className={`recipe-chip ${isNonZero ? "active" : ""} ${copiedId === `rcp-${p.key}` ? "copied" : ""}`}
                  {...tipProps(copiedId === `rcp-${p.key}` ? t.valueCopied : t.copyValue)}
                  onClick={() => copyText(`rcp-${p.key}`, `${label}: ${val}`)}
                >
                  <small>{label}</small>
                  <strong className="tabular">{val}</strong>
                </button>
              );
            })}
          </div>
        </section>
      ) : null,
    file:
      fileRows.length > 0 ? (
        <section className="info-section" data-card="file">
          <header>{t.inspectorFile}</header>
          <div className="info-rows">{fileRows.map(renderRow)}</div>
        </section>
      ) : null,
    crop: crop ? (
      <section className="info-section" data-card="crop">
        <header>{t.cropBefore}</header>
        <div className="before-crop">
          <img src={imageUrl("thumb", item.id, item.mtime, 512)} alt="" draggable={false} />
          <i style={{ left: `${crop[0] * 100}%`, top: `${crop[1] * 100}%`, width: `${crop[2] * 100}%`, height: `${crop[3] * 100}%` }} />
        </div>
      </section>
    ) : null,
  };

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
          {(formatBadge || pairedRawFormatBadge || d?.crop_mode || meta?.hdr || item.live || item.locked || biasText) && (
            <div className="info-badges">
              {item.locked && (
                <button className="info-badge-btn lock" {...tipProps(`${t.lockedTip(platform === "macos")} · ${t.unlockN(1)}`)} onClick={() => useStore.getState().unlockPhotos([item.id])}>
                  <Icon name="lock" size={11} />
                  {t.locked}
                </button>
              )}
              {formatBadge && (
                <button className={`info-badge-btn ${copiedId === "badge-fmt" ? "copied" : ""}`} {...tipProps(t.copyValue)} onClick={() => copyText("badge-fmt", formatBadge)}>
                  {formatBadge}
                </button>
              )}
              {pairedRawFormatBadge && (
                <button className={`info-badge-btn ${copiedId === "badge-rawfmt" ? "copied" : ""}`} {...tipProps(t.copyValue)} onClick={() => copyText("badge-rawfmt", pairedRawFormatBadge)}>
                  {pairedRawFormatBadge}
                </button>
              )}
              {cropModeLabel && (
                <button className={`info-badge-btn crop ${copiedId === "badge-crop" ? "copied" : ""}`} {...tipProps(t.copyValue)} onClick={() => copyText("badge-crop", cropModeLabel)}>
                  {cropModeLabel}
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
        <button
          className="info-customize-btn"
          aria-label={t.inspectorCustomize}
          {...tipProps(t.inspectorCustomize)}
          onClick={() => useStore.getState().openSettings("inspector")}
        >
          <Icon name="sliders" size={13} />
        </button>
      </div>

      {layout.order.map((cardId) =>
        !hiddenCards.has(cardId) && cards[cardId] ? <Fragment key={cardId}>{cards[cardId]}</Fragment> : null,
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
            src={imageUrl("thumb", it.id, it.mtime, 512)}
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

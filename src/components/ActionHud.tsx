import { useStore } from "../lib/store";
import { Icon } from "../ui/Icon";

/** Subtle Apple-native transient feedback HUD (like macOS volume/brightness HUD)
 * for rapid keyboard culling and inspection toggles, even in immersive mode. */
export function ActionHud() {
  const hud = useStore((s) => s.hud);
  if (!hud) return null;
  const tone = hud.tone ?? "neutral";
  return (
    <div className={`action-hud glass tone-${tone}`} key={hud.id} aria-live="polite" aria-atomic="true">
      {hud.stars != null ? (
        <div className="action-hud-stars">
          {[1, 2, 3, 4, 5].map((n) => (
            <Icon key={n} name="star" size={17} fill={n <= hud.stars!} className={n <= hud.stars! ? "on" : "off"} />
          ))}
        </div>
      ) : (
        hud.icon && (
          <span className="action-hud-icon">
            <Icon name={hud.icon} size={17} />
          </span>
        )
      )}
      <span className="action-hud-label">{hud.label}</span>
    </div>
  );
}

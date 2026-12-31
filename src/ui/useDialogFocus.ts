import { useEffectEvent, useLayoutEffect, useRef } from "react";

const dialogs: HTMLElement[] = [];

// A tab can replace the entire form. Read its controls at the time of the
// keystroke, skipping inactive tabs as well as hidden and disabled controls.
function stops(dialog: HTMLElement) {
  return [...dialog.querySelectorAll<HTMLElement>(
    'button, input, textarea, select, a[href], [contenteditable="true"], [tabindex]',
  )].filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert]")
    && el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible");
}

/** Only the frontmost dialog owns the keyboard. Its opener may itself be in a dialog. */
export function useDialogFocus<T extends HTMLElement>(onClose?: () => void, open = true) {
  const ref = useRef<T>(null);
  const close = useEffectEvent(() => onClose?.());

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return;
    const opener = document.activeElement;
    dialogs.push(dialog);
    const front = () => dialogs.at(-1) === dialog;
    const focusInside = () => {
      if (front() && !dialog.contains(document.activeElement)) {
        const list = stops(dialog);
        const first = list.find((el) => el.hasAttribute("data-dialog-focus"));
        (first ?? list[0] ?? dialog).focus({ preventScroll: true });
      }
    };
    focusInside();
    // Shortcut recording runs on window in the capture phase, before this.
    const onKey = (e: KeyboardEvent) => {
      if (!front() || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const target = e.target instanceof Element ? e.target : null;
      if (e.key === "Escape" && !target?.closest("[data-own-escape]")) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
      if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey || target?.closest('[role="menu"]')) return;
      e.preventDefault();
      e.stopPropagation();
      const list = stops(dialog);
      const index = list.findIndex((el) => el === document.activeElement);
      const next = list[index + (e.shiftKey ? -1 : 1)] ?? (e.shiftKey ? list.at(-1) : list[0]);
      (next ?? dialog).focus();
    };
    document.addEventListener("focusin", focusInside);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("focusin", focusInside);
      document.removeEventListener("keydown", onKey, true);
      const restore = front() && (dialog.contains(document.activeElement) || document.activeElement === document.body);
      dialogs.splice(dialogs.indexOf(dialog), 1);
      if (!restore) return;
      if (opener instanceof HTMLElement && opener.isConnected && !dialog.contains(opener)) opener.focus({ preventScroll: true });
      // The opener might have disappeared or become disabled in the meantime.
      const parent = dialogs.at(-1);
      if (parent && !parent.contains(document.activeElement)) parent.focus({ preventScroll: true });
    };
  }, [open]);
  return ref;
}

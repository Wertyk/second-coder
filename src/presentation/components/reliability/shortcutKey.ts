import type { KeyboardEvent } from "react";

export function shortcutKey(event: KeyboardEvent) {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented ||
      (event.target instanceof Element && event.target.closest("input, select, textarea, [contenteditable]"))) return;
  return event.key.toLowerCase();
}

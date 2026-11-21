import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";

const tabbable = "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex='0']";

export function useModal(fallbackFocus: RefObject<HTMLElement | null>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const initialFocus = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    initialFocus.current?.focus();
    return () => {
      element?.close();
      if (previous instanceof HTMLElement && previous !== document.body && previous.isConnected) previous.focus();
      else fallbackFocus.current?.focus();
    };
  }, [fallbackFocus]);

  function trapFocus(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== "Tab") return;
    const controls = [...event.currentTarget.querySelectorAll<HTMLElement>(tabbable)]
      .filter(control => !control.matches(":disabled") && !control.closest("[hidden]"));
    const first = controls[0];
    const last = controls.at(-1);
    const wrapTo = event.shiftKey && document.activeElement === first ? last
      : !event.shiftKey && document.activeElement === last ? first : undefined;
    if (wrapTo) {
      event.preventDefault();
      wrapTo.focus();
    }
  }

  return { dialog, initialFocus, trapFocus };
}

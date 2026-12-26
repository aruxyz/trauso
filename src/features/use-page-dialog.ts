import { useEffect, useRef } from "react";

/** A dialog under the title bar: the page goes inert, the window buttons stay usable. */
export function usePageDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    const page = document.querySelector("[data-page]");
    page?.setAttribute("inert", "");
    ref.current?.show();
    ref.current?.querySelector<HTMLElement>("button")?.focus();
    // Capture phase, so the layers under the dialog never see this Escape.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      ref.current?.close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      page?.removeAttribute("inert");
      back?.focus();
      // The control that opened the dialog may be gone by now; focus still has to land somewhere.
      if (document.activeElement === document.body) {
        for (const selector of ['[data-focus="play"]', '[data-focus="plate"]', ".pre .shell", '[role="tab"][aria-selected="true"]']) {
          const next = document.querySelector<HTMLElement>(selector);
          next?.focus({ preventScroll: true });
          if (next && document.activeElement === next) break;
        }
      }
    };
  }, []);
  return ref;
}

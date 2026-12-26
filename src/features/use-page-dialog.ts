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
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && ref.current?.close();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      page?.removeAttribute("inert");
      back?.focus();
    };
  }, []);
  return ref;
}

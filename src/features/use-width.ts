import { useCallback, useRef, useState } from "react";

/** The content width and height of an element, kept current. The ref is a callback so it follows a remount. */
export function useWidth<T extends HTMLElement>() {
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: T | null) => {
    observer.current?.disconnect();
    if (!node) return;
    observer.current = new ResizeObserver(([entry]) => {
      // A hidden screen measures 0; keep the last real width.
      if (!entry.contentRect.width) return;
      setWidth(entry.contentRect.width);
      setHeight(entry.contentRect.height);
    });
    observer.current.observe(node);
  }, []);
  return [ref, width, height] as const;
}

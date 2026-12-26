import { useEffect, type ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { safeFolderParts } from "../lib/files";

/** Escape goes back one layer, unless a dialog is up or the screen is not showing. */
export function useEscape(back: () => void) {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open], [data-away]")) back();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  });
}

/** Floats over the page so nothing below it moves. */
export function Message({ text, onClose }: { text: string; onClose: () => void }) {
  return (
    <div role="alert" className="toast">
      <CircleAlert size={20} aria-hidden className="red flex-none" />
      <p className="min-w-0 flex-1 py-1">{text}</p>
      <button type="button" className="btn q" onClick={onClose}>Close</button>
    </div>
  );
}

/** A centred screen that says what happened and what to do next. */
export function State({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="mid">
      <div className="state">
        {icon}
        <h1>{title}</h1>
        <p className="t2">{text}</p>
        {children && <div className="go">{children}</div>}
      </div>
    </div>
  );
}

/** "Downloads\Trauso\Road trip": the end of the path says enough. */
export function shortPath(root: string, files: { path?: string | null }[]) {
  const top = new Set(files.map((f) => safeFolderParts(f.path)[0] ?? ""));
  const parts = (root ?? "").split(/[\\/]+/).filter(Boolean);
  const from = parts.indexOf("Downloads");
  const base = parts.slice(from >= 0 ? from : -2);
  if (top.size === 1 && !top.has("")) base.push([...top][0]);
  return base.join("\\");
}

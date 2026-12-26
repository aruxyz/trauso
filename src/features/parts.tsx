import { memo, useCallback, useEffect, useLayoutEffect, useRef, type CSSProperties, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { ArrowLeft, CircleAlert, Columns2, List } from "lucide-react";
import { hideImg, spineHeight, useCompact, type SpineItem } from "./shelf";
import { safeFolderParts } from "../lib/files";

export type View = "shelf" | "names";

export function Header({ title, onBack, children }: { title: string; onBack?: () => void; children?: ReactNode }) {
  return (
    <header className="flex h-[72px] flex-none items-center gap-2 px-[var(--pad)]">
      {onBack && (
        <button className="ib -ml-3" aria-label="Back" title="Back" onClick={onBack}>
          <ArrowLeft size={20} aria-hidden />
        </button>
      )}
      <h1 className="t-title mr-auto min-w-0 truncate" title={title}>{title}</h1>
      {children}
    </header>
  );
}

/** Escape goes back, unless a dialog is up and takes it first. */
export function useEscape(back: () => void) {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open], [data-away]")) back();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [back]);
}

/** Focus goes to Back when a file view opens, and back to where it came from when it closes. */
export function useFileView(open: boolean) {
  const origin = useRef<HTMLElement | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  useLayoutEffect(() => {
    if (was.current === open) return;
    was.current = open;
    if (open) top.current?.querySelector<HTMLElement>('[aria-label="Back"]')?.focus();
    else (origin.current?.isConnected ? origin.current : viewButton())?.focus({ preventScroll: true });
  }, [open]);
  const remember = useCallback(() => {
    origin.current = document.activeElement as HTMLElement | null;
  }, []);
  return { origin, top, remember };
}

/** The list stays mounted under the file view, so it keeps its scroll position and its items. */
export function Layers({ top, over, children }: { top: RefObject<HTMLDivElement>; over: ReactNode; children: ReactNode }) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className={`flex min-h-0 flex-1 flex-col ${over ? "invisible absolute inset-0" : ""}`}>{children}</div>
      {over && <div ref={top} className="flex min-h-0 flex-1 flex-col">{over}</div>}
    </div>
  );
}

export const viewButton = () => document.querySelector<HTMLElement>('[aria-label="View"] [aria-pressed="true"]');

/** Where focus goes once this row, panel or name is removed. */
export function neighbour(from: HTMLElement | null) {
  const item = from?.closest<HTMLElement>("[data-row], [data-id]");
  if (!item) return viewButton();
  const all = [...document.querySelectorAll<HTMLElement>(item.hasAttribute("data-row") ? "[data-row]" : "[data-id]")];
  const at = all.indexOf(item);
  const next = all[at + 1] ?? all[at - 1];
  return (next?.matches("button") ? next : next?.querySelector<HTMLElement>("button")) ?? viewButton();
}

export function ViewSwitch({ view, onChange }: { view: View; onChange: (view: View) => void }) {
  return (
    <div className="segment flex-none" role="group" aria-label="View">
      {([["shelf", "Shelf", Columns2], ["names", "Names", List]] as const).map(([key, label, Icon]) => (
        <button key={key} type="button" aria-pressed={view === key} onClick={() => onChange(key)}>
          <Icon size={20} aria-hidden />
          {label}
        </button>
      ))}
    </div>
  );
}

/** Floats over the page so nothing below it moves. */
export function Message({ text, onClose }: { text: string; onClose: () => void }) {
  return (
    <div
      role="alert"
      className="fade-in absolute inset-x-[var(--pad)] top-0 z-10 flex min-h-[56px] items-center gap-3 rounded-xl bg-white pl-4 pr-1.5"
      style={{ border: "1px solid var(--red)" }}
    >
      <CircleAlert size={20} aria-hidden className="flex-none" color="var(--red)" />
      <p className="min-w-0 flex-1 py-2">{text}</p>
      <button className="btn quiet" onClick={onClose}>Close</button>
    </div>
  );
}

/** A spine that is scenery: the same file is reachable as a panel, a folder or a name. */
export const DecorSpine = memo(function DecorSpine({ size, thumb, state, width }: Omit<SpineItem, "id" | "name" | "note"> & { width: number }) {
  return (
    <span
      data-state={state}
      className={`spine block ${thumb ? (state === "off" ? "pale" : "") : "bare"}`}
      style={{ height: `${spineHeight(size) * 100}%`, flex: `0 0 ${width}px` }}
    >
      {thumb && <img src={thumb} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={hideImg} width={width} height={200} />}
    </span>
  );
});

/** One large picture standing on the shelf between its neighbours. */
export function ShelfStage({ before, after, heading, children, rootProps, box, foot }: {
  before: SpineItem[];
  after: SpineItem[];
  heading?: ReactNode;
  children: ReactNode;
  /** The video player takes over the stage: its own root, picture box and shelf line. */
  rootProps?: HTMLAttributes<HTMLDivElement> & { ref?: RefObject<HTMLDivElement> };
  box?: CSSProperties;
  foot?: ReactNode;
}) {
  const compact = useCompact();
  const width = compact ? 8 : 11;
  const side = (list: SpineItem[], end: string) => (
    <div aria-hidden className={`stage-side flex h-full min-w-0 flex-1 items-end gap-px overflow-hidden ${end}`}>
      {list.map(({ id, size, thumb, state }) => <DecorSpine key={id} size={size} thumb={thumb} state={state} width={width} />)}
    </div>
  );
  return (
    <div {...rootProps} className={`flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--sky)] ${rootProps?.className ?? ""}`}>
      {heading && <div className="stage-head flex flex-none flex-wrap items-baseline gap-x-4 px-[var(--pad)] pb-3 pt-4 [&>h2]:max-w-full">{heading}</div>}
      <div className="stage-row flex min-h-0 flex-1 items-end gap-px pt-4">
        {side(before.slice(-14), "justify-end")}
        <div className="stage-box relative flex-none" style={box ?? { width: compact ? 404 : 568, maxWidth: "80%", aspectRatio: "4 / 3", maxHeight: "100%" }}>
          {children}
        </div>
        {side(after.slice(0, 14), "")}
      </div>
      {foot ?? <div className="h-[3px] flex-none bg-[var(--ink)]" />}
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

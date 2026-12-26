import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { formatSize } from "../lib/files";
import type { TeraboxFileInfo } from "../lib/types";
import { FileIcon, Name } from "./media";

export const hideImg = (e: { currentTarget: HTMLElement }) => {
  e.currentTarget.style.display = "none";
};

export type SpineState = "on" | "off" | "active" | "stopped";

export interface SpineItem {
  id: string;
  name: string;
  size: number;
  thumb?: string;
  state: SpineState;
  /** What a screen reader hears after the name and size. */
  note: string;
  /** Picks the icon of an open panel that has no picture. */
  file?: TeraboxFileInfo;
}

/** Height stands for size, on a log scale so one long video does not flatten every photo. */
export function spineHeight(bytes: number) {
  const mb = bytes / 1048576;
  if (mb <= 0) return 0.48;
  const h = 0.5 + (0.5 * (Math.log(mb) - Math.log(2.4))) / (Math.log(620) - Math.log(2.4));
  return Math.min(1, Math.max(0.48, h));
}

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      setWidth(entry.contentRect.width);
      setHeight(entry.contentRect.height);
    });
    observer.observe(node);
    setWidth(node.clientWidth);
    setHeight(node.clientHeight);
    return () => observer.disconnect();
  }, []);
  return [ref, width, height] as const;
}

export function useCompact() {
  const query = "(max-width: 999px), (max-height: 659px)";
  const [compact, setCompact] = useState(() => matchMedia(query).matches);
  useLayoutEffect(() => {
    const media = matchMedia(query);
    const change = () => setCompact(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return compact;
}

interface SpineProps extends SpineItem {
  index: number;
  tabStop: boolean;
  card: boolean;
  wide: boolean;
}

const Spine = memo(function Spine({ id, name, size, thumb, state, note, file, index, tabStop, card, wide }: SpineProps) {
  return (
    <button
      type="button"
      data-id={id}
      data-index={index}
      data-state={state}
      tabIndex={tabStop ? 0 : -1}
      aria-label={`${name}, ${formatSize(size)}, ${note}`}
      title={name}
      className={`spine ${thumb ? (state === "off" ? "pale" : "") : "bare"}`}
      style={{ height: `${spineHeight(size) * 100}%`, "--delay": `${Math.min(index * 4, 380)}ms` } as CSSProperties}
    >
      {thumb && <img src={thumb} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={hideImg} width={132} height={200} />}
      {wide && !thumb && file && (
        <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-lg bg-white p-2">
          <FileIcon file={file} size={32} />
        </span>
      )}
      {card && (
        <span className="spine-card">
          <span className="sm block truncate font-semibold">{name}</span>
          <span className="xs t2 block truncate">{formatSize(size)}</span>
        </span>
      )}
    </button>
  );
});

interface ShelfProps {
  items: SpineItem[];
  label: string;
  onOpen: (id: string) => void;
  onToggle?: (id: string) => void;
  /** Height of one line of spines, in px. */
  height: number;
  /** Lets a spine widen on hover or focus. */
  expand?: boolean;
  rise?: boolean;
  lineClass?: string;
  /** Few files: spread them over the whole width. */
  fill?: boolean;
  center?: boolean;
}

const SLOT_MIN = 6;
const SLOT_MAX = 27;

/** Up to this many files a shelf fills its width. */
export const FEW = 40;
/** From this width a file stands as an open picture with its name under the line. */
export const WIDE = 90;
const WIDE_LABEL = 48;

export const fillSlot = (count: number, width: number) =>
  Math.min(count === 1 ? 480 : 320, width / Math.max(1, count));

/** One shelf is one Tab stop; arrows move between its spines. */
export function Shelf({ items, label, onOpen, onToggle, height, expand, rise, lineClass = "shelf-line", fill, center }: ShelfProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [cursor, setCursor] = useState(0);
  const perRow = Math.max(1, Math.floor(width / SLOT_MIN));
  const rows = width ? Math.ceil(items.length / perRow) : 0;
  const size = rows > 1 ? perRow : items.length;
  const slot = fill ? fillSlot(size, width) : Math.min(SLOT_MAX, width / Math.max(1, size));
  const wide = !!fill && slot >= WIDE;
  const opens = !!expand && !wide;
  const lineHeight = wide ? Math.max(72, height - WIDE_LABEL) : height;

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-index]");
    if (!target) return;
    const at = Number(target.dataset.index);
    if (event.key === " " && onToggle) {
      event.preventDefault();
      onToggle(target.dataset.id!);
      return;
    }
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    ref.current?.querySelector<HTMLElement>(`[data-index="${Math.min(items.length - 1, Math.max(0, next))}"]`)?.focus();
  };

  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      className={`min-w-0 ${rise ? "rise" : ""}`}
      onKeyDown={move}
      onKeyUp={(e) => e.key === " " && onToggle && e.preventDefault()}
      onFocus={(e) => {
        const at = (e.target as HTMLElement).dataset.index;
        if (at !== undefined) setCursor(Number(at));
      }}
      onClick={(e) => {
        const id = (e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id;
        if (id) onOpen(id);
      }}
    >
      {Array.from({ length: rows }, (_, row) => {
        const slice = items.slice(row * size, (row + 1) * size);
        return (
          <div key={row} className={rows > 1 && row < rows - 1 ? "mb-2" : ""}>
            <div className={lineClass} style={{ height: lineHeight + 3 }}>
              <div
                className={`shelf ${opens ? "can-open" : ""} ${center ? "mx-auto" : ""}`}
                // Room for the widened spine even on a shelf with very few files.
                style={{ width: Math.min(width, opens ? Math.max(slice.length * slot, 132 + (slice.length - 1) * 8) : slice.length * slot), gap: wide ? 4 : undefined }}
              >
                {slice.map((item, i) => (
                  <Spine key={item.id} {...item} index={row * size + i} tabStop={row * size + i === Math.min(cursor, items.length - 1)} card={opens} wide={wide} />
                ))}
              </div>
            </div>
            {wide && (
              <div aria-hidden className={`flex gap-1 ${center ? "mx-auto" : ""}`} style={{ width: Math.min(width, slice.length * slot), height: WIDE_LABEL }}>
                {slice.map((item) => (
                  <span key={item.id} className="min-w-0 flex-1 pr-2 pt-1">
                    <Name name={item.name} className="sm font-semibold" />
                    <span className="xs num block truncate">{formatSize(item.size)}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export interface FolderSummary {
  name: string;
  items: SpineItem[];
}

const MiniShelf = memo(
  function MiniShelf({ items, height }: { items: SpineItem[]; height: number }) {
    return (
      <span aria-hidden className="flex items-end overflow-hidden" style={{ height, gap: 1 }}>
        {items.map((item) => (
          <span
            key={item.id}
            data-state={item.state}
            className={`spine ${item.thumb ? (item.state === "off" ? "pale" : "") : "bare"}`}
            style={{ height: `${spineHeight(item.size) * 100}%`, maxWidth: 6 }}
          >
            {item.thumb && <img src={item.thumb} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={hideImg} width={6} height={height} />}
          </span>
        ))}
      </span>
    );
  },
  // A progress tick must not redraw folders whose colours did not change.
  (a, b) => a.height === b.height && a.items.length === b.items.length && a.items.every((x, i) => x.id === b.items[i].id && x.state === b.items[i].state),
);

/** Mini shelves, one per folder: the download summary and the folder tabs. */
export function FolderStrip({
  folders,
  height,
  active,
  onOpen,
  detail,
}: {
  folders: FolderSummary[];
  height: number;
  active?: string;
  onOpen: (name: string) => void;
  detail: (folder: FolderSummary) => string;
}) {
  const scroll = folders.length > 8;
  return (
    <div className={`flex items-end gap-4 max-[999px]:gap-2.5 ${scroll ? "overflow-x-auto" : ""}`}>
      {folders.map((folder) => (
        <button
          key={folder.name}
          type="button"
          aria-current={active === folder.name || undefined}
          className="flex min-w-[48px] flex-col rounded-lg text-left hover:bg-[var(--mist)]"
          style={scroll ? { flex: "0 0 96px" } : { flex: `${folder.items.length} 1 0` }}
          onClick={() => onOpen(folder.name)}
        >
          <MiniShelf items={folder.items} height={height} />
          <span
            className="block w-full"
            style={{ borderBottom: active === folder.name ? "6px solid var(--cobalt)" : "2px solid var(--ink)", marginBottom: active === folder.name ? 0 : 4 }}
          />
          <span className="sm mt-1 flex min-w-0 gap-2">
            <b className="truncate font-semibold">{folder.name}</b>
            <span className="t2 num whitespace-nowrap">{detail(folder)}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

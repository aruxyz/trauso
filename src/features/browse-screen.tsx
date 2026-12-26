import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { ChevronDown, ChevronRight, Download, FolderOpen, LayoutGrid, List, Search, SearchX, X } from "lucide-react";
import { bento, columns, fit, rowHeight, type Slot } from "./bento";
import { Check, FolderIcon, Name, Picture, Thumb } from "./media";
import { shortPath, State, useEscape } from "./parts";
import { Preview } from "./preview";
import { useWidth } from "./use-width";
import { formatSize, kindOf, plural, safeFolderParts, type Kind } from "../lib/files";
import type { TeraboxFileInfo } from "../lib/types";

interface BrowseScreenProps {
  title: string;
  files: TeraboxFileInfo[];
  selected: Set<string>;
  onSelectedChange: (selected: Set<string>) => void;
  onDownload: (files: TeraboxFileInfo[]) => void;
  saveFolder: string;
  onSaveFolder: (folder: string) => void;
  onNewLink: () => void;
  /** Another link is being read. */
  reading: boolean;
  /** Goes up each time a download starts; an open preview then makes way. */
  sent: number;
}

type Filter = "all" | Kind;
type Sort = "name" | "type" | "size";
type Tri = boolean | "some";

const FILTERS: [Filter, string][] = [["all", "All"], ["photo", "Photos"], ["video", "Videos"], ["other", "Other"]];
const TYPE_NAME: Record<Kind, string> = { photo: "Photo", video: "Video", other: "File" };
const total = (files: TeraboxFileInfo[]) => files.reduce((sum, f) => sum + (f.size ?? 0), 0);
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });
const COMPARE: Record<Sort, (a: TeraboxFileInfo, b: TeraboxFileInfo) => number> = {
  name: byName,
  type: (a, b) => kindOf(a).localeCompare(kindOf(b)) || byName(a, b),
  size: (a, b) => (b.size ?? 0) - (a.size ?? 0),
};
const SEPARATOR = "/";

const area = (slot: Slot) => `${slot.r + 1} / ${slot.c + 1} / span ${slot.h} / span ${slot.w}`;

export function BrowseScreen(props: BrowseScreenProps) {
  const { files, selected, sent } = props;
  const [scrollRef, width, height] = useWidth<HTMLDivElement>();
  const [view, setView] = useState<"grid" | "list">("grid");
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const [dir, setDir] = useState("");
  const [preview, setPreview] = useState<{ id: string; ids: string[] } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const anchor = useRef<string | null>(null);
  const shift = useRef(false);

  const placed = useMemo(() => files.map((file) => ({ file, dir: safeFolderParts(file.path).join(SEPARATOR) })), [files]);
  const inside = useMemo(() => placed.filter((p) => !dir || p.dir === dir || p.dir.startsWith(dir + SEPARATOR)), [placed, dir]);
  const scope = useMemo(() => inside.map((p) => p.file), [inside]);

  // Searching and filtering look through this folder and everything in it.
  const q = query.trim().toLowerCase();
  const flat = !!q || filter !== "all";
  const shown = useMemo(
    () =>
      inside
        .filter((p) => (flat ? (filter === "all" || kindOf(p.file) === filter) && p.file.name.toLowerCase().includes(q) : p.dir === dir))
        .map((p) => p.file)
        .sort(COMPARE[sort]),
    [inside, flat, filter, q, dir, sort],
  );
  const folders = useMemo(() => {
    const map = new Map<string, TeraboxFileInfo[]>();
    if (flat) return [];
    for (const p of inside) {
      if (p.dir === dir) continue;
      const name = p.dir.slice(dir ? dir.length + 1 : 0).split(SEPARATOR)[0];
      const list = map.get(name);
      if (list) list.push(p.file);
      else map.set(name, [p.file]);
    }
    return [...map]
      .map(([name, list]) => ({ name, path: dir ? dir + SEPARATOR + name : name, files: list }))
      .sort(byName);
  }, [inside, dir, flat]);

  const chosen = useMemo(() => files.filter((f) => selected.has(f.fs_id)), [files, selected]);
  const ticked = (list: TeraboxFileInfo[]): Tri => {
    const n = list.reduce((s, f) => s + (selected.has(f.fs_id) ? 1 : 0), 0);
    return n === 0 ? false : n === list.length ? true : "some";
  };
  const everything = flat ? shown : scope;

  // Stable callbacks, so one tick redraws one tile.
  const latest = useRef({ props, shown, folders, preview });
  latest.current = { props, shown, folders, preview };
  const change = useCallback((list: TeraboxFileInfo[], on: boolean) => {
    const { selected: before, onSelectedChange } = latest.current.props;
    const next = new Set(before);
    for (const f of list) on ? next.add(f.fs_id) : next.delete(f.fs_id);
    onSelectedChange(next);
  }, []);
  const toggle = useCallback((id: string) => {
    const { shown: list, props: now } = latest.current;
    const on = !now.selected.has(id);
    const to = list.findIndex((f) => f.fs_id === id);
    const from = shift.current ? list.findIndex((f) => f.fs_id === anchor.current) : -1;
    anchor.current = id;
    if (from >= 0 && to >= 0) change(list.slice(Math.min(from, to), Math.max(from, to) + 1), on);
    else {
      const next = new Set(now.selected);
      if (on) next.add(id);
      else next.delete(id);
      now.onSelectedChange(next);
    }
  }, [change]);
  const toggleFolder = useCallback((path: string) => {
    const folder = latest.current.folders.find((f) => f.path === path);
    if (!folder) return;
    const { selected: now } = latest.current.props;
    change(folder.files, !folder.files.every((f) => now.has(f.fs_id)));
  }, [change]);
  const look = useCallback((id: string) => {
    const list = latest.current.shown;
    setPreview({ id, ids: list.map((f) => f.fs_id) });
  }, []);

  // Before paint: the preview has to be gone when the Downloads tab takes the focus.
  useLayoutEffect(() => setPreview(null), [sent]);

  // Opening a folder removes the tile that had focus.
  useEffect(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    page.current?.querySelector<HTMLElement>(".scroll button")?.focus({ preventScroll: true });
  }, [dir]);

  useEscape(() => {
    if (preview || document.querySelector("[data-away]")) return;
    if (query) setQuery("");
    else if (dir) setDir(dir.split(SEPARATOR).slice(0, -1).join(SEPARATOR));
  });
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (!e.ctrlKey || latest.current.preview || document.querySelector("dialog[open], [data-away]")) return;
      const key = e.key.toLowerCase();
      if (key === "f") {
        e.preventDefault();
        search.current?.focus();
        search.current?.select();
      } else if (key === "a" && !(e.target as HTMLElement).matches("input:not([type=checkbox]), textarea")) {
        e.preventDefault();
        change(everything, true);
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  });

  const pickFolder = async () => {
    const picked = await open({ directory: true, defaultPath: props.saveFolder });
    if (typeof picked === "string") props.onSaveFolder(picked);
  };

  const byId = useMemo(() => new Map(files.map((f) => [f.fs_id, f])), [files]);
  const { cols, slots, row } = useMemo(
    () => (view === "grid" ? fit([...folders.map(() => "folder" as const), ...shown.map((f) => (f.thumb ? kindOf(f) : "other"))], width, height) : { cols: columns(width), slots: [] as Slot[], row: 0 }),
    [view, folders, shown, width, height],
  );

  const filters = FILTERS.map(([key, label]) => ({ key, label, count: key === "all" ? scope.length : scope.filter((f) => kindOf(f) === key).length }))
    .filter((f) => f.key === "all" || f.key === filter || f.count > 0);
  const parts = dir ? dir.split(SEPARATOR) : [];
  const keepShift = (e: MouseEvent) => {
    shift.current = e.shiftKey;
  };

  if (props.reading) {
    const base = columns(width);
    const skeleton = bento(Array<"photo">(width > 1600 ? 64 : 32).fill("photo"), base);
    return (
      <div className="page">
        <div className="head min-h-[56px]" role="status">
          <span className="spin" />
          <span className="grow">
            <b className="font-semibold">Reading the link</b> <span className="t2">This can take a few seconds.</span>
          </span>
        </div>
        <div ref={scrollRef} className="scroll !overflow-hidden" aria-hidden>
          {width > 0 && (
            <div className="bento" style={{ "--c": base, "--row": `${rowHeight(width, base)}px` } as React.CSSProperties}>
              {skeleton.map((slot, i) => (
                <div key={i} className="cell sk" style={{ gridArea: area(slot) }}><i /></div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  const empty = !shown.length && !folders.length;

  return (
    <div ref={page} className="page" onClickCapture={keepShift}>
      {/* Inert while the preview covers it. */}
      <div className="contents" data-under>
      <div className="head">
        <h1 className="crumb">
          {[props.title, ...parts].map((name, i, all) =>
            i === all.length - 1 ? (
              <span key={i} aria-current="page" title={name}>{name}</span>
            ) : (
              <span key={i} className="contents">
                <button type="button" title={name} onClick={() => setDir(parts.slice(0, i).join(SEPARATOR))}>{name}</button>
                <ChevronRight aria-hidden className="flex-none" />
              </span>
            ),
          )}
        </h1>
        <label className="field">
          <Search aria-hidden className="t2 flex-none" />
          <input ref={search} type="search" aria-label="Search files" placeholder="Search files" value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && (
            <button type="button" className="ib !h-9 !w-9" aria-label="Clear search" title="Clear search" onClick={() => setQuery("")}>
              <X aria-hidden />
            </button>
          )}
        </label>
      </div>

      <div className="tools">
        <Check state={ticked(everything)} text="Select all" disabled={!everything.length} onChange={() => change(everything, ticked(everything) !== true)} />
        <div className="seg" role="group" aria-label="Show">
          {filters.map(({ key, label, count }) => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {label} <span className="sm">{count}</span>
            </button>
          ))}
        </div>
        <span className="sel">
          <select aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="name">Name</option>
            <option value="type">Type</option>
            <option value="size">Size</option>
          </select>
          <ChevronDown aria-hidden />
        </span>
        <div className="view" role="group" aria-label="View">
          <button type="button" className="ib" aria-label="Grid" title="Grid" aria-pressed={view === "grid"} onClick={() => setView("grid")}><LayoutGrid aria-hidden /></button>
          <button type="button" className="ib" aria-label="List" title="List" aria-pressed={view === "list"} onClick={() => setView("list")}><List aria-hidden /></button>
        </div>
      </div>

      {empty ? (
        scope.length ? (
          <State icon={<SearchX aria-hidden />} title="No files match" text="Try another name or show all files.">
            <button type="button" className="btn s" onClick={() => { setQuery(""); setFilter("all"); }}>Show all files</button>
          </State>
        ) : (
          <State icon={<FolderOpen aria-hidden />} title="This folder is empty" text="There is nothing to download here.">
            <button type="button" className="btn s" onClick={props.onNewLink}>Paste another link</button>
          </State>
        )
      ) : (
        <div ref={scrollRef} className="scroll">
          {view === "grid" ? (
            width > 0 && (
              <ul className="bento" aria-label="Files" style={{ "--c": cols, "--row": `${row}px` } as React.CSSProperties}>
                {folders.map((folder, i) => (
                  <FolderCell key={folder.path} folder={folder} state={ticked(folder.files)} area={area(slots[i])} onToggle={toggleFolder} onOpen={setDir} />
                ))}
                {shown.map((file, i) => {
                  const slot = slots[folders.length + i];
                  return (
                    <FileCell
                      key={file.fs_id}
                      file={file}
                      on={selected.has(file.fs_id)}
                      area={area(slot)}
                      big={slot.w * slot.h === 4}
                      onToggle={toggle}
                      onOpen={look}
                    />
                  );
                })}
              </ul>
            )
          ) : (
            <div className="card list">
              <div className="cols" aria-hidden="true">
                <span /><span /><span>Name</span><span>Type</span><span className="r">Size</span>
              </div>
              <ul className="rows" aria-label="Files">
                {folders.map((folder) => {
                  const state = ticked(folder.files);
                  return (
                    <li key={folder.path} className={`row ${state === true ? "on" : ""}`}>
                      <Check state={state} name={`Select folder ${folder.name}`} onChange={() => toggleFolder(folder.path)} />
                      <span className="grid place-items-center"><FolderIcon /></span>
                      <button type="button" className="open" aria-label={`Open folder ${folder.name}, ${plural(folder.files.length, "file")}`} onClick={() => setDir(folder.path)}>
                        <Name name={folder.name} />
                      </button>
                      <span className="t2">{plural(folder.files.length, "file")}</span>
                      <span className="r">{formatSize(total(folder.files))}</span>
                    </li>
                  );
                })}
                {shown.map((file) => (
                  <FileRow key={file.fs_id} file={file} on={selected.has(file.fs_id)} onToggle={toggle} onOpen={look} />
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="foot">
        <div className="grow">
          <b aria-live="polite">{chosen.length ? `${plural(chosen.length, "file")} selected, ${formatSize(total(chosen))}` : "Select files to download"}</b>
          <div className="save sm t2">
            <span className="trunc" title={props.saveFolder}>Save to {shortPath(props.saveFolder, chosen)}</span>
            <button type="button" className="btn q" aria-label="Change save folder" onClick={pickFolder}>Change</button>
          </div>
        </div>
        <button type="button" className="btn p big" disabled={!chosen.length} onClick={() => props.onDownload(chosen)}>
          <Download aria-hidden />
          Download{chosen.length ? ` (${chosen.length})` : ""}
        </button>
      </div>

      </div>

      {preview && (
        <Preview
          files={preview.ids.map((id) => byId.get(id)!).filter(Boolean)}
          id={preview.id}
          selected={selected}
          onShow={(id) => setPreview((now) => (id && now ? { ...now, id } : null))}
          onToggle={toggle}
          onDownload={(file) => props.onDownload([file])}
        />
      )}
    </div>
  );
}

interface Folder {
  name: string;
  path: string;
  files: TeraboxFileInfo[];
}

const FolderCell = memo(function FolderCell({ folder, state, area, onToggle, onOpen }: {
  folder: Folder;
  state: Tri;
  area: string;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  const count = plural(folder.files.length, "file");
  return (
    <li className={`cell fold ${state === true ? "on" : ""}`} style={{ gridArea: area }}>
      <button type="button" aria-label={`Open folder ${folder.name}, ${count}`} title={folder.name} onClick={() => onOpen(folder.path)}>
        <span className="four">
          {/* Files with a picture make the better cover. */}
          {[...folder.files].sort((a, b) => Number(!a.thumb) - Number(!b.thumb)).slice(0, 4).map((file) => <Picture key={file.fs_id} file={file} />)}
        </span>
        <span className="cap">
          <FolderIcon />
          <b className="trunc grow">{folder.name}</b>
          <span className="sm t2">{count}</span>
        </span>
      </button>
      <Check state={state} name={`Select folder ${folder.name}`} onChange={() => onToggle(folder.path)} />
    </li>
  );
});

interface ItemProps {
  file: TeraboxFileInfo;
  on: boolean;
  onToggle: (id: string) => void;
  onOpen: (id: string) => void;
}

const FileCell = memo(function FileCell({ file, on, area, big, onToggle, onOpen }: ItemProps & { area: string; big: boolean }) {
  return (
    <li className={`cell ${big ? "big" : ""} ${on ? "on" : ""}`} style={{ gridArea: area }} data-tile={file.fs_id}>
      <button type="button" aria-label={`Preview ${file.name}, ${formatSize(file.size ?? 0)}`} title={file.name} onClick={() => onOpen(file.fs_id)}>
        <Thumb file={file} />
        <span className="cap">
          <Name name={file.name} className="grow font-medium" />
          <span className="sm t2">{formatSize(file.size ?? 0)}</span>
        </span>
      </button>
      <Check state={on} name={`Select ${file.name}`} onChange={() => onToggle(file.fs_id)} />
    </li>
  );
});

const FileRow = memo(function FileRow({ file, on, onToggle, onOpen }: ItemProps) {
  return (
    <li className={`row lazy-row ${on ? "on" : ""}`} data-tile={file.fs_id}>
      <Check state={on} name={`Select ${file.name}`} onChange={() => onToggle(file.fs_id)} />
      <Thumb file={file} />
      <button type="button" className="open" aria-label={`Preview ${file.name}, ${formatSize(file.size ?? 0)}`} onClick={() => onOpen(file.fs_id)}>
        <Name name={file.name} />
      </button>
      <span className="t2">{TYPE_NAME[kindOf(file)]}</span>
      <span className="r">{formatSize(file.size ?? 0)}</span>
    </li>
  );
});

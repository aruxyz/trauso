import { memo, useCallback, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Folder, Play, Search } from "lucide-react";
import { Name, Thumb, Tick } from "./media";
import { Header, Layers, shortPath, useEscape, useFileView, ViewSwitch, type View } from "./parts";
import { Preview } from "./preview";
import { FEW, FolderStrip, Shelf, useCompact, useWidth, type SpineItem } from "./shelf";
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
  /** Link field, running downloads and Settings. */
  tools: React.ReactNode;
}

type Filter = "all" | Kind;
type Sort = "name" | "type" | "size";

const FILTERS: [Filter, string][] = [["all", "All"], ["photo", "Photos"], ["video", "Videos"], ["other", "Other"]];
const TYPE_NAME: Record<Kind, string> = { photo: "Photo", video: "Video", other: "File" };
const LOOSE = "Loose files";
const total = (files: TeraboxFileInfo[]) => files.reduce((sum, f) => sum + (f.size ?? 0), 0);
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });
const COMPARE: Record<Sort, (a: TeraboxFileInfo, b: TeraboxFileInfo) => number> = {
  name: byName,
  type: (a, b) => kindOf(a).localeCompare(kindOf(b)) || byName(a, b),
  size: (a, b) => (b.size ?? 0) - (a.size ?? 0),
};

export function BrowseScreen(props: BrowseScreenProps) {
  const { files, selected, tools } = props;
  const compact = useCompact();
  const [listRef, , listHeight] = useWidth<HTMLDivElement>();
  const [view, setView] = useState<View>("shelf");
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const [openFolder, setOpenFolder] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; ids: string[] } | null>(null);

  const folders = useMemo(() => {
    const map = new Map<string, TeraboxFileInfo[]>();
    for (const file of files) {
      const name = safeFolderParts(file.path).join("\\") || LOOSE;
      const list = map.get(name);
      if (list) list.push(file);
      else map.set(name, [file]);
    }
    return [...map].sort(([a], [b]) => (a === LOOSE ? 1 : b === LOOSE ? -1 : byName({ name: a }, { name: b })));
  }, [files]);

  // One folder needs no shelves of folders: go straight to its pictures.
  const single = folders.length <= 1;
  const current = single ? folders[0] : folders.find(([name]) => name === openFolder);
  const scope = current ? current[1] : files;
  const inFolder = current !== undefined;

  const matches = useMemo(() => {
    const q = view === "names" ? query.trim().toLowerCase() : "";
    return (list: TeraboxFileInfo[]) =>
      list.filter((f) => (filter === "all" || kindOf(f) === filter) && (!q || f.name.toLowerCase().includes(q)));
  }, [filter, query, view]);
  const shown = useMemo(() => [...matches(scope)].sort(COMPARE[view === "names" ? sort : "name"]), [matches, scope, sort, view]);

  const filters = FILTERS.map(([key, label]) => {
    const count = key === "all" ? scope.length : scope.filter((f) => kindOf(f) === key).length;
    return { key, count, text: `${label} ${count}` };
  }).filter((f) => f.key === "all" || f.key === filter || f.count > 0);

  const chosen = useMemo(() => files.filter((f) => selected.has(f.fs_id)), [files, selected]);
  const ticked = (list: TeraboxFileInfo[]) => {
    const n = list.reduce((s, f) => s + (selected.has(f.fs_id) ? 1 : 0), 0);
    return n === 0 ? false : n === list.length ? true : ("some" as const);
  };
  const toggleAll = (list: TeraboxFileInfo[]) => {
    const next = new Set(selected);
    const all = ticked(list) === true;
    for (const f of list) all ? next.delete(f.fs_id) : next.add(f.fs_id);
    props.onSelectedChange(next);
  };

  // Stable callbacks, so one tick redraws one tile.
  const latest = useRef({ props, shown, folders });
  latest.current = { props, shown, folders };
  const toggle = useCallback((id: string) => {
    const { selected: before, onSelectedChange } = latest.current.props;
    const next = new Set(before);
    if (!next.delete(id)) next.add(id);
    onSelectedChange(next);
  }, []);
  const { top, remember } = useFileView(preview !== null);
  const look = useCallback((id: string) => {
    remember();
    setPreview({ id, ids: latest.current.shown.map((f) => f.fs_id) });
  }, [remember]);
  const lookInShelf = useCallback((id: string) => {
    const list = latest.current.folders.find(([, items]) => items.some((f) => f.fs_id === id))?.[1] ?? [];
    remember();
    setPreview({ id, ids: [...list].sort(byName).map((f) => f.fs_id) });
  }, [remember]);
  const leaveFolder = useCallback(() => setOpenFolder(null), []);
  useEscape(useCallback(() => !single && !preview && setOpenFolder(null), [single, preview]));

  const spineOf = (f: TeraboxFileInfo): SpineItem => ({
    id: f.fs_id,
    name: f.name,
    size: f.size ?? 0,
    thumb: f.thumb ?? undefined,
    file: f,
    state: selected.has(f.fs_id) ? "on" : "off",
    note: selected.has(f.fs_id) ? "selected" : "not selected",
  });

  const fileView = () => {
    if (!preview) return null;
    const byId = new Map(files.map((f) => [f.fs_id, f]));
    return (
      <Preview
        title={inFolder && !single ? current[0] : props.title}
        tools={tools}
        files={preview.ids.map((id) => byId.get(id)!)}
        id={preview.id}
        selected={selected}
        onShow={(id) => setPreview(id ? { ...preview, id } : null)}
        onToggle={toggle}
        onDownload={(file) => {
          setPreview(null);
          props.onDownload([file]);
        }}
      />
    );
  };

  const pickFolder = async () => {
    const dir = await open({ directory: true, defaultPath: props.saveFolder });
    if (typeof dir === "string") props.onSaveFolder(dir);
  };

  // Few files: the shelves share the height of the list instead of hugging its top.
  const few = files.length <= FEW;
  const rowCount = folders.filter(([, list]) => matches(list).length).length;
  const rowHeight = few ? Math.max(compact ? 160 : 200, Math.floor(listHeight / Math.max(1, rowCount)) - 16) : compact ? 87 : 120;

  const empty = <p className="t2 p-[var(--pad)]">{files.length === 0 ? "This folder is empty." : "No file matches."}</p>;

  return (
    <div className="browse contents">
    <Layers top={top} over={fileView()}>
      <Header title={inFolder && !single ? current[0] : props.title} onBack={inFolder && !single ? leaveFolder : undefined}>{tools}</Header>

      {inFolder && !single && (
        <div className="flex-none px-[var(--pad)] pb-1">
          <FolderStrip
            folders={folders.map(([name, list]) => ({ name, items: list.map(spineOf) }))}
            height={compact ? 24 : 32}
            active={current[0]}
            onOpen={setOpenFolder}
            detail={(f) => String(f.items.length)}
          />
        </div>
      )}

      <div className="flex min-h-[52px] flex-none flex-wrap items-center gap-x-3 gap-y-1 px-[var(--pad)] py-1">
        <div className="-ml-2.5">
          <Tick state={ticked(matches(scope))} label={`Select all ${matches(scope).length} files`} onChange={() => toggleAll(matches(scope))} />
        </div>
        {compact && inFolder && view === "names" ? (
          <select className="select !w-auto" aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            {filters.map(({ key, text }) => <option key={key} value={key}>{text}</option>)}
          </select>
        ) : (
          <div className="flex gap-1" role="group" aria-label="Show">
            {filters.map(({ key, text }) => (
              <button key={key} className="chip max-[999px]:!px-2.5" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {text}
              </button>
            ))}
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          {view === "shelf" && !inFolder && <p className="sm t2">Taller = bigger file</p>}
          {view === "names" && (
            <>
              <label className="field !h-11 w-[200px] !gap-2 !rounded-lg !pl-3 max-[999px]:w-[150px]">
                <Search size={20} aria-hidden className="t2 flex-none" />
                <input aria-label="Find a name" placeholder="Find a name" value={query} onChange={(e) => setQuery(e.target.value)} />
              </label>
              <select className="select !w-auto" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                <option value="name">Sort by name</option>
                <option value="type">Sort by type</option>
                <option value="size">Sort by size</option>
              </select>
            </>
          )}
          <ViewSwitch view={view} onChange={setView} />
        </div>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
        {view === "names" ? (
          shown.length === 0 ? empty : (
            <ul className="border-t border-[var(--line)] px-[var(--pad)]">
              {shown.map((file) => (
                <NameRow key={file.fs_id} file={file} on={selected.has(file.fs_id)} onToggle={toggle} onOpen={look} />
              ))}
            </ul>
          )
        ) : inFolder ? (
          shown.length === 0 ? empty : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(98px,1fr))] content-start gap-2 px-[var(--pad)] pb-2">
              {shown.map((file) => (
                <Tile key={file.fs_id} file={file} on={selected.has(file.fs_id)} onToggle={toggle} onOpen={look} />
              ))}
            </ul>
          )
        ) : (
          <div className="px-[var(--pad)]">
            {matches(files).length === 0 && empty}
            {folders.map(([name, list]) => {
              const visible = [...matches(list)].sort(byName);
              if (!visible.length) return null;
              return (
                <section key={name} className="lazy-shelf flex items-end pb-2 pt-1 max-[999px]:pb-0 max-[999px]:pt-3" aria-label={name}>
                  <div className="flex w-[216px] flex-none items-start max-[999px]:mt-[9px] max-[999px]:w-[158px] max-[999px]:self-start">
                    <div className="-ml-2.5">
                      <Tick state={ticked(visible)} label={`Select everything in ${name}`} onChange={() => toggleAll(visible)} />
                    </div>
                    <button className="min-w-0 rounded-lg pr-2 text-left hover:bg-[var(--mist)]" title={name} onClick={() => setOpenFolder(name)}>
                      <span className="t-folder block truncate">{name}</span>
                      <span className="sm t2 num block truncate">{plural(visible.length, "file")}, {formatSize(total(visible))}</span>
                    </button>
                  </div>
                  <div className="min-w-0 flex-1">
                    <Shelf items={visible.map(spineOf)} label={name} height={rowHeight} fill={few} onOpen={lookInShelf} onToggle={toggle} expand rise />
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex h-[76px] flex-none items-center gap-3 border-t-[3px] border-[var(--ink)] px-[var(--pad)]">
        <button className="ib -ml-2.5" aria-label="Change save folder" title="Change save folder" onClick={pickFolder}>
          <Folder size={20} aria-hidden />
        </button>
        <div className="mr-auto min-w-0" aria-live="polite">
          <p className="num truncate font-semibold">{chosen.length ? `${plural(chosen.length, "file")}, ${formatSize(total(chosen))}` : "No files selected"}</p>
          <p className="sm t2 truncate" title={props.saveFolder}>Saves to {shortPath(props.saveFolder, files)}</p>
        </div>
        <button className="btn primary" disabled={!chosen.length} onClick={() => props.onDownload(chosen)}>
          {chosen.length ? `Download ${plural(chosen.length, "file")}` : "No files selected"}
        </button>
      </div>
    </Layers>
    </div>
  );
}

interface ItemProps {
  file: TeraboxFileInfo;
  on: boolean;
  onToggle: (id: string) => void;
  onOpen: (id: string) => void;
}

const Tile = memo(function Tile({ file, on, onToggle, onOpen }: ItemProps) {
  return (
    <li className="lazy-tile relative min-w-0">
      <button className="block w-full p-0 text-left" aria-label={`Look at ${file.name}, ${formatSize(file.size ?? 0)}`} title={file.name} onClick={() => onOpen(file.fs_id)}>
        <Thumb file={file} on={on} className="h-[131px] w-full" iconSize={32} />
        <Name name={file.name} className="xs mt-1" />
      </button>
      <div className="absolute left-0 top-0">
        <label className="tick"><input type="checkbox" aria-label={`Select ${file.name}`} checked={on} onChange={() => onToggle(file.fs_id)} /></label>
      </div>
      {kindOf(file) === "video" && (
        <span className="xs num pointer-events-none absolute bottom-6 left-1 flex h-5 items-center gap-1 rounded bg-white px-1.5 font-semibold">
          <Play size={12} aria-hidden />
          {formatSize(file.size ?? 0)}
        </span>
      )}
    </li>
  );
});

const NameRow = memo(function NameRow({ file, on, onToggle, onOpen }: ItemProps) {
  return (
    <li className="lazy-row flex h-[52px] items-center gap-2 border-b border-[var(--line)] hover:bg-[var(--mist)]">
      <label className="tick -ml-2.5"><input type="checkbox" aria-label={`Select ${file.name}`} checked={on} onChange={() => onToggle(file.fs_id)} /></label>
      <button className="flex h-full min-w-0 flex-1 items-center gap-3 text-left" onClick={() => onOpen(file.fs_id)}>
        <Thumb file={file} on={on} className="h-[42px] w-7 flex-none" iconSize={16} />
        <Name name={file.name} className="flex-1 font-medium" />
        <span className="t2 sm w-16 flex-none">{TYPE_NAME[kindOf(file)]}</span>
        <span className="num sm w-20 flex-none text-right">{formatSize(file.size ?? 0)}</span>
      </button>
    </li>
  );
});

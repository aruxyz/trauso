import { useEffect } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Thumb, Tick } from "./media";
import { Header, ShelfStage, useEscape } from "./parts";
import { downloadStyle, openBox, PlayerBar, PlayerPicture, useFullscreen } from "./player";
import { setFullscreen, usePlayer } from "./use-player";
import { useCompact, type SpineItem } from "./shelf";
import { formatSize, kindOf } from "../lib/files";
import type { TeraboxFileInfo } from "../lib/types";

interface PreviewProps {
  title: string;
  tools: React.ReactNode;
  files: TeraboxFileInfo[];
  id: string;
  selected: Set<string>;
  onShow: (id: string | null) => void;
  onToggle: (id: string) => void;
  onDownload: (file: TeraboxFileInfo) => void;
}

const LABEL = { photo: "Photo", video: "Video", other: "File" };

export function Preview({ title, tools, files, id, selected, onShow, onToggle, onDownload }: PreviewProps) {
  const index = files.findIndex((f) => f.fs_id === id);
  const file = files[index];
  const go = (step: number) => {
    const next = files[index + step];
    if (!next) return;
    setFullscreen(null, false);
    onShow(next.fs_id);
  };
  const video = !!file && kindOf(file) === "video";
  const player = usePlayer(file);
  const { full, idle, ...guard } = useFullscreen(player);
  const compact = useCompact();
  const open = player.phase === "open";
  // Escape takes off one layer at a time.
  useEscape(() => {
    if (document.fullscreenElement) setFullscreen(null, false);
    else if (player.phase === "waiting" || open) player.close();
    else onShow(null);
  });
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const range = target.matches('input[type="range"]');
      if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || target.closest("select, dialog") || (target.matches("input") && !range)) return;
      if (document.querySelector("dialog[open], [data-away]")) return;
      const inside = !!player.stage.current?.contains(target);
      const actions: Record<string, (() => void) | undefined> = open
        ? {
            ArrowLeft: () => player.seekBy(-5),
            ArrowRight: () => player.seekBy(5),
            ArrowUp: () => player.volumeBy(0.1),
            ArrowDown: () => player.volumeBy(-0.1),
            PageUp: () => go(-1),
            PageDown: () => go(1),
            Home: target.getAttribute("aria-label") === "Position" ? () => player.seek(0) : undefined,
            End: target.getAttribute("aria-label") === "Position" ? () => player.seek(player.duration) : undefined,
            // A focused button keeps Space for itself.
            " ": target.matches("button") ? undefined : player.toggle,
            f: inside ? () => setFullscreen(player.stage.current, !full) : undefined,
            m: inside ? player.toggleMute : undefined,
          }
        : { ArrowLeft: () => go(-1), ArrowRight: () => go(1) };
      const action = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (!action) return;
      e.preventDefault();
      action();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  });

  if (!file) return null;
  const spine = (f: TeraboxFileInfo): SpineItem => ({
    id: f.fs_id,
    name: f.name,
    size: f.size ?? 0,
    thumb: f.thumb ?? undefined,
    state: selected.has(f.fs_id) ? "on" : "off",
    note: "",
  });
  const download = () => {
    setFullscreen(null, false);
    onDownload(file);
  };
  const style = downloadStyle(player);

  return (
    <>
      <Header title={title} onBack={() => onShow(null)}>{tools}</Header>
      <div className="flex min-h-0 flex-1">
        <ShelfStage
          before={files.slice(Math.max(0, index - 14), index).map(spine)}
          after={files.slice(index + 1, index + 15).map(spine)}
          heading={
            <>
              <h2 className="t-file truncate select-text" title={file.name}>{file.name}</h2>
              <p className="t2 num">{LABEL[kindOf(file)]}, {formatSize(file.size ?? 0)}</p>
            </>
          }
          rootProps={video ? {
            ref: player.stage,
            role: "group",
            "aria-label": `Video player, ${file.name}`,
            className: `stage ${open ? "playing" : ""} ${idle ? "idle" : ""}`,
            ...guard,
          } : undefined}
          box={open ? openBox(player.ratio, compact) : undefined}
          foot={open ? <PlayerBar player={player} full={full} onDownload={download} /> : undefined}
        >
          {video ? <PlayerPicture player={player} file={file} /> : <Thumb key={file.fs_id} file={file} className="absolute inset-0 !absolute" iconSize={64} />}
        </ShelfStage>
        <div className="flex w-[348px] flex-none flex-col gap-3 p-[var(--pad)] max-[999px]:w-[272px]">
          <div className="-ml-2.5 flex items-center gap-1">
            <Tick state={selected.has(id)} label={`Select ${file.name}`} onChange={() => onToggle(id)} />
            <span aria-hidden>Selected</span>
          </div>
          <button className={`btn ${style.primary ? "primary" : "secondary"}`} data-focus="download" disabled={style.disabled} onClick={download}>Download only this</button>
          <div className="mt-auto flex items-center justify-between">
            <button className="ib" aria-label="Previous" title="Previous" disabled={index === 0} onClick={() => go(-1)}><ChevronLeft size={20} aria-hidden /></button>
            <span className="num" aria-live="polite">{index + 1} of {files.length}</span>
            <button className="ib" aria-label="Next" title="Next" disabled={index === files.length - 1} onClick={() => go(1)}><ChevronRight size={20} aria-hidden /></button>
          </div>
        </div>
      </div>
    </>
  );
}

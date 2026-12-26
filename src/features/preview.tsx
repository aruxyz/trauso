import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, File, X } from "lucide-react";
import { Check, Name, Picture } from "./media";
import { useEscape } from "./parts";
import { downloadStyle, PlayerBar, PlayerPicture, useFullscreen } from "./player";
import { setFullscreen, usePlayer } from "./use-player";
import { formatSize, kindOf } from "../lib/files";
import type { TeraboxFileInfo } from "../lib/types";
import type { ErrorAction } from "./errors";

interface PreviewProps {
  files: TeraboxFileInfo[];
  id: string;
  selected: Set<string>;
  onShow: (id: string | null) => void;
  onToggle: (id: string) => void;
  onDownload: (file: TeraboxFileInfo) => void;
}

const LABEL = { photo: "Photo", video: "Video", other: "File" };

export function Preview({ files, id, selected, onShow, onToggle, onDownload }: PreviewProps) {
  const index = files.findIndex((f) => f.fs_id === id);
  const file = files[index];
  const go = (step: number) => {
    const next = files[index + step];
    if (!next) return;
    setFullscreen(null, false);
    onShow(next.fs_id);
  };
  const kind = file && kindOf(file);
  const video = kind === "video";
  const player = usePlayer(file);
  const { full, idle, ...guard } = useFullscreen(player);
  const open = player.phase === "open";
  const close = useRef<HTMLButtonElement>(null);
  const current = useRef(id);
  current.current = id;
  const [origin] = useState(() => document.activeElement as HTMLElement | null);

  // The screen under the preview cannot be reached; closing returns to the file's tile.
  useEffect(() => {
    const under = [...document.querySelectorAll("[data-under]")];
    under.forEach((el) => el.setAttribute("inert", ""));
    close.current?.focus();
    return () => {
      under.forEach((el) => el.removeAttribute("inert"));
      const tile = document.querySelector<HTMLElement>(`[data-tile="${CSS.escape(current.current)}"] button`);
      (tile ?? origin)?.focus({ preventScroll: false });
    };
  }, []);

  // Changing file removes the control that had focus; it moves to the new file.
  useEffect(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const stage = player.stage.current;
    (stage?.querySelector<HTMLElement>('[data-focus="play"]') ?? stage)?.focus({ preventScroll: true });
  }, [id]);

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
      // A focused button keeps Space for itself.
      const space = target.matches("button") ? undefined : player.toggle;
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
            " ": space,
            f: inside ? () => setFullscreen(player.stage.current, !full) : undefined,
            m: inside ? player.toggleMute : undefined,
          }
        : { ArrowLeft: () => go(-1), ArrowRight: () => go(1), PageUp: () => go(-1), PageDown: () => go(1), " ": video ? space : undefined };
      const action = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (!action) return;
      e.preventDefault();
      action();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  });

  if (!file) return null;
  const download = () => {
    setFullscreen(null, false);
    onDownload(file);
  };
  const act = (action: ErrorAction) => {
    if (action === "download") return download();
    if (action === "password") return player.password();
    onShow(null);
    setTimeout(() => {
      const field = document.querySelector<HTMLInputElement>('[aria-label="TeraBox link"]');
      field?.focus();
      field?.select();
    });
  };
  const style = video ? downloadStyle(player) : { primary: true, disabled: false };

  return (
    <div className="pre" role="group" aria-label={`Preview, ${file.name}`}>
      <header>
        <button ref={close} type="button" className="ib" aria-label="Close preview" title="Close preview" onClick={() => onShow(null)}>
          <X size={20} aria-hidden />
        </button>
        <div className="min-w-0">
          <b className="block"><Name name={file.name} /></b>
          <p className="sm t2">{LABEL[kind]}, {formatSize(file.size ?? 0)}</p>
        </div>
        <span className="t2 ml-auto whitespace-nowrap" aria-live="polite">{index + 1} of {files.length}</span>
        <Check state={selected.has(id)} name={`Select ${file.name}`} text="Selected" onChange={() => onToggle(id)} />
        <button type="button" className={`btn ${style.primary ? "p" : "s"}`} data-focus="download" disabled={style.disabled} onClick={download}>Download</button>
      </header>
      <div
        ref={player.stage}
        tabIndex={-1}
        className={`shell ${idle ? "idle" : ""}`}
        role={video ? "group" : undefined}
        aria-label={video ? `Video player, ${file.name}` : undefined}
        {...(video ? guard : {})}
      >
        <div className="stage">
          {video ? (
            <PlayerPicture player={player} file={file} onAction={act} />
          ) : kind === "photo" ? (
            <Picture key={file.fs_id} file={file} className="media" lazy={false} />
          ) : (
            <div className="mid h-full">
              <div className="state">
                <File aria-hidden />
                <h1>No preview for this file</h1>
                <p className="t2">Download it to open it.</p>
              </div>
            </div>
          )}
          <button type="button" className="nav l" aria-label="Previous" title="Previous" disabled={index === 0} onClick={() => go(-1)}><ChevronLeft aria-hidden /></button>
          <button type="button" className="nav r" aria-label="Next" title="Next" disabled={index === files.length - 1} onClick={() => go(1)}><ChevronRight aria-hidden /></button>
        </div>
        {video && open && <PlayerBar player={player} full={full} onDownload={download} />}
      </div>
    </div>
  );
}

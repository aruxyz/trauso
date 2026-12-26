import { memo, useEffect, useRef, useState } from "react";
import { FileArchive, FileText, FileVideo, Image, Pause, Play, RotateCw, X } from "lucide-react";
import type { TeraboxFileInfo } from "../lib/types";
import { formatSize, kindOf } from "../lib/files";
import { neighbour } from "./parts";

export function FileIcon({ file, size }: { file: TeraboxFileInfo; size: number }) {
  const kind = kindOf(file);
  const Icon =
    kind === "photo" ? Image : kind === "video" ? FileVideo : /\.(zip|rar|7z)$/i.test(file.name) ? FileArchive : FileText;
  return <Icon size={size} strokeWidth={2} aria-hidden />;
}

// Intl.Segmenter is in WebView2 but not in the ES2020 type library.
const segmenter = new (Intl as unknown as { Segmenter: new () => { segment(text: string): Iterable<{ segment: string }> } }).Segmenter();

/** Cuts the middle of a long name so the extension stays readable. */
export function Name({ name, className = "" }: { name: string; className?: string }) {
  const chars = Array.from(segmenter.segment(name), (part) => part.segment);
  const tail = chars.length > 14 ? chars.slice(-8).join("") : "";
  return (
    <span className={`flex min-w-0 overflow-hidden whitespace-pre ${className}`} title={name}>
      <span className="truncate">{tail ? chars.slice(0, -8).join("") : name}</span>
      <span className="flex-none">{tail}</span>
    </span>
  );
}

function Picture({ file, iconSize, contain }: { file: TeraboxFileInfo; iconSize: number; contain?: boolean }) {
  const [broken, setBroken] = useState(false);
  if (!file.thumb || broken) {
    return (
      <span className="absolute inset-0 flex items-center justify-center" style={{ color: "var(--ink)" }}>
        <FileIcon file={file} size={iconSize} />
      </span>
    );
  }
  return (
    <img
      src={file.thumb}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      draggable={false}
      style={contain ? { objectFit: "contain" } : undefined}
      onError={() => setBroken(true)}
    />
  );
}

export function Thumb({ file, on = true, className = "", iconSize = 24, contain }: {
  file: TeraboxFileInfo;
  on?: boolean;
  className?: string;
  iconSize?: number;
  contain?: boolean;
}) {
  return (
    <span className={`thumb ${on ? "" : "pale"} ${className}`}>
      <Picture file={file} iconSize={iconSize} contain={contain} />
    </span>
  );
}

/** A file's own picture is its progress bar: it fills from the bottom. */
export function Fill({ file, percent, line = "var(--sun)", iconSize = 32 }: {
  file: TeraboxFileInfo;
  percent: number;
  line?: string;
  iconSize?: number;
}) {
  return (
    <span className="thumb absolute inset-0">
      <span className="pale absolute inset-0"><Picture file={file} iconSize={iconSize} /></span>
      <span className="fill-layer" style={{ clipPath: `inset(${100 - percent}% 0 0 0)` }}>
        <Picture file={file} iconSize={iconSize} />
      </span>
      {percent < 100 && <span className="fill-line" style={{ bottom: `${percent}%`, background: line }} />}
    </span>
  );
}

export function Tick({ state, label, onChange }: { state: boolean | "some"; label: string; onChange: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "some";
  }, [state]);
  return (
    <label className="tick">
      <input
        ref={ref}
        type="checkbox"
        aria-label={label}
        aria-checked={state === "some" ? "mixed" : state}
        checked={state === true}
        onChange={onChange}
      />
    </label>
  );
}

export interface PanelFile {
  id: string;
  file: TeraboxFileInfo;
  status: "pending" | "fetching_link" | "downloading" | "paused" | "error";
  percent: number;
  detail: string;
}

interface OpenPanelProps extends PanelFile {
  width: number;
  /** Share of the stage this panel stands in. */
  height: number;
  compact: boolean;
  onOpen: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRetry: (id: string) => void;
  onRemove: (id: string) => void;
}

/** Room under the shelf line for percent, name and speed. */
export const LABEL_ROOM = 88;

export const OpenPanel = memo(function OpenPanel(props: OpenPanelProps) {
  const { id, file, status, percent, detail, width, height, compact } = props;
  const failed = status === "error";
  const halted = status === "paused";
  const line = failed ? "var(--red)" : halted ? "var(--ink)" : "var(--sun)";
  const sentence = { pending: "Waiting", fetching_link: "Getting link", downloading: detail, paused: "Paused", error: compact ? "Stopped" : "The download stopped" }[status];
  const remove = (e: React.MouseEvent<HTMLButtonElement>) => {
    neighbour(e.currentTarget)?.focus();
    props.onRemove(id);
  };
  return (
    <div className="group/panel relative flex h-full flex-none flex-col" style={{ width }}>
      <div className="flex min-h-0 flex-1 items-end">
        <button
          type="button"
          className="relative w-full p-0"
          style={{ height: `${height * 100}%` }}
          aria-label={`${file.name}, ${formatSize(file.size ?? 0)}, ${status === "downloading" ? "downloading" : sentence}, ${percent}%`}
          onClick={() => props.onOpen(id)}
        >
          <Fill file={file} percent={percent} line={line} />
        </button>
      </div>
      {!failed && (
        <div className="absolute right-1 top-1 hidden rounded-lg bg-white group-focus-within/panel:flex group-hover/panel:flex" style={{ top: `calc((100% - ${LABEL_ROOM}px) * ${1 - height} + 4px)` }}>
          {halted ? (
            <button className="ib" aria-label={`Resume ${file.name}`} title="Resume" onClick={() => props.onResume(id)}><Play size={20} aria-hidden /></button>
          ) : (
            <button className="ib" aria-label={`Pause ${file.name}`} title="Pause" onClick={() => props.onPause(id)}><Pause size={20} aria-hidden /></button>
          )}
          <button className="ib" aria-label={`Remove ${file.name}`} title="Remove" onClick={remove}><X size={20} aria-hidden /></button>
        </div>
      )}
      <div style={{ height: LABEL_ROOM }} className="flex flex-none flex-col pr-2 pt-2">
        {!failed && <span className="t-num">{percent}%</span>}
        <div className={failed && !compact ? "flex items-start gap-1" : "flex flex-col"}>
          <div className="flex min-w-0 flex-1 flex-col">
            <Name name={file.name} className="sm font-semibold" />
            <span className="xs num truncate" style={{ color: failed ? "var(--red)" : "var(--text-2)" }}>{sentence}</span>
          </div>
          {failed && (
            <span className={compact ? "-ml-2.5 flex" : "-mr-2 -mt-[13px] flex flex-none"}>
              <button className="ib" aria-label={`Try ${file.name} again`} title="Try again" onClick={() => props.onRetry(id)}><RotateCw size={20} aria-hidden /></button>
              <button className="ib" aria-label={`Remove ${file.name}`} title="Remove" onClick={remove}><X size={20} aria-hidden /></button>
            </span>
          )}
        </div>
      </div>
    </div>
  );
});

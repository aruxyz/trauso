import { memo, useEffect, useRef, useState } from "react";
import { FileArchive, FileText, FileVideo, Folder, Image, Play } from "lucide-react";
import type { TeraboxFileInfo } from "../lib/types";
import { kindOf } from "../lib/files";

export function FileIcon({ file, size }: { file: TeraboxFileInfo; size?: number }) {
  const kind = kindOf(file);
  const Icon =
    kind === "photo" ? Image : kind === "video" ? FileVideo : /\.(zip|rar|7z)$/i.test(file.name) ? FileArchive : FileText;
  return <Icon size={size} strokeWidth={1.5} aria-hidden />;
}

export function FolderIcon() {
  return <Folder className="fi" aria-hidden />;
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

/** The file's own picture, or its icon when there is none or it fails. */
export function Picture({ file, className, lazy = true }: { file: TeraboxFileInfo; className?: string; lazy?: boolean }) {
  const [broken, setBroken] = useState(false);
  if (!file.thumb || broken) {
    return (
      <span className="no">
        <FileIcon file={file} />
      </span>
    );
  }
  return (
    <img
      className={className}
      src={file.thumb}
      alt=""
      loading={lazy ? "lazy" : undefined}
      decoding="async"
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => setBroken(true)}
    />
  );
}

export const Thumb = memo(function Thumb({ file }: { file: TeraboxFileInfo }) {
  return (
    <span className="th">
      <Picture key={file.fs_id} file={file} />
      {kindOf(file) === "video" && (
        <span className="pl">
          <Play aria-hidden />
        </span>
      )}
    </span>
  );
});

/** A checkbox with its label around it; `name` is read out when there is no visible text. */
export function Check({ state, name, text, disabled, onChange }: {
  state: boolean | "some";
  name?: string;
  text?: string;
  disabled?: boolean;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "some";
  }, [state]);
  return (
    <label className="ck">
      <input
        ref={ref}
        type="checkbox"
        aria-label={name}
        aria-checked={state === "some" ? "mixed" : state}
        checked={state === true}
        disabled={disabled}
        onChange={onChange}
      />
      {text}
    </label>
  );
}

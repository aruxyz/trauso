import type { TeraboxFileInfo } from "./types";

export type Kind = "photo" | "video" | "other";

export function kindOf(file: TeraboxFileInfo): Kind {
  if (file.file_type === "image") return "photo";
  if (file.file_type === "video") return "video";
  return "other";
}

/** Names and folders come from a stranger's share: keep them inside the save folder. */
export function safeSegment(name: string): string {
  const clean = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? `_${clean}` : clean || "_";
}

export function safeFolderParts(path: string | null | undefined): string[] {
  return (path ?? "")
    .split(/[\\/]+/)
    .filter((part) => part && part !== "." && part !== "..")
    .map(safeSegment);
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function formatLeft(seconds: number): string {
  if (seconds < 60) return "Less than a minute left";
  if (seconds < 3600) return `About ${Math.round(seconds / 60)} min left`;
  return `About ${Math.round(seconds / 3600)} hr left`;
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

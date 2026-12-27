export interface TeraboxFileInfo {
  is_dir: boolean;
  fs_id: string;
  name: string;
  file_type: "video" | "image" | "file" | "folder" | "other";
  size: number | null;
  category: string | null;
  create_time: number | null;
  /** Thumbnail image URL from TeraBox, if the file has one. */
  thumb?: string | null;
  /** Sub-folder inside the shared folder ("" or missing at the top). */
  path?: string | null;
}

export type ShareErrorCode =
  | "password_required"
  | "wrong_password"
  | "expired"
  | "invalid_url"
  | "login_required"
  | "network"
  | "busy"
  | "server_error"
  | "too_large"
  | "verification";

export interface TeraboxInfo {
  ok: boolean;
  shareid: number;
  uk: number;
  sign: string;
  timestamp: number;
  /** Lets the backend list the share again, also after a restart. */
  share_key: string;
  /** Every file in the share, folders already expanded (no is_dir rows). */
  list: TeraboxFileInfo[];
  /** The link this share was read from. Set by the app, not by the backend. */
  link?: string;
  /** Name of the shared folder. */
  title?: string | null;
  error_code?: ShareErrorCode | null;
  error_message?: string | null;
}

export interface DownloadParams {
  shareid: number;
  uk: number;
  sign: string;
  timestamp: number;
  fs_id: string;
  mode: number;
  /** Missing in lists saved before it existed. */
  share_key?: string;
}

export type StreamErrorCode = ShareErrorCode | "unsupported_format" | "no_range";

export interface StreamLink {
  ok: boolean;
  stream_id?: string | null;
  url?: string | null;
  content_type?: string | null;
  size?: number | null;
  error_code?: StreamErrorCode | null;
  error_message?: string | null;
}

export interface DownloadLink {
  ok: boolean;
  download_link: string | null;
  error_code?: ShareErrorCode | null;
  error_message?: string | null;
}

/** Why aria2 stopped a download, when the backend can tell. */
export type DownloadErrorKind = "link_refused" | "server_busy" | "not_found" | "network" | "disk_full";

export interface DownloadInfo {
  gid: string;
  filename: string;
  total_size: number;
  downloaded: number;
  speed: number;
  progress: number;
  status: "active" | "waiting" | "paused" | "complete" | "error" | "removed";
  error_message: string | null;
  error_kind: DownloadErrorKind | null;
}

export type DownloadStatus = DownloadInfo["status"];

export interface AppSettings {
  download_dir: string;
  max_connections: number;
  split_count: number;
  min_split_size: string;
  user_agent: string;
  auto_start_aria2: boolean;
  theme: string;
  max_overall_download_limit_kb_per_sec: number;
  max_download_limit_kb_per_sec: number;
}

export function formatBandwidth(kbPerSec: number): string {
  if (kbPerSec === 0) {
    return "Unlimited"
  } else if (kbPerSec >= 1024) {
    return `${(kbPerSec / 1024).toFixed(2)} MB/s`
  } else {
    return `${kbPerSec} KB/s`
  }
}

export const BANDWIDTH_PRESETS: Array<{ label: string; value: number }> = [
  { label: "Unlimited", value: 0 },
  { label: "100 KB/s", value: 100 },
  { label: "250 KB/s", value: 250 },
  { label: "500 KB/s", value: 500 },
  { label: "1 MB/s", value: 1024 },
  { label: "2 MB/s", value: 2048 },
  { label: "5 MB/s", value: 5120 },
  { label: "10 MB/s", value: 10240 },
]

export interface TeraboxAccount {
  signed_in: boolean;
}

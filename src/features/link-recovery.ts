import type { DownloadErrorKind } from "../lib/types";

export const RETRY_WAITS = [2000, 5000, 15000];
export const MAX_TOTAL_RETRIES = 10;
/** Less than this since the last retry does not count: a link may give a few bytes and then refuse. */
export const REAL_PROGRESS = 1024 * 1024;

export interface Recovery {
  /** Retries in a row without real progress. */
  tries: number;
  /** Retries since the file was started or retried by hand. */
  total: number;
  /** Bytes saved at the last retry. */
  mark: number;
}

/** When and whether to try again by itself. Null: show the failure. */
export function nextRetry(
  kind: DownloadErrorKind | null | undefined,
  last: Recovery | undefined,
  downloaded: number,
): { wait: number; recovery: Recovery } | null {
  if (kind !== "link_refused" && kind !== "server_busy") return null;
  const total = last?.total ?? 0;
  const tries = last && downloaded - last.mark < REAL_PROGRESS ? last.tries : 0;
  if (tries >= RETRY_WAITS.length || total >= MAX_TOTAL_RETRIES) return null;
  return { wait: RETRY_WAITS[tries], recovery: { tries: tries + 1, total: total + 1, mark: downloaded } };
}

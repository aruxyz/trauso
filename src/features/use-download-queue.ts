import { useCallback, useEffect, useRef, useState } from "react";
import { join } from "@tauri-apps/api/path";
import type { DownloadErrorKind, DownloadInfo, DownloadParams, TeraboxFileInfo, ShareErrorCode } from "../lib/types";
import {
  addDownload,
  cancelDownload,
  getDownloadLink,
  getDownloadStatus,
  pauseDownload,
  resumeDownload,
  startAria2,
} from "../lib/api";
import { safeFolderParts, safeSegment } from "../lib/files";
import { nextRetry, type Recovery } from "./link-recovery";

export type QueueStatus =
  | "pending"
  | "fetching_link"
  /** Waiting for, or fetching, the link to continue with. */
  | "renewing"
  | "downloading"
  | "paused"
  | "completed"
  | "error";

export interface QueueItem {
  id: string;
  file: TeraboxFileInfo;
  params: DownloadParams;
  /** Folder chosen in Settings when the file was added. */
  root: string;
  status: QueueStatus;
  gid?: string;
  downloaded: number;
  total: number;
  speed: number;
  error?: string;
  /** TeraBox's reason, when the failure was getting a link. */
  errorCode?: ShareErrorCode | null;
  /** Why the download engine stopped, when that was the failure. */
  errorKind?: DownloadErrorKind | "other";
  /** The name aria2 really used, so a new link continues the same partial file. */
  filename?: string;
  /** The last link stopped working: go on with one connection, and "refused" also needs a fresh link. */
  renew?: "refused" | "busy";
  recovery?: Recovery;
  /** Full path once saved; aria2 may rename duplicates. */
  savedPath?: string;
  /** The share it came from, to reopen its password screen. Missing on lists kept by older versions. */
  link?: string;
}

const STORAGE_KEY = "trauso-queue";
const POLL_MS = 1000;
const MAX_POLL_FAILURES = 5;
const STILL_REFUSED = "TeraBox still refuses this file after sign-in.";
const NEEDS_PASSWORD = "Open the link again and enter its password.";

export const needsPassword = (item: QueueItem) =>
  item.status === "error" && (item.errorCode === "password_required" || item.errorCode === "wrong_password");

const message = (err: unknown) =>
  typeof err === "string" ? err : err instanceof Error ? err.message : JSON.stringify(err);

export const isRunning = (item: QueueItem) =>
  item.status === "downloading" || item.status === "fetching_link" || item.status === "renewing";

/** Resolves early when aborted, and leaves no timer behind. */
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

/** What aria2 says about a file. What is already known stays while a new attempt has not read it yet. */
function progress(item: QueueItem, s: DownloadInfo) {
  const unread = !s.total_size && !s.downloaded;
  return {
    downloaded: unread ? item.downloaded : s.downloaded,
    total: s.total_size || item.total,
    filename: s.filename && s.filename !== "unknown" ? s.filename : item.filename,
  };
}

/** The list survives closing the app. aria2 ids do not, so unfinished files start over from their partial file. */
function restore(): QueueItem[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as QueueItem[];
    return saved.map((item) =>
      item.status === "completed" || item.status === "error"
        ? item
        : { ...item, status: "pending", gid: undefined, speed: 0, recovery: undefined },
    );
  } catch {
    return [];
  }
}

export function useDownloadQueue(maxConcurrent: number) {
  const [queue, setQueue] = useState<QueueItem[]>(restore);
  // Restored unfinished files wait for "Resume all" instead of starting by surprise.
  const [paused, setPaused] = useState(() => restore().some((i) => i.status === "pending"));

  const queueRef = useRef(queue);
  queueRef.current = queue;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  /** TeraBox refused for lack of a session: nothing new starts until the user signs in. */
  const [needsLogin, setNeedsLogin] = useState(false);
  /** Tells apart a refusal that was already on its way when the user signed in. */
  const session = useRef(0);
  /** The session under which TeraBox last refused each file for lack of a sign-in. */
  const refused = useRef(new Map<string, number>());
  /** The start in progress for each file. Aborting it makes its late answers count for nothing. */
  const attempts = useRef(new Map<string, AbortController>());
  /** Settles when the latest start of a file is over, so that two never add it at once. */
  const settled = useRef(new Map<string, Promise<void>>());
  const failures = useRef(new Map<string, number>());

  const patch = useCallback((id: string, changes: Partial<QueueItem>) => {
    setQueue((prev) => prev.map((i) => (i.id === id ? { ...i, ...changes } : i)));
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(queue));
      } catch (e) {
        console.error("Could not keep the download list:", e);
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [queue]);

  const abort = useCallback((id: string) => {
    attempts.current.get(id)?.abort();
    attempts.current.delete(id);
  }, []);

  useEffect(
    () => () => {
      attempts.current.forEach((a) => a.abort());
      attempts.current.clear();
    },
    [],
  );

  const run = useCallback(
    async (item: QueueItem, wait: number, signal: AbortSignal) => {
      if (signal.aborted) return;
      const asked = session.current;
      let signedOut = false;
      let code: ShareErrorCode | null | undefined;
      try {
        if (wait) await sleep(wait, signal);
        if (signal.aborted) return;
        let link = await getDownloadLink(item.params, item.renew === "refused");
        // A lost connection or a failing server while renewing uses up a try, like a refusal.
        let recovery = item.recovery;
        while (!signal.aborted && item.renew && (link.error_code === "network" || link.error_code === "server_error")) {
          const retry = nextRetry("server_busy", recovery, item.downloaded);
          if (!retry) break;
          recovery = retry.recovery;
          patch(item.id, { recovery });
          await sleep(retry.wait, signal);
          if (signal.aborted) return;
          link = await getDownloadLink(item.params, item.renew === "refused");
        }
        if (signal.aborted) return;
        if (!link.ok || !link.download_link) {
          code = link.error_code;
          signedOut = code === "login_required";
          throw new Error(
            link.error_code === "password_required"
              ? NEEDS_PASSWORD
              : link.error_message || "TeraBox did not give a download link",
          );
        }
        await startAria2();
        const dir = await join(item.root, ...safeFolderParts(item.file.path));
        if (signal.aborted) return;
        const gid = await addDownload(link.download_link, dir, item.filename ?? safeSegment(item.file.name), !!item.renew);
        // Paused, removed or closed while aria2 was taking it: the partial file stays.
        if (signal.aborted) {
          await cancelDownload(gid);
          return;
        }
        refused.current.delete(item.id);

        // "Pause all" may have missed a file that had only just started.
        if (pausedRef.current) {
          await pauseDownload(gid);
          patch(item.id, { gid, status: "paused" });
        } else patch(item.id, { gid, status: "downloading" });
      } catch (err) {
        if (signal.aborted) return;
        if (signedOut || message(err).includes("login_required")) {
          const before = refused.current.get(item.id);
          if (before !== undefined && before < asked && asked === session.current) {
            // A sign-in since the last refusal did not help: this file is the problem.
            patch(item.id, { status: "error", speed: 0, error: STILL_REFUSED });
          } else {
            // A refusal that was on its way during a sign-in says nothing about the new session.
            if (asked === session.current) {
              refused.current.set(item.id, asked);
              setNeedsLogin(true);
            }
            // It goes back in line, or stays paused if the user paused it.
            setQueue((prev) =>
              prev.map((i) => (i.id === item.id && i.status !== "paused" ? { ...i, status: "pending" } : i)),
            );
          }
        } else patch(item.id, { status: "error", speed: 0, error: message(err), errorCode: code });
      }
    },
    [patch],
  );

  const start = useCallback(
    (item: QueueItem, wait = 0) => {
      const attempt = new AbortController();
      attempts.current.set(item.id, attempt);
      patch(item.id, {
        status: item.renew ? "renewing" : "fetching_link",
        gid: undefined,
        speed: 0,
        error: undefined,
        errorCode: undefined,
        errorKind: undefined,
      });
      const before = settled.current.get(item.id) ?? Promise.resolve();
      settled.current.set(
        item.id,
        before
          .then(() => run(item, wait, attempt.signal))
          .catch((err) => console.error("Could not stop an old download:", err))
          .finally(() => {
            if (attempts.current.get(item.id) === attempt) attempts.current.delete(item.id);
          }),
      );
    },
    [patch, run],
  );

  useEffect(() => {
    if (paused || needsLogin) return;
    const free = maxConcurrent - queue.filter(isRunning).length;
    queue
      .filter((i) => i.status === "pending" && !attempts.current.has(i.id))
      .slice(0, Math.max(0, free))
      .forEach((i) => start(i));
  }, [queue, paused, needsLogin, maxConcurrent, start]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const active = queueRef.current.filter((i) => i.status === "downloading" && i.gid);
      for (const item of active) {
        try {
          const s = await getDownloadStatus(item.gid!);
          failures.current.delete(item.id);
          const changes: Partial<QueueItem> = { ...progress(item, s), speed: s.speed };
          let retry: ReturnType<typeof nextRetry> = null;
          if (s.status === "complete") {
            changes.status = "completed";
            changes.speed = 0;
            changes.downloaded = changes.total;
            changes.savedPath = await join(item.root, ...safeFolderParts(item.file.path), s.filename);
          } else if (s.status === "error" || s.status === "removed") {
            changes.speed = 0;
            retry = nextRetry(s.error_kind, item.recovery, changes.downloaded!);
            // The next attempt, also one by hand, must not reuse a link that stopped working.
            if (s.error_kind === "link_refused" || s.error_kind === "not_found") changes.renew = "refused";
            else if (s.error_kind === "server_busy") changes.renew = item.renew ?? "busy";
            if (retry) changes.recovery = retry.recovery;
            else {
              changes.status = "error";
              changes.error = s.error_message || "The download stopped";
              changes.errorKind = s.error_kind ?? "other";
            }
          }
          // Ignore the answer if the user paused or removed the file meanwhile.
          const now = queueRef.current.find((i) => i.id === item.id);
          if (now?.status === "downloading" && now.gid === item.gid && !attempts.current.has(item.id)) {
            patch(item.id, changes);
            if (retry) start({ ...now, ...changes }, retry.wait);
          }
        } catch (err) {
          const count = (failures.current.get(item.id) ?? 0) + 1;
          failures.current.set(item.id, count);
          if (count >= MAX_POLL_FAILURES) {
            failures.current.delete(item.id);
            patch(item.id, { status: "error", speed: 0, error: message(err) });
          }
        }
      }
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [patch, start]);

  const signedIn = useCallback(() => {
    session.current++;
    setNeedsLogin(false);
  }, []);

  const add = useCallback(
    (files: TeraboxFileInfo[], params: Omit<DownloadParams, "fs_id">, root: string, link?: string) => {
      setPaused(false);
      files.forEach((f) => refused.current.delete(f.fs_id));
      setQueue((prev) => {
        // A new batch replaces files that are already saved; unfinished ones stay.
        // A stopped file picked again gets the new link.
        const picked = new Set(files.map((f) => f.fs_id));
        const kept = prev.filter((i) => i.status !== "completed" && !(i.status === "error" && picked.has(i.id)));
        // A stopped file picked again into the same folder continues its partial file.
        const partial = new Map(prev.filter((i) => i.status === "error" && i.root === root).map((i) => [i.id, i.filename]));
        const known = new Set(kept.map((i) => i.id));
        const added = files
          .filter((f) => !known.has(f.fs_id))
          .map<QueueItem>((file) => ({
            id: file.fs_id,
            file,
            params: { ...params, fs_id: file.fs_id },
            root,
            link,
            filename: partial.get(file.fs_id),
            status: "pending",
            downloaded: 0,
            total: file.size ?? 0,
            speed: 0,
          }));
        return [...kept, ...added];
      });
    },
    [],
  );

  const pause = useCallback(
    async (id: string) => {
      const item = queueRef.current.find((i) => i.id === id);
      if (!item || item.status === "completed" || item.status === "error") return;
      abort(id);
      patch(id, { status: "paused", speed: 0 });
      if (item.status === "downloading" && item.gid) {
        try {
          await pauseDownload(item.gid);
        } catch (err) {
          // aria2 cannot pause what has just stopped by itself.
          const s = await getDownloadStatus(item.gid).catch(() => null);
          if (s?.status === "complete") patch(id, { status: "downloading" });
          else if (s && nextRetry(s.error_kind, item.recovery, progress(item, s).downloaded)) {
            const renew = s.error_kind === "link_refused" ? "refused" : (item.renew ?? "busy");
            patch(id, { ...progress(item, s), gid: undefined, renew });
          } else if (s?.status === "error") patch(id, { status: "downloading" });
          else patch(id, { status: "error", error: message(err) });
        }
      }
    },
    [patch, abort],
  );

  const resume = useCallback(
    async (id: string) => {
      setPaused(false);
      const item = queueRef.current.find((i) => i.id === id);
      if (!item || item.status !== "paused") return;
      // Resuming by hand gives the short retries back. The total still counts.
      const recovery = item.recovery && { ...item.recovery, tries: 0 };
      if (item.gid) {
        try {
          await resumeDownload(item.gid);
          patch(id, { status: "downloading", recovery });
          return;
        } catch {
          // aria2 was restarted and forgot it: ask for a new link.
        }
      }
      patch(id, { status: "pending", gid: undefined, recovery });
    },
    [patch],
  );

  const pauseAll = useCallback(() => {
    setPaused(true);
    pausedRef.current = true;
    queueRef.current.filter(isRunning).forEach((i) => pause(i.id));
  }, [pause]);

  const resumeAll = useCallback(() => {
    setPaused(false);
    queueRef.current.filter((i) => i.status === "paused").forEach((i) => resume(i.id));
  }, [resume]);

  const retryFailed = useCallback((id?: string) => {
    setPaused(false);
    queueRef.current
      .filter((i) => i.status === "error" && (!id || i.id === id))
      .forEach((i) => refused.current.delete(i.id));
    setQueue((prev) =>
      prev.map((i) =>
        i.status === "error" && (!id || i.id === id)
          ? { ...i, status: "pending", gid: undefined, error: undefined, errorCode: undefined, errorKind: undefined, recovery: undefined }
          : i,
      ),
    );
  }, []);

  /** A share was opened again with its password: its refused files go back in line with the new keys. */
  const reopen = useCallback((link: string, params: Omit<DownloadParams, "fs_id">) => {
    setPaused(false);
    setQueue((prev) =>
      prev.map((i) =>
        i.link === link && needsPassword(i)
          ? { ...i, params: { ...params, fs_id: i.id }, status: "pending", gid: undefined, error: undefined, errorCode: undefined }
          : i,
      ),
    );
  }, []);

  const remove = useCallback(async (id: string) => {
    const item = queueRef.current.find((i) => i.id === id);
    abort(id);
    setQueue((prev) => prev.filter((i) => i.id !== id));
    refused.current.delete(id);
    if (item?.gid && item.status !== "completed") {
      try {
        await cancelDownload(item.gid);
      } catch (err) {
        console.error("Could not cancel:", err);
      }
    }
  }, [abort]);

  return { queue, paused, needsLogin, signedIn, add, pause, resume, pauseAll, resumeAll, retryFailed, reopen, remove };
}

export type DownloadQueue = ReturnType<typeof useDownloadQueue>;

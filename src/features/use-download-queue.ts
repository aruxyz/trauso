import { useCallback, useEffect, useRef, useState } from "react";
import { join } from "@tauri-apps/api/path";
import type { DownloadParams, TeraboxFileInfo, ShareErrorCode } from "../lib/types";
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

export type QueueStatus =
  | "pending"
  | "fetching_link"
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
  item.status === "downloading" || item.status === "fetching_link";

/** The list survives closing the app. aria2 ids do not, so unfinished files start over from their partial file. */
function restore(): QueueItem[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as QueueItem[];
    return saved.map((item) =>
      item.status === "completed" || item.status === "error"
        ? item
        : { ...item, status: "pending", gid: undefined, speed: 0 },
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
  const starting = useRef(new Set<string>());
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

  const start = useCallback(
    async (item: QueueItem) => {
      starting.current.add(item.id);
      const asked = session.current;
      let signedOut = false;
      let code: ShareErrorCode | null | undefined;
      patch(item.id, { status: "fetching_link", error: undefined, errorCode: undefined });
      try {
        const link = await getDownloadLink(item.params);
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
        const gid = await addDownload(link.download_link, dir, safeSegment(item.file.name));
        refused.current.delete(item.id);

        // The user may have paused or removed it while the link was on its way.
        const now = queueRef.current.find((i) => i.id === item.id);
        if (!now) await cancelDownload(gid);
        else if (now.status === "paused" || pausedRef.current) {
          await pauseDownload(gid);
          patch(item.id, { gid, status: "paused" });
        } else patch(item.id, { gid, status: "downloading" });
      } catch (err) {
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
      } finally {
        starting.current.delete(item.id);
      }
    },
    [patch],
  );

  useEffect(() => {
    if (paused || needsLogin) return;
    const free = maxConcurrent - queue.filter(isRunning).length;
    queue
      .filter((i) => i.status === "pending" && !starting.current.has(i.id))
      .slice(0, Math.max(0, free))
      .forEach(start);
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
          const changes: Partial<QueueItem> = {
            downloaded: s.downloaded,
            total: s.total_size || item.total,
            speed: s.speed,
          };
          if (s.status === "complete") {
            changes.status = "completed";
            changes.speed = 0;
            changes.downloaded = changes.total;
            changes.savedPath = await join(item.root, ...safeFolderParts(item.file.path), s.filename);
          } else if (s.status === "error" || s.status === "removed") {
            changes.status = "error";
            changes.speed = 0;
            changes.error = s.error_message || "The download stopped";
          }
          // Ignore the answer if the user paused or removed the file meanwhile.
          if (queueRef.current.find((i) => i.id === item.id)?.status === "downloading") {
            patch(item.id, changes);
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
  }, [patch]);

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
        const known = new Set(kept.map((i) => i.id));
        const added = files
          .filter((f) => !known.has(f.fs_id))
          .map<QueueItem>((file) => ({
            id: file.fs_id,
            file,
            params: { ...params, fs_id: file.fs_id },
            root,
            link,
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
      patch(id, { status: "paused", speed: 0 });
      if (item.status === "downloading" && item.gid) {
        try {
          await pauseDownload(item.gid);
        } catch (err) {
          patch(id, { status: "error", error: message(err) });
        }
      }
    },
    [patch],
  );

  const resume = useCallback(
    async (id: string) => {
      setPaused(false);
      const item = queueRef.current.find((i) => i.id === id);
      if (!item || item.status !== "paused") return;
      if (item.gid) {
        try {
          await resumeDownload(item.gid);
          patch(id, { status: "downloading" });
          return;
        } catch {
          // aria2 was restarted and forgot it: ask for a new link.
        }
      }
      patch(id, { status: "pending", gid: undefined });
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
          ? { ...i, status: "pending", gid: undefined, error: undefined, errorCode: undefined }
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
    setQueue((prev) => prev.filter((i) => i.id !== id));
    refused.current.delete(id);
    if (item?.gid && item.status !== "completed") {
      try {
        await cancelDownload(item.gid);
      } catch (err) {
        console.error("Could not cancel:", err);
      }
    }
  }, []);

  return { queue, paused, needsLogin, signedIn, add, pause, resume, pauseAll, resumeAll, retryFailed, reopen, remove };
}

export type DownloadQueue = ReturnType<typeof useDownloadQueue>;

import { memo, useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { dirname } from "@tauri-apps/api/path";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { CircleAlert, CircleCheck, Download, FolderOpen, KeyRound, Pause, Play, RotateCw, X } from "lucide-react";
import { rowError } from "./errors";
import { Name, Thumb } from "./media";
import { Message, shortPath, State } from "./parts";
import { SignInDialog } from "./sign-in-dialog";
import type { TeraboxSession } from "./use-terabox-account";
import { isRunning, needsPassword, type DownloadQueue, type QueueItem } from "./use-download-queue";
import { formatLeft, formatSize, plural } from "../lib/files";

const percent = (item: QueueItem) =>
  item.status === "completed" ? 100 : item.total ? Math.min(99, Math.floor((item.downloaded / item.total) * 100)) : 0;

const STATUS: Record<QueueItem["status"], string> = {
  pending: "Waiting",
  fetching_link: "Getting link",
  renewing: "Renewing",
  downloading: "Downloading",
  paused: "Paused",
  completed: "Saved",
  error: "Failed",
};

/** Trying again cannot help with an expired share, or with a link that needs its password entered. */
const canRetry = (item: QueueItem) => item.status === "error" && item.errorCode !== "expired" && !needsPassword(item);

const reason = (item: QueueItem) =>
  !needsPassword(item)
    ? rowError(item.errorCode, item.error, item.errorKind)
    : item.link
      ? "The link needs its password again."
      : "Open the link again with its password, then download again.";

interface Props {
  downloads: DownloadQueue;
  account: TeraboxSession;
  onFiles: () => void;
  /** Opens the password screen for the link a file came from. */
  onPassword: (link: string) => void;
}

export function DownloadsScreen({ downloads, account, onFiles, onPassword }: Props) {
  const { queue, paused } = downloads;
  const [folderFailed, setFolderFailed] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  const hadFocus = useRef(false);

  /** Shows the path in the file manager. A moved or deleted file falls back to its folder. */
  const reveal = useCallback(async (path: string) => {
    setFolderFailed(false);
    try {
      await revealItemInDir(path).catch(async () => revealItemInDir(await dirname(path)));
    } catch (e) {
      console.error("Could not open the folder:", e);
      setFolderFailed(true);
    }
  }, []);

  const saved = queue.filter((i) => i.status === "completed");
  const failed = queue.filter((i) => i.status === "error");
  const retryable = failed.filter(canRetry);
  /** One reason for every failure is written once, on the card, and not on each row. */
  const shared = new Set(failed.map(reason)).size === 1 ? reason(failed[0]) : null;
  const locked = failed.find((i) => needsPassword(i) && i.link)?.link;
  const running = queue.filter(isRunning);
  const pending = queue.filter((i) => i.status === "pending").length;
  const held = downloads.needsLogin && pending > 0;
  const totalBytes = queue.reduce((s, i) => s + i.total, 0);
  const doneBytes = queue.reduce((s, i) => s + (i.status === "completed" ? i.total : i.downloaded), 0);
  const speed = running.reduce((s, i) => s + i.speed, 0);
  const allSaved = queue.length > 0 && saved.length === queue.length;
  const over = saved.length + failed.length === queue.length;
  const halted = paused || (!over && !pending && !running.length);
  const canResume = halted && queue.some((i) => i.status === "paused" || i.status === "pending");
  const canPause = !halted && (pending > 0 || running.length > 0);
  const whole = totalBytes ? Math.floor((doneBytes / totalBytes) * 100) : queue.length ? Math.floor((saved.length / queue.length) * 100) : 0;

  useEffect(() => {
    if (!held) setDismissed(false);
  }, [held]);

  // A button that disappears (Remove, Retry failed, Pause all) must not drop focus on the page.
  useEffect(() => {
    if (hadFocus.current && document.activeElement === document.body) {
      page.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    }
  });

  const remove = useCallback((id: string, e: MouseEvent<HTMLButtonElement>) => {
    const row = e.currentTarget.closest("li");
    (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector("button")?.focus();
    downloads.remove(id);
  }, [downloads.remove]);

  if (!queue.length) {
    return (
      <div ref={page} className="page">
        <State icon={<Download aria-hidden />} title="No downloads yet" text="Files you download show up here.">
          <button type="button" className="btn p" onClick={onFiles}>Go to Files</button>
        </State>
      </div>
    );
  }

  const line = allSaved
    ? `${formatSize(totalBytes)} in total`
    : held && !running.length
      ? "Waiting for sign-in"
      : halted
        ? "Paused"
        : speed > 0
          ? `${formatSize(speed)}/s, ${formatLeft((totalBytes - doneBytes) / speed).toLowerCase()}`
          : canPause
            ? running.some((i) => i.status === "renewing")
              ? "Getting a new link"
              : running.some((i) => i.status === "fetching_link") ? "Getting link, big files take longer" : "Starting"
            : saved.length ? `${formatSize(saved.reduce((s, i) => s + i.total, 0))} saved` : "Nothing was saved";

  return (
    <div
      ref={page}
      className="page dl"
      onFocus={() => (hadFocus.current = true)}
      onBlur={(e) => {
        // Leaving for another control gives focus up; a removed control reports no target.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) hadFocus.current = false;
      }}
    >
      <div className="cards">
        <section className="card main">
          <div className="grow">
            <h1 aria-live="polite">
              {allSaved ? (saved.length === 1 ? "1 file saved" : `All ${saved.length} files saved`) : `${saved.length} of ${plural(queue.length, "file")} saved`}
            </h1>
            <p className="t2">{line}</p>
          </div>
          {canPause && !held && (
            <button type="button" className="btn s" onClick={downloads.pauseAll}><Pause aria-hidden />Pause all</button>
          )}
          {canResume && !held && (
            <button type="button" className="btn p" onClick={downloads.resumeAll}><Play aria-hidden />Resume all</button>
          )}
          {!allSaved && (
            <span className="meter" role="progressbar" aria-label="All downloads" aria-valuemin={0} aria-valuemax={100} aria-valuenow={whole}>
              <i style={{ width: `${whole}%` }} />
            </span>
          )}
        </section>

        {held ? (
          <section className="card">
            <h2>Sign in to continue</h2>
            <p className="t2 sm">Your list is kept.</p>
            <button type="button" className="btn p" onClick={() => setDismissed(false)}>Sign in</button>
          </section>
        ) : (
          failed.length > 0 && (
            <section className="card">
              <h2 className="red">{plural(failed.length, "file")} failed</h2>
              <p className="t2 sm">{shared ?? "See the list for the reason."}</p>
              {retryable.length > 0 ? (
                <button type="button" className={`btn ${shared && !canResume ? "p" : "s"}`} onClick={() => retryable.forEach((i) => downloads.retryFailed(i.id))}>
                  <RotateCw aria-hidden />Retry failed
                </button>
              ) : (
                locked && (
                  <button type="button" className="btn p" onClick={() => onPassword(locked)}>
                    <KeyRound aria-hidden />Enter password
                  </button>
                )
              )}
            </section>
          )
        )}

        <section className="card">
          <h2>Save folder</h2>
          <p className="t2 sm trunc" title={queue[0].root}>{shortPath(queue[0].root, queue.map((i) => i.file))}</p>
          <button type="button" className={`btn ${allSaved ? "p" : "s"}`} onClick={() => reveal(saved[0]?.savedPath ?? queue[0].root)}>
            <FolderOpen aria-hidden />Open folder
          </button>
        </section>
      </div>

      <div className="scroll">
        <div className="card list">
          <div className="cols" aria-hidden="true">
            <span /><span>Name</span><span>{over || held ? "" : "Progress"}</span><span className="r">{over || held ? "" : "Speed"}</span><span>Status</span><span />
          </div>
          <ul className="rows" aria-label="Downloads">
            {queue.map((item) => (
              <Row key={item.id} item={item} quiet={!held && shared !== null} pause={downloads.pause} resume={downloads.resume} retry={downloads.retryFailed} password={onPassword} remove={remove} reveal={reveal} />
            ))}
          </ul>
        </div>
      </div>

      {folderFailed && <Message text="Could not open the folder. It may have been moved or deleted." onClose={() => setFolderFailed(false)} />}
      {held && !dismissed && (
        <SignInDialog
          title="Sign in to TeraBox to keep downloading"
          note={`${plural(pending, "file")} waiting. ${paused ? "Then press Resume all." : pending === 1 ? "It starts again after you sign in." : "They start again after you sign in."}`}
          account={account}
          onDismiss={() => setDismissed(true)}
        />
      )}
    </div>
  );
}

interface RowProps {
  item: QueueItem;
  /** The failure reason is already on the card. */
  quiet: boolean;
  password: (link: string) => void;
  pause: (id: string) => void;
  resume: (id: string) => void;
  retry: (id: string) => void;
  remove: (id: string, e: MouseEvent<HTMLButtonElement>) => void;
  reveal: (path: string) => void;
}

const Row = memo(function Row({ item, quiet, password, pause, resume, retry, remove, reveal }: RowProps) {
  const { status } = item;
  const name = item.file.name;
  const value = percent(item);
  const act = (label: string, Icon: typeof Pause, run: () => void) => (
    <button type="button" className="btn s" aria-label={`${label} ${name}`} title={label} onClick={run}>
      <Icon aria-hidden />
      <span>{label}</span>
    </button>
  );

  return (
    <li className="row">
      <Thumb file={item.file} />
      <div className="min-w-0">
        <b><Name name={name} /></b>
        <span className="sm t2">{formatSize(item.total)}</span>
      </div>
      {status === "error" && !quiet ? (
        <p className="why sm red" title={item.error}>{reason(item)}</p>
      ) : status === "downloading" || status === "paused" || status === "renewing" ? (
        <>
          <div className="prog">
            <span className="meter" role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
              <i style={{ width: `${value}%`, background: status === "paused" ? "var(--edge)" : undefined }} />
            </span>
            <span className="sm t2"><span>{status === "renewing" ? "Getting a new link" : `${formatSize(item.downloaded)} of ${formatSize(item.total)}`}</span><span>{value}%</span></span>
          </div>
          <span className="sm r">{status === "downloading" ? (item.speed > 0 ? `${formatSize(item.speed)}/s` : "Starting") : ""}</span>
        </>
      ) : (
        <><span /><span /></>
      )}
      <span
        className={`st ${status === "error" ? "red" : status === "pending" || status === "paused" ? "t2" : ""}`}
        style={status === "completed" ? { color: "var(--cobalt)" } : undefined}
      >
        {status === "completed" && <CircleCheck aria-hidden />}
        {status === "error" && <CircleAlert aria-hidden />}
        {STATUS[status]}
      </span>
      <div className="act">
        {isRunning(item) && act("Pause", Pause, () => pause(item.id))}
        {status === "paused" && act("Resume", Play, () => resume(item.id))}
        {canRetry(item) && act("Try again", RotateCw, () => retry(item.id))}
        {needsPassword(item) && item.link && act("Enter password", KeyRound, () => password(item.link!))}
        {status === "completed" && item.savedPath && act("Show in folder", FolderOpen, () => reveal(item.savedPath!))}
        <button type="button" className="ib" aria-label={`Remove ${name} from the list`} title="Remove from list" onClick={(e) => remove(item.id, e)}>
          <X aria-hidden />
        </button>
      </div>
    </li>
  );
});

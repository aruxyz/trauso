import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { dirname } from "@tauri-apps/api/path";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { CircleAlert, FolderOpen, Pause, Play, RotateCw, X } from "lucide-react";
import { Fill, LABEL_ROOM, Name, OpenPanel, Thumb, type PanelFile } from "./media";
import { DecorSpine, Header, Layers, Message, neighbour, ShelfStage, shortPath, useEscape, useFileView, viewButton, ViewSwitch, type View } from "./parts";
import { FEW, fillSlot, FolderStrip, Shelf, spineHeight, useCompact, useWidth, WIDE, type FolderSummary, type SpineItem } from "./shelf";
import { SignInDialog } from "./sign-in-dialog";
import type { TeraboxSession } from "./use-terabox-account";
import { isRunning, type DownloadQueue, type QueueItem } from "./use-download-queue";
import { formatLeft, formatSize, kindOf, plural, safeFolderParts } from "../lib/files";

const percent = (item: QueueItem) =>
  item.status === "completed" ? 100 : item.total ? Math.min(99, Math.floor((item.downloaded / item.total) * 100)) : 0;

const STATUS: Record<QueueItem["status"], string> = {
  pending: "Waiting",
  fetching_link: "Getting link",
  downloading: "Downloading",
  paused: "Paused",
  completed: "Saved",
  error: "Stopped",
};

const ORDER: QueueItem["status"][] = ["downloading", "fetching_link", "error", "paused", "pending", "completed"];
const LOOSE = "Loose files";

const folderOf = (item: QueueItem) => safeFolderParts(item.file.path).join("\\") || LOOSE;

const spineOf = (item: QueueItem): SpineItem => ({
  id: item.id,
  name: item.file.name,
  size: item.total || item.file.size || 0,
  thumb: item.file.thumb ?? undefined,
  file: item.file,
  state:
    item.status === "completed" ? "on" : item.status === "error" ? "stopped" : isRunning(item) ? "active" : "off",
  note: item.status === "downloading" ? `downloading, ${percent(item)}%` : STATUS[item.status].toLowerCase(),
});

const speedLine = (item: QueueItem) =>
  item.speed > 0 ? `${formatSize(item.speed)}/s` : "Starting";

/** Shows the path in the file manager. A moved or deleted file falls back to its folder. */
function useReveal() {
  const [failed, setFailed] = useState(false);
  const reveal = useCallback(async (path: string) => {
    setFailed(false);
    try {
      await revealItemInDir(path).catch(async () => revealItemInDir(await dirname(path)));
    } catch (e) {
      console.error("Could not open the folder:", e);
      setFailed(true);
    }
  }, []);
  return [failed, reveal, setFailed] as const;
}

const REVEAL_ERROR = "Could not open the folder. It may have been moved or deleted.";

interface Props {
  downloads: DownloadQueue;
  account: TeraboxSession;
  title: string;
  onBack?: () => void;
  tools: React.ReactNode;
  oneAtATime: boolean;
}

export function DownloadsScreen({ downloads, account, title, onBack, tools, oneAtATime }: Props) {
  const { queue, paused } = downloads;
  const compact = useCompact();
  const [openId, setOpenId] = useState<string | null>(null);
  const [chosen, setChosen] = useState<View | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [folderFailed, reveal, setFolderFailed] = useReveal();
  const [dismissed, setDismissed] = useState(false);

  const saved = queue.filter((i) => i.status === "completed");
  const failed = queue.filter((i) => i.status === "error");
  const running = queue.filter(isRunning);
  const totalBytes = queue.reduce((s, i) => s + i.total, 0);
  const doneBytes = queue.reduce((s, i) => s + (i.status === "completed" ? i.total : i.downloaded), 0);
  const speed = running.reduce((s, i) => s + i.speed, 0);
  const whole = totalBytes ? Math.floor((doneBytes / totalBytes) * 100) : Math.floor((saved.length / queue.length) * 100);
  const allSaved = saved.length === queue.length;
  const stopped = failed.length > 0 && saved.length + failed.length === queue.length;
  const halted = paused || (!allSaved && !stopped && queue.every((i) => i.status !== "pending" && !isRunning(i)));
  const waiting = queue.filter((i) => i.status === "pending").length;
  const held = downloads.needsLogin && waiting > 0;
  const view: View = chosen ?? (stopped && failed.length > 3 ? "names" : "shelf");
  useEffect(() => {
    if (!held) setDismissed(false);
  }, [held]);

  const openFolder = () => reveal(saved[0]?.savedPath ?? queue[0].root);
  const openNames = useCallback((name: string) => {
    setFolder(name);
    setChosen("names");
  }, []);

  const folders = useMemo(() => {
    const map = new Map<string, QueueItem[]>();
    for (const item of queue) {
      const name = folderOf(item);
      const list = map.get(name);
      if (list) list.push(item);
      else map.set(name, [item]);
    }
    return [...map].sort(([a], [b]) => (a === LOOSE ? 1 : b === LOOSE ? -1 : a.localeCompare(b, undefined, { numeric: true })));
  }, [queue]);
  const summaries: FolderSummary[] = folders.map(([name, list]) => ({ name, items: list.map(spineOf) }));
  const savedCount = new Map(folders.map(([name, list]) => [name, list.filter((i) => i.status === "completed").length]));

  const message = folderFailed && <Message text={REVEAL_ERROR} onClose={() => setFolderFailed(false)} />;
  const item = openId ? queue.find((i) => i.id === openId) : undefined;
  const { origin, top, remember } = useFileView(item !== undefined);
  // A remove can swap the whole layout (the last stopped file leaves): keep focus on screen.
  const count = useRef(queue.length);
  useEffect(() => {
    if (queue.length < count.current && document.activeElement === document.body) viewButton()?.focus();
    count.current = queue.length;
  }, [queue.length]);
  const openFile = useCallback((id: string) => {
    remember();
    setOpenId(id);
  }, [remember]);
  const detail = item && (
    <FileDetail
      downloads={downloads}
      item={item}
      title={title}
      tools={tools}
      onBack={() => setOpenId(null)}
      onRemove={() => {
        origin.current = neighbour(origin.current);
        downloads.remove(item.id);
        setOpenId(null);
      }}
    />
  );

  const header = <Header title={title} onBack={onBack}>{tools}</Header>;
  const openButton = (kind: string) => {
    const bare = compact && kind !== "primary";
    return (
      <button className={bare ? "ib" : `btn ${kind}`} onClick={openFolder} aria-label="Open folder" title="Open folder">
        {bare ? <FolderOpen size={20} aria-hidden /> : "Open folder"}
      </button>
    );
  };
  const announce = allSaved ? (saved.length === 1 ? "1 file saved" : `All ${saved.length} files saved`) : stopped ? `${plural(failed.length, "file")} stopped` : held ? "Waiting for sign-in" : "";

  if (allSaved) {
    return (
      <Layers top={top} over={detail}>
        {header}
        <AllSaved
          items={queue}
          total={totalBytes}
          message={message}
          onOpen={openFile}
          view={view}
          onView={setChosen}
          button={openButton("primary")}
          folders={summaries}
        >
          <Names queue={queue} downloads={downloads} folder={folder} onOpen={openFile} />
        </AllSaved>
        <p className="sr-only" aria-live="polite">{announce}</p>
      </Layers>
    );
  }

  const second = stopped
    ? `${formatSize(doneBytes)} of ${formatSize(totalBytes)}`
    : `${formatSize(doneBytes)} of ${formatSize(totalBytes)}${failed.length ? `, ${failed.length} stopped` : ""}`;
  const third = stopped
    ? ""
    : held && running.length === 0
      ? "Waiting for sign-in"
      : halted
        ? "Paused"
        : speed === 0 && running.some((i) => i.status === "fetching_link")
          ? "Getting link, big files take longer"
          : speed > 0
            ? `${formatLeft((totalBytes - doneBytes) / speed)}, ${formatSize(speed)}/s`
            : "Starting";

  let action: React.ReactNode = null;
  if (stopped) action = <button className="btn primary" onClick={() => downloads.retryFailed()}>Try {failed.length} again</button>;
  else if (halted && queue.some((i) => i.status === "paused" || i.status === "pending")) action = <button className="btn primary" onClick={downloads.resumeAll}>Resume all</button>;
  else if (!downloads.needsLogin) action = <button className="btn primary" onClick={downloads.pauseAll}>Pause all</button>;
  else action = <button className="btn primary" onClick={() => setDismissed(false)}>Sign in</button>;

  return (
    <>
      <Layers top={top} over={detail}>
      {header}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="relative flex h-[156px] flex-none items-start gap-6 px-[var(--pad)] pt-1 max-[999px]:h-[116px] max-[999px]:gap-4 [@media(max-height:659px)]:h-[116px]">
          <p
            className="t-hero flex-none"
            role="progressbar"
            aria-label="Downloaded"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={whole}
          >
            {stopped ? failed.length : `${whole}%`}
          </p>
          <div className="min-w-0 flex-1 self-end pb-[22px] max-[999px]:pb-[14px]">
            <p className="t-h2 hero-h2">{stopped ? (failed.length === 1 ? "file stopped" : "files stopped") : `${saved.length} of ${queue.length} files saved`}</p>
            {stopped && <p className="t2 sm num">{saved.length} of {queue.length} files saved</p>}
            <p className="t2 sm num truncate">{second}</p>
            {third && <p className="t2 sm num truncate">{third}</p>}
          </div>
          <div className="flex flex-none flex-col-reverse items-end gap-2 self-end pb-5 min-[1000px]:flex-row min-[1000px]:items-center max-[999px]:pb-2">
            <div className="flex gap-2">
              {openButton("secondary")}
              <span className="min-[1000px]:hidden">{action}</span>
            </div>
            <span className="min-[1000px]:order-first"><ViewSwitch view={view} onChange={setChosen} /></span>
            <span className="max-[999px]:hidden">{action}</span>
          </div>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col">
          {message}
          {view === "names" ? (
            <Names queue={queue} downloads={downloads} folder={folder} onOpen={openFile} />
          ) : (
            <>
              <Stage queue={queue} downloads={downloads} stopped={stopped} oneAtATime={oneAtATime} compact={compact} onOpen={openFile} />
              <div className={`flex-none px-[var(--pad)] pb-2 pt-1 ${stopped ? "max-[999px]:pb-4" : ""}`}>
                <FolderStrip
                  folders={summaries}
                  height={compact ? 32 : 48}
                  onOpen={openNames}
                  detail={(f) => (compact ? `${savedCount.get(f.name)}/${f.items.length}` : `${savedCount.get(f.name)} of ${f.items.length}`)}
                />
              </div>
            </>
          )}
        </div>
      </div>
      <p className="sr-only" aria-live="polite">{announce}</p>
      </Layers>
      {held && !dismissed && (
        <SignInDialog
          title="Sign in to TeraBox to keep downloading"
          note={`${plural(waiting, "file")} waiting. ${paused ? "Then press Resume all." : "They continue on their own."}`}
          account={account}
          onDismiss={() => setDismissed(true)}
        />
      )}
    </>
  );
}

/** The part of the shelf being worked on: open panels where their files stand, spines between. */
function Stage({ queue, downloads, stopped, oneAtATime, compact, onOpen }: {
  queue: QueueItem[];
  downloads: DownloadQueue;
  stopped: boolean;
  oneAtATime: boolean;
  compact: boolean;
  onOpen: (id: string) => void;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();

  let shown = stopped
    ? queue.filter((i) => i.status === "error").slice(0, 3)
    : [...queue.filter(isRunning), ...queue.filter((i) => i.status === "paused")]
        .slice(0, oneAtATime ? 1 : 5)
        .sort((a, b) => queue.indexOf(a) - queue.indexOf(b));
  if (!shown.length) shown = queue.filter((i) => i.status === "pending").slice(0, oneAtATime ? 1 : 5);

  // Few files: all of them stand here and share the width.
  const few = queue.length <= FEW;
  const room4 = width - 32;
  const slot = Math.floor(fillSlot(queue.length, room4 - (queue.length - 1) * 4));
  const wide = few && slot >= WIDE;
  if (wide) shown = queue.filter((i) => i.status !== "completed");

  const single = stopped || shown.length === 1;
  const panelWidth = wide ? slot : Math.min(single ? (compact ? 150 : 228) : compact ? 92 : 132, Math.floor(width / Math.max(1, shown.length)) - 4);
  const spine = compact ? 6 : 8;
  const at = shown.map((item) => queue.indexOf(item));
  const between = at.slice(1).map((end, i) => queue.slice(at[i] + 1, end).slice(0, 5));
  const room = Math.max(0, Math.floor((width - shown.length * (panelWidth + 1)) / (spine + 1)) - 1 - between.reduce((s, b) => s + b.length, 0));
  const before = queue.slice(0, at[0] ?? 0);
  const after = queue.slice((at[at.length - 1] ?? -1) + 1);
  let left = Math.min(before.length, Math.round(room * 0.46));
  const right = Math.min(after.length, room - left);
  left = Math.min(before.length, room - right);

  const rest = Math.max(spine, Math.floor((room4 - shown.length * (panelWidth + 1)) / Math.max(1, queue.length - shown.length)) - 1);

  const spines = (list: QueueItem[], each = spine) =>
    list.length > 0 && (
      <div aria-hidden className="flex h-full flex-none flex-col">
        <div className="flex min-h-0 flex-1 items-end gap-px">
          {list.map((item) => {
            const { size, thumb, state } = spineOf(item);
            return <DecorSpine key={item.id} size={size} thumb={thumb} state={state} width={each} />;
          })}
        </div>
        <div style={{ height: LABEL_ROOM }} />
      </div>
    );

  const openPanel = (item: QueueItem) => {
    const panel: PanelFile = {
      id: item.id,
      file: item.file,
      status: item.status as PanelFile["status"],
      percent: percent(item),
      detail: compact ? speedLine(item) : `${formatSize(item.total)}, ${speedLine(item)}`,
    };
    return (
      <OpenPanel
        {...panel}
        width={panelWidth}
        height={Math.max(0.8, spineHeight(spineOf(item).size))}
        compact={compact}
        onOpen={onOpen}
        onPause={downloads.pause}
        onResume={downloads.resume}
        onRetry={downloads.retryFailed}
        onRemove={downloads.remove}
      />
    );
  };

  const savedPanel = (item: QueueItem) => {
    const { size } = spineOf(item);
    return (
      <div className="flex h-full flex-none flex-col" style={{ width: slot }}>
        <div className="flex min-h-0 flex-1 items-end">
          <button type="button" className="relative w-full p-0" style={{ height: `${spineHeight(size) * 100}%` }} aria-label={`${item.file.name}, ${formatSize(size)}, saved`} onClick={() => onOpen(item.id)}>
            <Thumb file={item.file} className="!absolute inset-0" iconSize={32} />
          </button>
        </div>
        <div style={{ height: LABEL_ROOM }} className="flex flex-none flex-col pr-2 pt-2">
          <Name name={item.file.name} className="sm font-semibold" />
          <span className="xs t2 num truncate">{formatSize(size)}, saved</span>
        </div>
      </div>
    );
  };

  return (
    <div ref={ref} className="relative min-h-[190px] flex-1">
      <div aria-hidden className="absolute inset-x-0 top-0 bg-[var(--sky)]" style={{ bottom: LABEL_ROOM }} />
      <div aria-hidden className="absolute inset-x-0 h-[3px] bg-[var(--ink)]" style={{ bottom: LABEL_ROOM - 3 }} />
      <div className={`absolute inset-0 flex justify-center overflow-hidden pt-4 ${wide ? "gap-1" : "gap-px"}`}>
        {width > 0 && few &&
          queue.map((item) => (
            <div key={item.id} data-row={shown.includes(item) || wide ? true : undefined} className="flex flex-none">
              {shown.includes(item) ? openPanel(item) : wide ? savedPanel(item) : spines([item], rest)}
            </div>
          ))}
        {width > 0 && !few && spines(before.slice(before.length - left))}
        {width > 0 && !few &&
          shown.map((item, i) => (
            <div key={item.id} data-row className="flex flex-none gap-px">
              {i > 0 && spines(between[i - 1])}
              {openPanel(item)}
            </div>
          ))}
        {width > 0 && !few && spines(after.slice(0, right))}
      </div>
    </div>
  );
}

interface RowProps {
  item: QueueItem;
  onOpen: (id: string) => void;
  pause: (id: string) => void;
  resume: (id: string) => void;
  retry: (id: string) => void;
  remove: (id: string) => void;
}

const DownloadRow = memo(function DownloadRow({ item, onOpen, pause, resume, retry, remove }: RowProps) {
  const [failed, reveal, setFailed] = useReveal();
  const value = percent(item);
  const name = item.file.name;
  const meta = [folderOf(item), formatSize(item.total), isRunning(item) ? speedLine(item) : STATUS[item.status]].join(", ");
  const act = (label: string, Icon: typeof Pause, run: (e: React.MouseEvent<HTMLButtonElement>) => void) => (
    <button className="ib" aria-label={`${label} ${name}`} title={label} onClick={run}><Icon size={20} aria-hidden /></button>
  );
  return (
    <li data-row data-folder={folderOf(item)} className="relative flex min-h-[60px] items-center gap-3 border-b border-[var(--line)] hover:bg-[var(--mist)]">
      <button className="flex min-w-0 flex-1 items-center gap-3 self-stretch text-left" onClick={() => onOpen(item.id)}>
        <Thumb file={item.file} on={item.status === "completed"} className="h-12 w-7 flex-none" iconSize={16} />
        <span className="min-w-0">
          <Name name={name} className="font-semibold" />
          <span className="sm t2 num block truncate" style={item.status === "error" ? { color: "var(--red)" } : undefined}>{meta}</span>
        </span>
      </button>
      <span aria-hidden className="bar w-[260px] flex-none max-[999px]:w-[130px]">
        <i style={{ transform: `scaleX(${value / 100})`, background: item.status === "error" ? "var(--red)" : undefined }} />
      </span>
      <span className="num w-10 flex-none text-right">{value}%</span>
      <span className="flex w-[88px] flex-none justify-end">
        {(isRunning(item) || item.status === "pending") && act("Pause", Pause, () => pause(item.id))}
        {item.status === "paused" && act("Resume", Play, () => resume(item.id))}
        {item.status === "error" && act("Try again", RotateCw, () => retry(item.id))}
        {item.status === "completed" && item.savedPath && act("Show in folder", FolderOpen, () => reveal(item.savedPath!))}
        {item.status !== "completed" && act("Remove", X, (e) => {
          neighbour(e.currentTarget)?.focus();
          remove(item.id);
        })}
      </span>
      {failed && <Message text={REVEAL_ERROR} onClose={() => setFailed(false)} />}
    </li>
  );
});

function Names({ queue, downloads, folder, onOpen }: { queue: QueueItem[]; downloads: DownloadQueue; folder: string | null; onOpen: (id: string) => void }) {
  const [list, setList] = useState<HTMLUListElement | null>(null);
  useEffect(() => {
    if (!list || !folder) return;
    const row = [...list.children].find((c) => (c as HTMLElement).dataset.folder === folder);
    row?.scrollIntoView({ block: "start" });
  }, [list, folder]);
  const sorted = [...queue].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  return (
    <ul ref={setList} className="min-h-0 flex-1 overflow-y-auto border-t border-[var(--line)] px-[var(--pad)]">
      {sorted.map((item) => (
        <DownloadRow key={item.id} item={item} onOpen={onOpen} pause={downloads.pause} resume={downloads.resume} retry={downloads.retryFailed} remove={downloads.remove} />
      ))}
    </ul>
  );
}

function AllSaved({ items, total, message, button, view, onView, onOpen, folders, children }: {
  items: QueueItem[];
  total: number;
  message: React.ReactNode;
  button: React.ReactNode;
  view: View;
  onView: (view: View) => void;
  onOpen: (id: string) => void;
  folders: FolderSummary[];
  children: React.ReactNode;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [area, setArea] = useState<HTMLDivElement | null>(null);
  const spines = items.map(spineOf);
  const where = shortPath(items[0].root, items.map((i) => i.file));
  const clickable = items.length * 6 <= width;
  const few = items.length <= FEW;
  const spread = few && fillSlot(items.length, width) >= WIDE ? items.length * fillSlot(items.length, width) : undefined;
  return (
    <div className="all-saved relative flex min-h-0 flex-1 flex-col" style={{ background: view === "shelf" ? "var(--sun)" : undefined }}>
      <div className="flex flex-none flex-wrap items-end gap-x-6 gap-y-2 px-[var(--pad)] pb-4 pt-4">
        <p className="t-hero">{items.length}</p>
        <div className="mr-auto pb-2.5">
          <p className="t-title">{items.length === 1 ? "file saved" : "files saved"}</p>
          <p className="sm num">{formatSize(total)}{where && ` in ${where}`}</p>
        </div>
        <div className="flex gap-2 pb-2">
          <ViewSwitch view={view} onChange={onView} />
          {button}
        </div>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {message}
        {view === "names" ? (
          children
        ) : (
          <div ref={ref} className="flex min-h-0 flex-1 flex-col px-[var(--pad)] pb-4">
            <div ref={setArea} className="min-h-0 flex-1">
              {area && clickable && <Shelf items={spines} label="Saved files" onOpen={onOpen} height={Math.max(120, area.clientHeight - 3)} fill={few} center />}
              {!clickable && (
                <button className="shelf-line flex h-full w-full items-end gap-px overflow-hidden p-0" aria-label="Show all names" onClick={() => onView("names")}>
                  {spines.map((s) => <DecorSpine key={s.id} size={s.size} thumb={s.thumb} state="on" width={Math.max(1, width / spines.length - 1)} />)}
                </button>
              )}
            </div>
            <div aria-hidden className="mx-auto mt-2 flex w-full flex-none gap-4" style={{ maxWidth: spread }}>
              {folders.length > 1 && folders.map((f) => (
                <span key={f.name} className="sm min-w-0 truncate font-semibold" style={{ flex: `${f.items.length} 1 0` }}>{f.name}</span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function FileDetail({ downloads, item, title, tools, onBack, onRemove }: {
  downloads: DownloadQueue;
  item: QueueItem;
  title: string;
  tools: React.ReactNode;
  onBack: () => void;
  onRemove: () => void;
}) {
  const [failed, reveal, setFailed] = useReveal();
  useEscape(onBack);
  const at = downloads.queue.indexOf(item);
  const value = percent(item);
  const error = item.status === "error";
  const done = item.status === "completed";
  const kind = { photo: "Photo", video: "Video", other: "File" }[kindOf(item.file)];
  const facts: [string, string][] = done
    ? [["Size", formatSize(item.total)]]
    : [["Saved", `${formatSize(item.downloaded)} of ${formatSize(item.total)}`]];
  if (item.status === "downloading") facts.push(["Speed", speedLine(item)]);

  return (
    <>
      <Header title={title} onBack={onBack}>{tools}</Header>
      <div className="relative flex min-h-0 flex-1">
        {failed && <Message text={REVEAL_ERROR} onClose={() => setFailed(false)} />}
        <ShelfStage
          before={downloads.queue.slice(Math.max(0, at - 14), at).map(spineOf)}
          after={downloads.queue.slice(at + 1, at + 15).map(spineOf)}
          heading={
            <>
              <h2 className="t-file truncate" title={item.file.name}>{item.file.name}</h2>
              <p className="t2">{kind}, {folderOf(item)}</p>
            </>
          }
        >
          <Fill file={item.file} percent={value} line={error ? "var(--red)" : item.status === "paused" ? "var(--ink)" : "var(--sun)"} iconSize={64} />
        </ShelfStage>
        <div className="flex w-[348px] flex-none flex-col overflow-y-auto p-[var(--pad)] max-[999px]:w-[272px]">
          <p className="t-hero-side" style={error ? { color: "var(--red)" } : undefined}>{done ? "Saved" : `${value}%`}</p>
          {!done && !isRunning(item) && !error && <p className="mt-3 font-semibold">{STATUS[item.status]}</p>}
          {item.status === "fetching_link" && <p className="mt-3">Big files can take a few minutes.</p>}
          <dl className="mt-4">
            {facts.map(([label, fact]) => (
              <div key={label} className="num flex justify-between gap-3 border-b border-[var(--line)] py-2">
                <dt className="t2">{label}</dt>
                <dd className="text-right">{fact}</dd>
              </div>
            ))}
          </dl>
          {error && (
            <p className="mt-3 flex gap-2 font-semibold text-[color:var(--red)]">
              <CircleAlert size={20} aria-hidden className="mt-px flex-none" />
              The download stopped
            </p>
          )}
          {error && item.error && <p className="sm mt-2 select-text break-words">{item.error}</p>}
          <div className="flex flex-col gap-2 pt-4">
            {(isRunning(item) || item.status === "pending") && <button className="btn primary" onClick={() => downloads.pause(item.id)}>Pause</button>}
            {item.status === "paused" && <button className="btn primary" onClick={() => downloads.resume(item.id)}>Resume</button>}
            {error && <button className="btn primary" onClick={() => downloads.retryFailed(item.id)}>Try again</button>}
            {done && item.savedPath && <button className="btn primary" onClick={() => reveal(item.savedPath!)}>Show in folder</button>}
            <button className="btn secondary" onClick={onRemove}>Remove</button>
          </div>
        </div>
      </div>
    </>
  );
}

export function canPauseAll(queue: QueueItem[]) {
  return queue.some((i) => i.status === "pending" || isRunning(i));
}

export function summary(queue: QueueItem[], compact: boolean) {
  const running = queue.filter(isRunning).length;
  return running ? (compact ? `${running} running` : `${plural(running, "file")} downloading`) : "Downloads";
}

import { useCallback, useEffect, useRef, useState } from "react";
import { downloadDir, join } from "@tauri-apps/api/path";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm } from "@tauri-apps/plugin-dialog";
import { exit, relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";
import { Download, Folder, Settings, X } from "lucide-react";
import { BrowseScreen } from "./features/browse-screen";
import { DownloadsScreen } from "./features/downloads-screen";
import { errorCopy } from "./features/errors";
import { LinkField } from "./features/link-field";
import { PlayerContext } from "./features/player-context";
import { SettingsPanel } from "./features/settings-panel";
import { SignInDialog } from "./features/sign-in-dialog";
import { StartScreen, type ShareProblem } from "./features/start-screen";
import { TitleBar } from "./features/title-bar";
import { isRunning, needsPassword, useDownloadQueue } from "./features/use-download-queue";
import { useTeraboxAccount } from "./features/use-terabox-account";
import { getTeraboxInfo, setBandwidthLimit, stopAria2 } from "./lib/api";
import { plural } from "./lib/files";
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type AppSettings } from "./lib/settings";
import type { TeraboxFileInfo, TeraboxInfo } from "./lib/types";

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [defaultDir, setDefaultDir] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const [url, setUrl] = useState("");
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<ShareProblem | null>(null);
  const [share, setShare] = useState<TeraboxInfo | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const request = useRef(0);
  /** Link opened from Downloads for its password; its failed files restart once it opens. */
  const reopening = useRef("");

  const downloads = useDownloadQueue(settings.maxConcurrent);
  const { queue } = downloads;
  const [tab, setTab] = useState<"files" | "downloads">(() => (queue.length ? "downloads" : "files"));
  /** Goes up each time a download starts. */
  const [sent, setSent] = useState(0);
  const account = useTeraboxAccount();
  /** A download pressed while signed out, kept until the sign-in succeeds. */
  const [pending, setPending] = useState<{ share: TeraboxInfo; files: TeraboxFileInfo[] } | null>(null);
  const saveFolder = settings.downloadDir || defaultDir;

  useEffect(() => {
    downloadDir()
      .then((dir) => join(dir, "Trauso"))
      .then(setDefaultDir)
      .catch(console.error);
    loadSettings().then((loaded) => {
      setSettings(loaded);
      setBandwidthLimit(loaded.maxOverallDownloadLimitKbPerSec, loaded.maxDownloadLimitKbPerSec).catch(console.error);
    });
  }, []);

  const changeSettings = async (changes: Partial<AppSettings>) => {
    const next = { ...settings, ...changes };
    setSettings(next);
    setSettingsError(null);
    try {
      await saveSettings(next);
      if ("maxOverallDownloadLimitKbPerSec" in changes || "maxDownloadLimitKbPerSec" in changes) {
        await setBandwidthLimit(next.maxOverallDownloadLimitKbPerSec, next.maxDownloadLimitKbPerSec);
      }
    } catch (e) {
      setSettingsError(`Could not apply the change: ${String(e)}`);
    }
  };

  useEffect(() => {
    (async () => {
      const update = await check();
      if (!update) return;
      const yes = await confirm(`Update to version ${update.version} is available.\n\n${update.body ?? ""}`, {
        title: "Update available",
        kind: "info",
      });
      if (yes) {
        await update.download();
        // The installer cannot replace aria2c.exe while it is running.
        await stopAria2().catch((e) => console.error("Failed to stop aria2:", e));
        await update.install();
        await relaunch();
      }
    })().catch((e) => console.error("Update check failed:", e));
  }, []);

  const busy = useRef(false);
  busy.current = queue.some(isRunning);
  useEffect(() => {
    const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
      event.preventDefault();
      if (busy.current) {
        const yes = await confirm("Quit and stop the downloads? Your list is kept for next time.", {
          title: "Quit Trauso",
          kind: "warning",
          okLabel: "Quit",
          cancelLabel: "Keep downloading",
        });
        if (!yes) return;
      }
      await stopAria2().catch((e) => console.error("Failed to stop aria2:", e));
      await exit(0);
    });
    return () => {
      unlisten.then((stop) => stop());
    };
  }, []);

  const read = useCallback(
    async (password?: string) => {
      const mine = ++request.current;
      setReading(true);
      setTab("files");
      setSettingsOpen(false);
      if (!password) setProblem(null);
      try {
        const info = await getTeraboxInfo(url.trim(), password);
        if (mine !== request.current) return;
        if (info.ok) {
          const list = info.list.filter((f) => !f.is_dir);
          // The link is kept so the player and Downloads can reopen its password screen.
          setShare({ ...info, list, link: url.trim() });
          setSelected(new Set(list.map((f) => f.fs_id)));
          setUrl("");
          setProblem(null);
          if (reopening.current === url.trim() && queue.some((i) => i.link === url.trim() && needsPassword(i))) {
            downloads.reopen(url.trim(), { shareid: info.shareid, uk: info.uk, sign: info.sign, timestamp: info.timestamp, share_key: info.share_key, mode: settings.downloadMode });
            setSent((n) => n + 1);
            setTab("downloads");
          }
          reopening.current = "";
        } else {
          // Whatever was already open stays open until another link works.
          setProblem({ code: info.error_code, message: info.error_message || "Unknown answer from TeraBox" });
        }
      } catch (e) {
        if (mine !== request.current) return;
        setProblem({ message: String(e) });
      } finally {
        if (mine === request.current) setReading(false);
      }
    },
    [url, queue, downloads.reopen, settings.downloadMode],
  );

  const cancelRead = () => {
    request.current++;
    setReading(false);
  };

  const startDownload = (files: TeraboxFileInfo[]) => {
    if (!share || !saveFolder) return;
    downloads.add(
      files,
      { shareid: share.shareid, uk: share.uk, sign: share.sign, timestamp: share.timestamp, share_key: share.share_key, mode: settings.downloadMode },
      saveFolder,
      share.link,
    );
    setSent((n) => n + 1);
    setTab("downloads");
  };

  // The tile or button that started it is off screen now.
  useEffect(() => {
    if (!sent) return;
    const frame = requestAnimationFrame(() => document.getElementById("t-downloads")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [sent]);

  const download = (files: TeraboxFileInfo[]) => {
    if (!share) return;
    if (account.signedIn === false) setPending({ share, files });
    else startDownload(files);
  };
  // What was asked for belongs to the share on screen, never to one read later.
  const asked = pending && pending.share === share ? pending.files : null;

  useEffect(() => {
    if (!account.signIns) return;
    downloads.signedIn();
    if (asked) startDownload(asked);
    setPending(null);
    if (problem?.code === "login_required") read();
    // Runs once per sign-in, with the screen as it is at that moment.
  }, [account.signIns]);

  const player = share && {
    params: { shareid: share.shareid, uk: share.uk, sign: share.sign, timestamp: share.timestamp, share_key: share.share_key, mode: settings.downloadMode },
    account,
    reading,
    away: settingsOpen || tab !== "files",
    onPassword: () => {
      setUrl(share.link ?? "");
      setShare(null);
      setProblem({ code: "password_required", message: "" });
    },
  };

  // A second link that needs a password or a sign-in takes the screen, with a way back to the open share.
  const step = !!share && (problem?.code === "password_required" || problem?.code === "wrong_password" || problem?.code === "login_required");
  const onStart = tab === "files" && (!share || step);
  const failedLink = share && !step && !reading ? problem : null;
  const forgetLink = () => {
    cancelRead();
    reopening.current = "";
    setProblem(null);
    setUrl("");
  };
  const askPassword = (link: string) => {
    cancelRead();
    reopening.current = link;
    setUrl(link);
    setProblem({ code: "password_required", message: "" });
    setTab("files");
  };
  const unfinished = queue.filter((item) => item.status !== "completed").length;
  const open = (next: "files" | "downloads") => {
    setTab(next);
    setSettingsOpen(false);
  };
  const tabButton = (name: "files" | "downloads", label: string, Icon: typeof Folder, count?: number) => (
    <button
      type="button"
      role="tab"
      id={`t-${name}`}
      aria-selected={!settingsOpen && tab === name}
      aria-controls={!settingsOpen && tab === name ? `p-${name}` : undefined}
      tabIndex={tab === name ? 0 : -1}
      onClick={() => open(name)}
    >
      <Icon size={20} aria-hidden />
      {label}
      {!!count && <span className="n" aria-label={`, ${count} not finished`}>{count}</span>}
    </button>
  );

  return (
    <div className="flex h-full flex-col">
      <TitleBar />

      <main data-page className="flex min-h-0 flex-1 flex-col">
        <nav className="bar" aria-label="Main" data-under>
          <div
            className="tabs"
            role="tablist"
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              const next = tab === "files" ? "downloads" : "files";
              open(next);
              document.getElementById(`t-${next}`)?.focus();
            }}
          >
            {tabButton("files", "Files", Folder)}
            {tabButton("downloads", "Downloads", Download, unfinished)}
          </div>
          {!onStart && (
            <LinkField
              value={url}
              onChange={(value) => {
                setUrl(value);
                setProblem(null);
              }}
              onSubmit={() => read()}
              onCancel={cancelRead}
              reading={reading}
              failed={!!failedLink}
              placeholder="Paste another link"
            />
          )}
          <button
            type="button"
            className={`ib ${onStart ? "alone" : ""}`}
            aria-label="Settings"
            title="Settings"
            aria-pressed={settingsOpen}
            onClick={() => setSettingsOpen(!settingsOpen)}
          >
            <Settings size={20} aria-hidden />
          </button>
        </nav>

        {failedLink && (
          <div className="linkerr" data-under>
            <p id="link-message" role="alert">
              <b className="red">{errorCopy(failedLink.code).title}</b> <span className="t2">{errorCopy(failedLink.code).body}</span>
            </p>
            <button type="button" className="ib" aria-label="Dismiss" title="Dismiss" onClick={() => setProblem(null)}>
              <X size={18} aria-hidden />
            </button>
          </div>
        )}

        {/* Hidden, not unmounted, so the open folder survives a visit elsewhere. */}
        <div
          role="tabpanel"
          id="p-files"
          aria-labelledby="t-files"
          className={!settingsOpen && tab === "files" ? "flex min-h-0 flex-1 flex-col" : "hidden"}
          data-away={settingsOpen || tab !== "files" || undefined}
        >
          {share && (
            <div className={step ? "hidden" : "contents"} data-away={step || undefined}>
            <PlayerContext.Provider value={player}>
              <BrowseScreen
                key={`${share.shareid}-${share.uk}`}
                title={share.title || "Shared files"}
                files={share.list}
                selected={selected}
                onSelectedChange={(next) => {
                  setSelected(next);
                  setPending(null);
                }}
                onDownload={download}
                saveFolder={saveFolder}
                onSaveFolder={(downloadDir) => changeSettings({ downloadDir })}
                onNewLink={() => {
                  setShare(null);
                  setProblem(null);
                  setUrl("");
                }}
                reading={reading}
                sent={sent}
              />
            </PlayerContext.Provider>
            </div>
          )}
          {(!share || step) && (
            <StartScreen
              url={url}
              onUrlChange={(value) => {
                setUrl(value);
                if (!value) setProblem(null);
              }}
              onRead={read}
              onCancel={cancelRead}
              onSignIn={account.signIn}
              signingIn={account.waiting}
              signInError={account.error}
              reading={reading}
              problem={problem}
              onBack={share ? forgetLink : undefined}
            />
          )}
        </div>
        {!settingsOpen && tab === "downloads" && (
          <div role="tabpanel" id="p-downloads" aria-labelledby="t-downloads" className="flex min-h-0 flex-1 flex-col">
            <DownloadsScreen downloads={downloads} account={account} onFiles={() => open("files")} onPassword={askPassword} />
          </div>
        )}
        {settingsOpen && (
          <SettingsPanel
            settings={settings}
            saveFolder={saveFolder}
            error={settingsError}
            account={account}
            onChange={changeSettings}
            onClose={() => setSettingsOpen(false)}
          />
        )}
      </main>

      {asked && (
        <SignInDialog
          title={`Sign in to TeraBox to download ${plural(asked.length, "file")}`}
          note={account.waiting ? "The download then starts by itself." : "Only needed once, on TeraBox's own page. The download then starts by itself."}
          account={account}
          onDismiss={() => setPending(null)}
        />
      )}
    </div>
  );
}

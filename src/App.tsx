import { useCallback, useEffect, useRef, useState } from "react";
import { downloadDir, join } from "@tauri-apps/api/path";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm } from "@tauri-apps/plugin-dialog";
import { exit, relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";
import { Settings } from "lucide-react";
import { BrowseScreen } from "./features/browse-screen";
import { DownloadsScreen, summary } from "./features/downloads-screen";
import { LinkField } from "./features/link-field";
import { PlayerContext } from "./features/player-context";
import { SettingsPanel } from "./features/settings-panel";
import { useCompact } from "./features/shelf";
import { SignInDialog } from "./features/sign-in-dialog";
import { StartScreen, type ShareProblem } from "./features/start-screen";
import { TitleBar } from "./features/title-bar";
import { isRunning, useDownloadQueue } from "./features/use-download-queue";
import { useTeraboxAccount } from "./features/use-terabox-account";
import { getTeraboxInfo, setBandwidthLimit, stopAria2 } from "./lib/api";
import { plural, safeFolderParts } from "./lib/files";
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
  /** The share last sent to the queue, so Back on the download screen can return to it. */
  const [last, setLast] = useState<{ share: TeraboxInfo; selected: Set<string> } | null>(null);
  /** The share read most recently, sent or not. Back returns to this one. */
  const [seen, setSeen] = useState<{ share: TeraboxInfo; selected: Set<string> } | null>(null);
  useEffect(() => {
    if (share) setSeen({ share, selected });
  }, [share, selected]);
  const compact = useCompact();
  const request = useRef(0);

  const downloads = useDownloadQueue(settings.maxConcurrent);
  const { queue } = downloads;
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
      if (!password) setProblem(null);
      try {
        const info = await getTeraboxInfo(url.trim(), password);
        if (mine !== request.current) return;
        if (info.ok) {
          const list = info.list.filter((f) => !f.is_dir);
          // The link is kept so the player can reopen its password screen.
          setShare({ ...info, list, link: url.trim() });
          setSelected(new Set(list.map((f) => f.fs_id)));
          setUrl("");
          setProblem(null);
        } else {
          setShare(null);
          setProblem({ code: info.error_code, message: info.error_message || "Unknown answer from TeraBox" });
        }
      } catch (e) {
        if (mine !== request.current) return;
        setShare(null);
        setProblem({ message: String(e) });
      } finally {
        if (mine === request.current) setReading(false);
      }
    },
    [url],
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
    );
    setLast({ share, selected });
    setShare(null);
    setUrl("");
  };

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
    away: settingsOpen,
    onPassword: () => {
      setUrl(share.link ?? "");
      setShare(null);
      setProblem({ code: "password_required", message: "" });
    },
  };

  const showDownloads = !share && !reading && !problem && queue.length > 0;
  const showStart = !share && !showDownloads;

  const tools = (
    <>
      {share && queue.length > 0 && (
        <button className="btn quiet" onClick={() => { setShare(null); setUrl(""); }}>{summary(queue, compact)}</button>
      )}
      <LinkField
        value={url}
        onChange={setUrl}
        onSubmit={() => read()}
        onCancel={cancelRead}
        reading={reading}
        placeholder={compact ? "Paste another link" : "Paste another TeraBox link"}
        className="w-[430px] flex-none max-[999px]:w-[330px]"
      />
      <button className="ib" aria-label="Settings" title="Settings" onClick={() => setSettingsOpen(true)}>
        <Settings size={20} aria-hidden />
      </button>
    </>
  );

  return (
    <div className="flex h-full flex-col">
      <TitleBar />

      <main data-page className="flex min-h-0 flex-1 flex-col">
        {/* Hidden, not unmounted, so the open folder survives a visit to Settings. */}
        <div className={settingsOpen ? "hidden" : "flex min-h-0 flex-1 flex-col"} data-away={settingsOpen || undefined}>
          {showStart ? (
            <StartScreen
              url={url}
              onUrlChange={(value) => {
                setUrl(value);
                if (!value) setProblem(null);
              }}
              onRead={read}
              onCancel={cancelRead}
              onSettings={() => setSettingsOpen(true)}
              onSignIn={account.signIn}
              signingIn={account.waiting}
              signInError={account.error}
              reading={reading}
              problem={problem}
            />
          ) : share ? (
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
              tools={tools}
            />
            </PlayerContext.Provider>
          ) : (
            <DownloadsScreen
              downloads={downloads}
              account={account}
              title={last?.share.title || safeFolderParts(queue[0].file.path)[0] || "Downloads"}
              onBack={seen ? () => { setShare(seen.share); setSelected(seen.selected); } : undefined}
              tools={tools}
              oneAtATime={settings.maxConcurrent === 1}
            />
          )}
        </div>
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

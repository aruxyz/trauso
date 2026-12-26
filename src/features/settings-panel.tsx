import { useEffect, useRef } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { ChevronDown, X } from "lucide-react";
import { shortPath } from "./parts";
import { BANDWIDTH_PRESETS } from "../lib/types";
import type { TeraboxSession } from "./use-terabox-account";
import type { AppSettings } from "../lib/settings";

interface SettingsPanelProps {
  settings: AppSettings;
  saveFolder: string;
  error: string | null;
  account: TeraboxSession;
  onChange: (changes: Partial<AppSettings>) => void;
  onClose: () => void;
}

export function SettingsPanel({ settings, saveFolder, error, account, onChange, onClose }: SettingsPanelProps) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && close.current();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      before?.focus();
    };
  }, []);

  const browse = async () => {
    const picked = await open({ directory: true, multiple: false, defaultPath: saveFolder || undefined });
    if (typeof picked === "string") onChange({ downloadDir: picked });
  };

  const limit = (label: string, key: "maxOverallDownloadLimitKbPerSec" | "maxDownloadLimitKbPerSec") => (
    <div className="card opt">
      <div className="grow"><h2>{label}</h2></div>
      <span className="sel">
        <select aria-label={label} value={settings[key]} onChange={(e) => onChange({ [key]: Number(e.target.value) })}>
          {BANDWIDTH_PRESETS.map((p) => (
            <option key={p.value} value={p.value}>{p.value ? p.label : "No limit"}</option>
          ))}
        </select>
        <ChevronDown aria-hidden />
      </span>
    </div>
  );

  const one = settings.maxConcurrent === 1;

  return (
    <div className="page">
      <div className="scroll !p-0">
        <section className="set" aria-labelledby="settings-title">
          <header>
            <button ref={closeButton} type="button" className="ib" aria-label="Close settings" title="Close" onClick={onClose}>
              <X aria-hidden />
            </button>
            <h1 id="settings-title">Settings</h1>
            <p className={`sm ${error ? "red select-text break-words" : "t2"}`} role="status">{error ?? "Changes are saved right away."}</p>
          </header>

          <div className="card opt">
            <div className="grow">
              <h2>TeraBox account</h2>
              <p className="t2" role="status">
                {account.waiting
                  ? "Finish signing in in the TeraBox window."
                  : account.signedIn === null
                    ? "Checking"
                    : account.signedIn ? "Signed in" : "Not signed in"}
              </p>
              {account.error && <p className="sm red select-text break-words" role="alert">{account.error}</p>}
            </div>
            {account.signedIn ? (
              <button type="button" className="btn s" onClick={account.signOut}>Sign out</button>
            ) : (
              account.signedIn === false && (
                <button type="button" className="btn p" disabled={account.waiting} onClick={account.signIn}>
                  {account.waiting ? "Waiting" : "Sign in"}
                </button>
              )
            )}
          </div>

          <div className="card opt">
            <div className="grow min-w-0">
              <h2>Save to</h2>
              <p className="t2 trunc" title={saveFolder}>{shortPath(saveFolder, [])}</p>
            </div>
            <button type="button" className="btn s" aria-label="Change save folder" onClick={browse}>Change</button>
          </div>

          <div className="card opt">
            <div className="grow"><h2>Files at the same time</h2></div>
            <div className="seg" role="group" aria-label="Files at the same time">
              <button type="button" aria-pressed={one} onClick={() => onChange({ maxConcurrent: 1 })}>1</button>
              <button type="button" aria-pressed={!one} onClick={() => onChange({ maxConcurrent: 5 })}>Up to 5</button>
            </div>
          </div>

          {limit("Speed limit for all files", "maxOverallDownloadLimitKbPerSec")}
          {limit("Speed limit for each file", "maxDownloadLimitKbPerSec")}
        </section>
      </div>
    </div>
  );
}

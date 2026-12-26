import { useEffect, useRef } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowLeft, ChevronDown, CircleCheck, Folder } from "lucide-react";
import { shortPath } from "./parts";
import { useCompact } from "./shelf";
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
  const back = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    back.current?.focus();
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
    <label className="block min-w-0">
      <span className="mb-2 block font-semibold">{label}</span>
      <span className="relative block">
        <select className="select appearance-none !pr-11" value={settings[key]} onChange={(e) => onChange({ [key]: Number(e.target.value) })}>
          {BANDWIDTH_PRESETS.map((p) => (
            <option key={p.value} value={p.value}>{p.value ? p.label : "No limit"}</option>
          ))}
        </select>
        <ChevronDown size={20} className="pointer-events-none absolute right-3 top-3" aria-hidden />
      </span>
    </label>
  );

  const one = settings.maxConcurrent === 1;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-white">
      <header className="flex h-[72px] flex-none items-center gap-3 pl-4 max-[999px]:pl-2">
        <button ref={back} type="button" className="ib" aria-label="Back" title="Back" onClick={onClose}>
          <ArrowLeft size={20} aria-hidden />
        </button>
        <h1 className="t-title">Settings</h1>
      </header>

      <div className="grid grid-cols-2 gap-x-16 gap-y-[70px] px-[var(--pad)] pb-6 pt-8 max-[999px]:gap-x-8 max-[999px]:gap-y-11 max-[999px]:pt-3.5 [@media(max-height:659px)]:gap-y-11 [@media(max-height:659px)]:pt-3.5">
        <div className="flex min-w-0 flex-col gap-6 max-[999px]:gap-[18px]">
          <section>
            <h2 className="mb-2 font-semibold">TeraBox account</h2>
            <div className="flex min-h-24 items-center justify-between gap-3 rounded-xl bg-[var(--sky)] py-2 pl-[22px] pr-2.5 max-[999px]:min-h-[58px] [@media(max-height:659px)]:min-h-[58px]">
              <p className="flex min-w-0 items-center gap-3.5" role="status">
                {account.waiting ? (
                  "Finish signing in in the TeraBox window."
                ) : account.signedIn === null ? (
                  "Checking..."
                ) : account.signedIn ? (
                  <>
                    <CircleCheck size={20} className="flex-none text-[color:var(--cobalt)]" aria-hidden />
                    <span className="t-h2">Signed in</span>
                  </>
                ) : (
                  <span className="t-h2">Not signed in</span>
                )}
              </p>
              {account.signedIn ? (
                <button type="button" className="btn quiet" onClick={account.signOut}>Sign out</button>
              ) : (
                account.signedIn === false && (
                  <button type="button" className="btn primary" disabled={account.waiting} onClick={account.signIn}>
                    {account.waiting ? "Waiting" : "Sign in"}
                  </button>
                )
              )}
            </div>
            {account.error && <p className="sm mt-1 select-text break-words text-[color:var(--red)]" role="alert">{account.error}</p>}
          </section>
          <section>
            <h2 className="mb-2 font-semibold">Save to</h2>
            <button type="button" className="select flex items-center gap-3" onClick={browse} aria-label={`Save to ${saveFolder}. Choose another folder`}>
              <span className="min-w-0 flex-1 truncate" title={saveFolder}>{shortPath(saveFolder, [])}</span>
              <Folder size={20} className="flex-none" aria-hidden />
            </button>
          </section>
        </div>

        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className="mb-2 p-0 font-semibold">Files at the same time</legend>
          <Lanes one={one} />
          <div className="segment mt-[21px] !h-12 max-[999px]:mt-5">
            <button type="button" aria-pressed={one} onClick={() => onChange({ maxConcurrent: 1 })}>1</button>
            <button type="button" aria-pressed={!one} onClick={() => onChange({ maxConcurrent: 5 })}>Up to 5</button>
          </div>
        </fieldset>

        {limit("Speed limit, all files", "maxOverallDownloadLimitKbPerSec")}
        {limit("Speed limit, each file", "maxDownloadLimitKbPerSec")}
      </div>

      <p className={`flex-none select-text break-words px-[var(--pad)] pb-6 pt-4 max-[999px]:pt-0 ${error ? "text-[color:var(--red)]" : "t2"}`} role="status">
        {error ?? "Changes are saved right away."}
      </p>
    </div>
  );
}

// Heights read off the mockups: small bars around each of the five download slots.
const SMALL = {
  normal: [69, 82, 66, 61, 106, 98, 74, 69, 82, 66, 61, 106, 98, 74, 69, 82, 66, 61, 106, 98, 74, 69, 82, 66],
  compact: [48, 57, 46, 42, 74, 68, 52, 48, 57, 46, 42, 74, 68, 52, 48, 57, 46, 42],
};
const BIG = { normal: [121, 108, 129, 114, 124], compact: [84, 75, 89, 78, 85] };

/** A tiny shelf showing one or five files moving. */
function Lanes({ one }: { one: boolean }) {
  const size = useCompact() ? "compact" : "normal";
  const small = SMALL[size];
  const group = small.length === 24 ? [4, 4, 4, 4, 4, 4] : [3, 3, 3, 3, 3, 3];
  const bars: { w: number; h: number; tone: string }[] = [];
  let at = 0;
  group.forEach((count, g) => {
    for (const h of small.slice(at, at + count)) bars.push({ w: 8, h, tone: g < 2 ? "var(--cobalt)" : "var(--line)" });
    at += count;
    if (g === 5) return;
    const moving = !one || g === 0;
    bars.push({ w: size === "normal" ? 46 : 30, h: BIG[size][g], tone: moving ? "var(--sun)" : "var(--line)" });
  });
  return (
    <div
      aria-hidden
      className="flex items-end gap-[3px] overflow-hidden border-0 border-b-2 border-solid border-[color:var(--ink)]"
      style={{ height: size === "normal" ? 131 : 91 }}
    >
      {bars.map((bar, i) => (
        <i key={i} className="min-w-0" style={{ flex: `${bar.w} 0 0`, height: bar.h, background: bar.tone }} />
      ))}
    </div>
  );
}

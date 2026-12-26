import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { CircleAlert, Expand, Pause, Play, RotateCw, Shrink, Volume2, VolumeX } from "lucide-react";
import { Thumb } from "./media";
import { SignInDialog } from "./sign-in-dialog";
import { setFullscreen, type Player } from "./use-player";
import type { StreamErrorCode, TeraboxFileInfo } from "../lib/types";

export function clock(seconds: number) {
  const all = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(all / 3600);
  const m = Math.floor(all / 60) % 60;
  const s = String(all % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** The video box once it has opened, following the shape of the video. */
export function openBox(ratio: number, compact: boolean): CSSProperties {
  const [maxW, maxH] = compact ? [496, 279] : [728, 410];
  const tall = compact ? 316 : 430;
  const height = ratio < 1 ? tall : Math.min(maxH, maxW / ratio);
  return { width: Math.round(ratio < 1 ? height * ratio : Math.min(maxW, height * ratio)), height: Math.round(height), maxWidth: "calc(100% - 24px)", maxHeight: "100%" };
}

export function useFullscreen(player: Player) {
  const [full, setFull] = useState(false);
  const [idle, setIdle] = useState(false);
  const swallow = useRef(false);
  useEffect(() => {
    const change = () => setFull(!!document.fullscreenElement && document.fullscreenElement === player.stage.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);

  // Controls hide only in full screen, after 3 quiet seconds of playing.
  const calm = full && !player.paused && !player.ended && !player.stalled;
  useEffect(() => {
    setIdle(false);
    if (!calm) return;
    let timer = 0;
    const hide = () => {
      const bar = player.stage.current?.querySelector(".player-foot");
      if (bar?.matches(":hover") || bar?.querySelector(":focus-visible")) timer = window.setTimeout(hide, 3000);
      else setIdle(true);
    };
    const wake = () => {
      clearTimeout(timer);
      setIdle(false);
      timer = window.setTimeout(hide, 3000);
    };
    wake();
    const events = ["mousemove", "mousedown", "keydown"] as const;
    events.forEach((name) => window.addEventListener(name, wake, true));
    return () => {
      clearTimeout(timer);
      events.forEach((name) => window.removeEventListener(name, wake, true));
    };
  }, [calm]);

  return {
    full,
    idle,
    // The first click while the controls are hidden only brings them back.
    onPointerDownCapture: () => {
      swallow.current = idle;
    },
    onClickCapture: (e: MouseEvent) => {
      if (!swallow.current) return;
      swallow.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}

const PLATES: Record<string, { title: string; text: string; button?: "retry" | "link" | "password" }> = {
  unsupported_format: { title: "This video can't play here", text: "Download it to watch it in another app." },
  network: { title: "Trauso could not reach TeraBox", text: "Check your internet, then try again.", button: "retry" },
  expired: { title: "This link has expired", text: "Ask for a new link and paste it here.", button: "link" },
  invalid_url: { title: "TeraBox cannot find this video", text: "Ask for a new link and paste it here.", button: "link" },
  password_required: { title: "This link needs its password", text: "Open the link again and enter it.", button: "password" },
};
PLATES.no_range = PLATES.unsupported_format;
PLATES.wrong_password = PLATES.password_required;

/** How the column's Download looks next to each state. */
export function downloadStyle(player: Player) {
  const code: StreamErrorCode | null = player.phase === "error" ? player.code : null;
  return {
    primary: (player.phase === "waiting" && player.long) || code === "unsupported_format" || code === "no_range",
    disabled: code === "expired" || code === "invalid_url" || code === "password_required" || code === "wrong_password",
  };
}

function Seconds({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  return <>{clock((now - since) / 1000)}</>;
}

function Loading({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.floor((now - since) / 1000);
  return (
    <p className="player-chip num">
      Loading{seconds >= 5 && <span aria-hidden>, {seconds} s</span>}
    </p>
  );
}

function BigButton({ label, again, quiet, onClick }: { label: string; again?: boolean; quiet?: boolean; onClick: () => void }) {
  const Icon = again ? RotateCw : Play;
  return (
    <button
      type="button"
      className="big-play primary"
      // After the end the bar's button carries the name and the focus.
      {...(quiet ? { tabIndex: -1, "aria-hidden": true } : { "aria-label": label, "data-focus": "play" })}
      onClick={onClick}
    >
      <Icon size={30} fill={again ? "none" : "currentColor"} aria-hidden />
      <span className="t-title">{again ? "Play again" : "Play"}</span>
    </button>
  );
}

export function PlayerPicture({ player, file }: { player: Player; file: TeraboxFileInfo }) {
  const { phase, stream, code } = player;
  const open = phase === "open";
  const plate = phase === "error" ? PLATES[code!] ?? PLATES.network : null;
  return (
    <>
      {!open && (
        <span className="absolute inset-0" onClick={phase === "ready" ? player.play : undefined} style={phase === "ready" ? { cursor: "pointer" } : undefined}>
          <Thumb key={file.fs_id} file={file} on={phase === "ready"} className="absolute inset-0 !absolute" iconSize={64} />
        </span>
      )}
      {stream && (
        <video
          ref={player.video}
          {...player.events}
          className={`absolute inset-0 h-full w-full object-contain ${open ? "" : "invisible"}`}
          playsInline
          preload="auto"
          onClick={player.toggle}
        />
      )}
      {phase === "ready" && <BigButton label={`Play ${file.name}`} onClick={player.play} />}
      {open && player.ended && <BigButton label="Play again" again quiet onClick={player.play} />}
      {open && !!player.stalled && <Loading since={player.stalled} />}
      {phase === "waiting" && (
        <div className="player-plate w-[400px]">
          <p aria-hidden className="player-clock"><Seconds since={player.since} /></p>
          <p className="t-h2 mt-2">{player.long ? "Still getting it ready" : "Getting the video ready"}</p>
          <div className="mt-1 flex items-center justify-between gap-3">
            <p className="t2">{player.long ? "Trauso tries for 5 minutes." : "Can take a few minutes."}</p>
            <button type="button" className="btn secondary" data-focus="cancel" onClick={player.close}>Cancel</button>
          </div>
        </div>
      )}
      {plate && (
        <div role="alert" className="player-plate flex w-[440px] gap-2.5">
          <CircleAlert size={22} className="mt-1 flex-none text-[color:var(--red)]" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="t-num [text-wrap:balance]">{plate.title}</p>
            <p className="t2 mt-2">{plate.text}</p>
            {plate.button && (
              <button
                type="button"
                className="btn primary mt-4"
                data-focus="plate"
                onClick={plate.button === "retry" ? player.play : plate.button === "link" ? player.newLink : player.password}
              >
                {plate.button === "retry" ? "Try again" : plate.button === "link" ? "Paste a new link" : "Enter password"}
              </button>
            )}
          </div>
        </div>
      )}
      {player.needLogin && (
        <SignInDialog
          title="Sign in to TeraBox to play this video"
          note={player.account.waiting ? "The video then starts by itself." : "Only needed once, on TeraBox's own page. The video then starts by itself."}
          picture={file.thumb}
          account={player.account}
          onDismiss={player.dismissLogin}
        />
      )}
      <span className="sr-only" aria-live="polite">
        {phase === "waiting" ? (player.long ? "Still getting it ready" : "Getting the video ready") : open && player.stalled ? "Loading" : ""}
      </span>
    </>
  );
}

/** Position of a point of the timeline: the handle's centre runs from 14px to 6px off the right end. */
const at = (part: number) => `calc(14px + ${part} * (100% - 20px))`;

export function PlayerBar({ player, full, onDownload }: { player: Player; full: boolean; onDownload: () => void }) {
  const { time, duration, buffered, paused, ended, stalled, volume, muted } = player;
  const [hover, setHover] = useState<number | null>(null);
  const part = (seconds: number) => (duration ? Math.min(1, seconds / duration) : 0);
  const level = muted ? 0 : volume;
  const Toggle = ended ? RotateCw : paused ? Play : Pause;
  const toggleName = ended ? "Play again" : paused ? "Play" : "Pause";
  const fullName = full ? "Exit full screen" : "Full screen";

  // Grid order on screen differs from this order, which is the Tab order.
  return (
    <div className="player-foot">
      <button type="button" className="ib col-start-1 row-start-2" data-focus="toggle" aria-label={toggleName} title={toggleName} onClick={player.toggle}>
        <Toggle size={22} fill={ended ? "none" : "currentColor"} strokeWidth={ended ? 2 : 1} aria-hidden />
      </button>
      <p className="num col-start-2 row-start-2 flex items-baseline gap-1.5 whitespace-nowrap">
        <span className="t-num">{clock(time)}</span>
        <span className="t2">of {clock(duration)}</span>
      </p>
      <div className="relative col-span-full row-start-1 bg-[var(--ink)]">
        <span className="absolute inset-y-0 left-0 bg-[var(--edge)]" style={{ width: at(part(buffered)) }} />
        <span className="absolute inset-y-0 left-0 bg-[var(--sun)]" style={{ width: at(part(time)) }} />
        <input
          type="range"
          className="seek"
          aria-label="Position"
          aria-valuetext={`${clock(time)} of ${clock(duration)}`}
          min={0}
          max={duration || 0}
          step="any"
          value={time}
          onChange={(e) => player.seek(Number(e.target.value))}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setHover(Math.min(1, Math.max(0, (e.clientX - box.left - 6) / (box.width - 12))));
          }}
          onPointerLeave={() => setHover(null)}
        />
        <span aria-hidden className={`knob ${stalled ? "hollow" : ""}`} style={{ left: at(part(time)) }} />
        {hover !== null && (
          <span aria-hidden className="seek-tip num" style={{ left: `clamp(32px, ${at(hover)}, calc(100% - 32px))` }}>{clock(hover * duration)}</span>
        )}
      </div>
      {full && (
        <button type="button" className="btn secondary col-start-4 row-start-2 mr-2" onClick={onDownload}>Download</button>
      )}
      <button type="button" className="ib col-start-5 row-start-2" aria-label={muted ? "Unmute" : "Mute"} title={muted ? "Unmute" : "Mute"} onClick={player.toggleMute}>
        {level === 0 ? <VolumeX size={20} aria-hidden /> : <Volume2 size={20} aria-hidden />}
      </button>
      <div className="relative col-start-6 row-start-2 h-11 w-[77px]">
        <span aria-hidden className="absolute inset-x-0 bottom-[9px] flex items-end gap-[3px]">
          {Array.from({ length: 10 }, (_, i) => {
            const on = i < Math.round(level * 10);
            return <i key={i} className="w-[5px]" style={{ height: on ? 8 + i * 2 : 4, background: on ? "var(--cobalt)" : "var(--edge)" }} />;
          })}
        </span>
        <input
          type="range"
          className="volume"
          aria-label="Volume"
          aria-valuetext={`${Math.round(level * 100)}%`}
          min={0}
          max={1}
          step={0.1}
          value={level}
          onChange={(e) => player.setSound(Number(e.target.value), false)}
        />
      </div>
      <button type="button" className="ib col-start-7 row-start-2" aria-label={fullName} title={fullName} onClick={() => setFullscreen(player.stage.current, !full)}>
        {full ? <Shrink size={20} aria-hidden /> : <Expand size={20} aria-hidden />}
      </button>
    </div>
  );
}

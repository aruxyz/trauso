import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { CircleAlert, Expand, Pause, Play, RotateCw, Shrink, Volume2, VolumeX } from "lucide-react";
import { errorCopy, type ErrorAction } from "./errors";
import { Picture } from "./media";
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

export function useFullscreen(player: Player) {
  const [full, setFull] = useState(false);
  const [idle, setIdle] = useState(false);
  const swallow = useRef(false);
  useEffect(() => {
    const change = () => {
      const stage = player.stage.current;
      setFull(!!document.fullscreenElement && document.fullscreenElement === stage);
      // Keys keep working: focus never falls out of the player on the way in or out.
      requestAnimationFrame(() => {
        if (!stage?.isConnected || stage.contains(document.activeElement)) return;
        (stage.querySelector<HTMLElement>('[data-focus="fullscreen"]') ?? stage).focus({ preventScroll: true });
      });
    };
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
      const bar = player.stage.current?.querySelector(".ctl");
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

/** How the header's Download looks next to each state. */
export function downloadStyle(player: Player) {
  const code: StreamErrorCode | null = player.phase === "error" ? player.code : null;
  return {
    primary: !player.needLogin && player.phase !== "error",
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

/** Inside a share the link already worked, so TeraBox refusing the address is about the file. */
const MISSING = { title: "TeraBox can't find this video", body: "Paste the link again to get a fresh list.", action: "link" as const };

const BUTTON: Record<ErrorAction, string> = { retry: "Try again", link: "Get files", password: "Enter password", download: "Download" };

export function PlayerPicture({ player, file, onAction }: { player: Player; file: TeraboxFileInfo; onAction: (action: ErrorAction) => void }) {
  const { phase, stream, code } = player;
  const open = phase === "open";
  const plate = phase === "error" ? (code === "invalid_url" ? MISSING : errorCopy(code)) : null;
  return (
    <>
      {!open && <Picture key={file.fs_id} file={file} className="media" lazy={false} />}
      {stream && (
        <video
          ref={player.video}
          {...player.events}
          className={`media pick ${open ? "" : "invisible"}`}
          playsInline
          preload="auto"
          onClick={player.toggle}
        />
      )}
      {phase === "ready" && (
        <button type="button" className="bigplay" aria-label={`Play ${file.name}`} data-focus="play" onClick={player.play}>
          <Play aria-hidden />
        </button>
      )}
      {open && player.ended && (
        // The bar's button carries the name and the focus.
        <button type="button" className="bigplay" aria-hidden tabIndex={-1} onClick={player.play}>
          <RotateCw aria-hidden style={{ fill: "none", marginLeft: 0 }} />
        </button>
      )}
      {open && !!player.stalled && (
        <p className="chip flex items-center gap-2">
          <span className="spin" />
          Loading
        </p>
      )}
      {phase === "waiting" && (
        <div className="plate">
          <span className="spin mt-0.5" />
          <div className="min-w-0">
            <h2>{player.long ? "Still getting it ready" : "Getting the video ready"}</h2>
            <p className="t2">
              {player.long ? "Trauso tries for 5 minutes. " : "This can take a few minutes. "}
              <span aria-hidden><Seconds since={player.since} /></span>
            </p>
            <button type="button" className="btn s" data-focus="cancel" onClick={player.close}>Cancel</button>
          </div>
        </div>
      )}
      {plate && (
        <div role="alert" className="plate">
          <CircleAlert size={22} className="red flex-none" aria-hidden />
          <div className="min-w-0">
            <h2>{plate.title}</h2>
            <p className="t2">{plate.body}</p>
            <button
              type="button"
              className="btn p"
              data-focus="plate"
              onClick={() => (plate.action === "retry" ? player.play() : onAction(plate.action!))}
            >
              {BUTTON[plate.action!]}
            </button>
          </div>
        </div>
      )}
      {player.needLogin && (
        <SignInDialog
          title="Sign in to TeraBox to play this video"
          note={player.account.waiting ? "The video then starts by itself." : "You only do this once, on TeraBox's own page. The video then starts by itself."}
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

const percent = (part: number) => `${Math.round(Math.min(1, Math.max(0, part)) * 1000) / 10}%`;

export function PlayerBar({ player, full, onDownload }: { player: Player; full: boolean; onDownload: () => void }) {
  const { time, duration, buffered, paused, ended, volume, muted } = player;
  const [hover, setHover] = useState<number | null>(null);
  const level = muted ? 0 : volume;
  const Toggle = ended ? RotateCw : paused ? Play : Pause;
  const toggleName = ended ? "Play again" : paused ? "Play" : "Pause";
  const fullName = full ? "Exit full screen" : "Full screen";

  return (
    <div className="ctl">
      <button type="button" className="ib" data-focus="toggle" aria-label={toggleName} title={toggleName} onClick={player.toggle}>
        <Toggle size={20} aria-hidden />
      </button>
      <span className="time">{clock(time)} / {clock(duration)}</span>
      <div className="seekbox">
        <input
          type="range"
          className="seek"
          aria-label="Position"
          aria-valuetext={`${clock(time)} of ${clock(duration)}`}
          min={0}
          max={duration || 0}
          step="any"
          value={time}
          style={{ "--v": percent(duration ? time / duration : 0), "--b": percent(duration ? Math.max(time, buffered) / duration : 0) } as CSSProperties}
          onChange={(e) => player.seek(Number(e.target.value))}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setHover(Math.min(1, Math.max(0, (e.clientX - box.left - 8) / (box.width - 16))));
          }}
          onPointerLeave={() => setHover(null)}
        />
        {hover !== null && (
          <span aria-hidden className="seektip" style={{ left: `clamp(32px, ${percent(hover)}, calc(100% - 32px))` }}>{clock(hover * duration)}</span>
        )}
      </div>
      <button type="button" className="ib" aria-label={muted ? "Unmute" : "Mute"} title={muted ? "Unmute" : "Mute"} onClick={player.toggleMute}>
        {level === 0 ? <VolumeX size={20} aria-hidden /> : <Volume2 size={20} aria-hidden />}
      </button>
      <input
        type="range"
        className="volume"
        aria-label="Volume"
        aria-valuetext={`${Math.round(level * 100)}%`}
        min={0}
        max={1}
        step={0.1}
        value={level}
        style={{ "--v": percent(level), "--b": percent(level) } as CSSProperties}
        onChange={(e) => player.setSound(Number(e.target.value), false)}
      />
      {full && <button type="button" className="btn s" onClick={onDownload}>Download</button>}
      <button type="button" className="ib" data-focus="fullscreen" aria-label={fullName} title={fullName} onClick={() => setFullscreen(player.stage.current, !full)}>
        {full ? <Shrink size={20} aria-hidden /> : <Expand size={20} aria-hidden />}
      </button>
    </div>
  );
}

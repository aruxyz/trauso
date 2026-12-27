import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { PlayerContext } from "./player-context";
import { prepareStream, releaseStream, streamError } from "../lib/api";
import type { StreamErrorCode, TeraboxFileInfo } from "../lib/types";

export type Phase = "ready" | "waiting" | "open" | "error";

export interface PlayerState {
  /** File and share the rest of the state belongs to. */
  key: string;
  phase: Phase;
  code: StreamErrorCode | null;
  stream: { id: string; url: string } | null;
  /** When Play was pressed, for the waiting clock. */
  since: number;
  long: boolean;
  needLogin: boolean;
  paused: boolean;
  ended: boolean;
  stalled: number | null;
  time: number;
  duration: number;
  buffered: number;
  ratio: number;
}

const initial = (key: string): PlayerState => ({
  key, phase: "ready", code: null, stream: null, since: 0, long: false, needLogin: false,
  paused: true, ended: false, stalled: null, time: 0, duration: 0, buffered: 0, ratio: 16 / 9,
});

// Kept while the app is open.
const sound = { volume: 1, muted: false };

const PLAYABLE = /\.(mp4|m4v|mov|webm|mkv)$/i;

/** The one place that talks to full screen, so it can be swapped for a window call. */
export function setFullscreen(element: HTMLElement | null, on: boolean) {
  if (on) element?.requestFullscreen().catch((e) => console.error("Full screen refused:", e));
  else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

export function usePlayer(file: TeraboxFileInfo | undefined) {
  const env = useContext(PlayerContext)!;
  const { params, account } = env;
  const key = `${file?.fs_id}|${params.sign}|${params.timestamp}`;
  const [state, setState] = useState<PlayerState>(() => initial(key));
  const s = state.key === key ? state : initial(key);
  const set = useCallback((changes: Partial<PlayerState>) => setState((old) => (old.key === key ? { ...old, ...changes } : { ...initial(key), ...changes })), [key]);

  const video = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  /** Every new attempt, cancel and close outdates the answers still on their way. */
  const attempt = useRef(0);
  const streamId = useRef<string | null>(null);
  const resumeAt = useRef(0);
  const retried = useRef(false);
  /** False once the viewer pauses, so a recovered stream stays paused. */
  const wants = useRef(true);
  /** Seconds really played since the last recovery, and the last position seen. */
  const played = useRef(0);
  const seen = useRef(0);
  const focusNext = useRef<string | null>(null);
  const [volume, setVolumeState] = useState(sound.volume);
  const [muted, setMutedState] = useState(sound.muted);

  /** Focus follows the player only when it has not been moved elsewhere. */
  const claim = (target: string) => {
    const active = document.activeElement;
    if (!active || active === document.body || stage.current?.contains(active)) focusNext.current = target;
  };
  useEffect(() => {
    if (!focusNext.current) return;
    const target = document.querySelector<HTMLElement>(`[data-focus="${focusNext.current}"]`);
    if (!target) return;
    focusNext.current = null;
    target.focus({ preventScroll: true });
  });

  const release = () => {
    const id = streamId.current;
    streamId.current = null;
    if (id) releaseStream(id).catch((e) => console.error("Could not release the stream:", e));
  };
  const unload = () => {
    const element = video.current;
    if (!element) return;
    element.pause();
    element.removeAttribute("src");
    element.load();
  };
  const drop = () => {
    attempt.current++;
    unload();
    release();
  };

  // Leaving the file, the folder or the share closes the player.
  useEffect(() => () => {
    drop();
    resumeAt.current = 0;
    focusNext.current = null;
    setState(initial(""));
  }, [key]);

  const close = () => {
    setFullscreen(stage.current, false);
    drop();
    resumeAt.current = 0;
    claim("play");
    setState(initial(key));
  };

  const fail = (code: StreamErrorCode) => {
    setFullscreen(stage.current, false);
    resumeAt.current = code === "network" || code === "busy" || code === "server_error" ? video.current?.currentTime || resumeAt.current : 0;
    drop();
    claim(code === "unsupported_format" || code === "no_range" ? "download" : "plate");
    setState({ ...initial(key), phase: "error", code });
  };

  const askLogin = () => {
    setFullscreen(stage.current, false);
    drop();
    setState({ ...initial(key), needLogin: true });
  };

  const fetchStream = async () => {
    const mine = ++attempt.current;
    let result;
    try {
      result = await prepareStream({ ...params, fs_id: file!.fs_id }, file!.name);
    } catch (e) {
      console.error("prepare_stream failed:", e);
      result = { ok: false, error_code: "network" as const };
    }
    // A late answer is never shown, and its stream is let go.
    if (mine !== attempt.current) {
      if (result.stream_id) releaseStream(result.stream_id).catch(() => {});
      return;
    }
    if (!result.ok || !result.url || !result.stream_id) {
      if (result.stream_id) releaseStream(result.stream_id).catch(() => {});
      if (result.error_code === "login_required") askLogin();
      else fail(result.error_code || "network");
      return;
    }
    streamId.current = result.stream_id;
    set({ stream: { id: result.stream_id, url: result.url } });
  };

  const prepare = () => {
    retried.current = false;
    wants.current = true;
    played.current = 0;
    set({ phase: "waiting", code: null, stream: null, since: Date.now(), long: false, needLogin: false });
    focusNext.current = "cancel";
    fetchStream();
  };

  const play = () => {
    const element = video.current;
    wants.current = true;
    if (s.phase === "open") {
      element?.play().catch(() => set({ paused: true }));
      return;
    }
    if (!PLAYABLE.test(file!.name)) return fail("unsupported_format");
    if (account.signedIn === false) return set({ needLogin: true });
    prepare();
  };
  const toggle = () => {
    if (s.phase !== "open") return play();
    if (video.current?.paused) play();
    else {
      wants.current = false;
      video.current?.pause();
    }
  };

  const signInsAtOpen = useRef(account.signIns);
  if (!s.needLogin) signInsAtOpen.current = account.signIns;
  useEffect(() => {
    if (s.needLogin && account.signIns !== signInsAtOpen.current) prepare();
  }, [account.signIns]);

  // Signing out drops every stream in the backend.
  const wasSignedIn = useRef(account.signedIn);
  useEffect(() => {
    if (wasSignedIn.current && account.signedIn === false && s.phase !== "ready") close();
    wasSignedIn.current = account.signedIn;
  }, [account.signedIn]);

  // A new link closes the player as soon as it is being read.
  useEffect(() => {
    if (env.reading && s.phase !== "ready") close();
  }, [env.reading]);

  useEffect(() => {
    if (env.away) video.current?.pause();
  }, [env.away]);

  useEffect(() => {
    if (s.phase !== "waiting") return;
    const timer = setTimeout(() => set({ long: true }), Math.max(0, s.since + 60000 - Date.now()));
    return () => clearTimeout(timer);
  }, [s.phase, s.since]);

  const stallTimer = useRef<number>();
  const stall = (on: boolean) => {
    clearTimeout(stallTimer.current);
    if (!on) {
      if (s.stalled) set({ stalled: null });
      return;
    }
    const since = Date.now();
    stallTimer.current = window.setTimeout(() => set({ stalled: since }), 500);
  };
  useEffect(() => () => clearTimeout(stallTimer.current), [key]);

  const bufferedEnd = (element: HTMLVideoElement) => {
    const ranges = element.buffered;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= element.currentTime + 0.5 && element.currentTime <= ranges.end(i)) return ranges.end(i);
    }
    return element.currentTime;
  };

  const progress = () => {
    const element = video.current;
    if (!element || s.phase !== "open") return;
    const step = element.currentTime - seen.current;
    seen.current = element.currentTime;
    // Ten seconds of real playback earn the automatic retry back.
    if (!element.paused && step > 0 && step < 1) played.current += step;
    if (retried.current && played.current >= 10) retried.current = false;
    set({ time: element.currentTime, buffered: bufferedEnd(element), ended: element.ended });
  };

  const recover = async () => {
    const element = video.current;
    const id = streamId.current;
    if (!element?.getAttribute("src") || !id) return;
    streamId.current = null;
    const mine = attempt.current;
    const at = element.currentTime || resumeAt.current;
    let problem = null;
    try {
      // Asked before the release, which would forget the reason.
      problem = await streamError(id);
    } catch (e) {
      console.error("stream_error failed:", e);
      problem = { error_code: "network" as const };
    }
    releaseStream(id).catch((e) => console.error("Could not release the stream:", e));
    if (mine !== attempt.current) return;
    if (!problem) return fail("unsupported_format");
    if (problem.error_code === "login_required") return askLogin();
    // A dropped connection during playback gets one quiet second link.
    if (problem.error_code !== "network" || s.phase !== "open" || retried.current) return fail(problem.error_code);
    retried.current = true;
    played.current = 0;
    resumeAt.current = at;
    // The last picture stays while the second link is fetched.
    set({ stalled: Date.now() });
    fetchStream();
  };

  const events = {
    onLoadedMetadata: () => {
      const element = video.current!;
      element.volume = sound.volume;
      element.muted = sound.muted;
      if (resumeAt.current) element.currentTime = resumeAt.current;
      seen.current = resumeAt.current;
      // A second link for a playing video leaves the focus where it is.
      if (s.phase !== "open") claim("toggle");
      set({
        phase: "open", time: resumeAt.current, duration: element.duration, paused: true, ended: false, stalled: null,
        ratio: element.videoWidth && element.videoHeight ? element.videoWidth / element.videoHeight : 16 / 9,
      });
      if (wants.current && !document.hidden && !env.away) element.play().catch(() => set({ paused: true }));
    },
    onPlay: () => {
      wants.current = true;
      set({ paused: false, ended: false });
    },
    onPause: () => {
      const element = video.current;
      // Media keys and the system pause count too; an error or the end does not.
      if (element?.getAttribute("src") && !element.error && !element.ended && streamId.current) wants.current = false;
      stall(false);
      set({ paused: true });
    },
    onEnded: () => {
      stall(false);
      set({ paused: true, ended: true, time: video.current!.duration });
    },
    onTimeUpdate: progress,
    onProgress: progress,
    onSeeking: progress,
    onWaiting: () => s.phase === "open" && stall(true),
    onPlaying: () => stall(false),
    onCanPlay: () => stall(false),
    onError: recover,
  };

  // The source is set by hand, so the same address can be loaded a second time.
  useEffect(() => {
    const element = video.current;
    if (!element || !s.stream) return;
    element.src = s.stream.url;
    element.load();
    // A removed video would otherwise go on downloading.
    return () => {
      element.pause();
      element.removeAttribute("src");
      element.load();
    };
  }, [s.stream]);

  const seek = (to: number) => {
    const element = video.current;
    if (!element || s.phase !== "open") return;
    element.currentTime = Math.min(Math.max(0, to), element.duration || 0);
    set({ time: element.currentTime, ended: false });
  };

  const setSound = (nextVolume: number, nextMuted: boolean) => {
    sound.volume = Math.round(Math.min(1, Math.max(0, nextVolume)) * 100) / 100;
    sound.muted = nextMuted;
    setVolumeState(sound.volume);
    setMutedState(sound.muted);
    if (video.current) {
      video.current.volume = sound.volume;
      video.current.muted = sound.muted;
    }
  };

  return {
    ...s,
    video,
    stage,
    events,
    volume,
    muted,
    play,
    toggle,
    close,
    seek,
    setSound,
    seekBy: (step: number) => seek((video.current?.currentTime ?? 0) + step),
    volumeBy: (step: number) => setSound((muted ? 0 : volume) + step, false),
    toggleMute: () => setSound(volume || 1, !muted && volume > 0),
    dismissLogin: () => {
      focusNext.current = "play";
      set({ needLogin: false });
    },
    password: env.onPassword,
    account,
  };
}

export type Player = ReturnType<typeof usePlayer>;

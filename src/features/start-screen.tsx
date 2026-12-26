import { useEffect, useState, type ReactNode } from "react";
import { CircleAlert, Eye, EyeOff, Lock, Settings } from "lucide-react";
import { LinkField } from "./link-field";
import { useCompact } from "./shelf";
import type { ShareErrorCode } from "../lib/types";

export interface ShareProblem {
  code?: ShareErrorCode | null;
  message: string;
}

interface StartScreenProps {
  url: string;
  onUrlChange: (url: string) => void;
  onRead: (password?: string) => void;
  onCancel: () => void;
  onSettings: () => void;
  onSignIn: () => void;
  signingIn: boolean;
  signInError: string | null;
  reading: boolean;
  problem: ShareProblem | null;
}

const PROBLEMS: Partial<Record<ShareErrorCode, [string, string]>> = {
  expired: ["TeraBox says this link has expired.", "Ask for a new link and paste it here."],
  invalid_url: ["That does not look like a TeraBox link.", "Copy the whole link and paste it here."],
  network: ["Trauso could not reach TeraBox.", "Check your internet, then try again."],
};

export function StartScreen(props: StartScreenProps) {
  const { url, reading, problem } = props;
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const login = !reading && problem?.code === "login_required";
  const wrong = problem?.code === "wrong_password";
  const needsPassword = !reading && (wrong || problem?.code === "password_required");
  const failed = !reading && !!problem && !login && !needsPassword;

  useEffect(() => {
    if (problem?.code === "wrong_password") setPassword("");
  }, [problem]);

  // Without this the password and sign-in states have no way back to the link.
  const another = (className: string) => (
    <button
      type="button"
      className={`btn ${className}`}
      onClick={() => {
        setPassword("");
        props.onUrlChange("");
      }}
    >
      Use another link
    </button>
  );

  let title = "Paste a TeraBox link";
  let below: ReactNode = null;
  if (reading) {
    title = "Reading the link";
    below = <p className="t2" role="status">This can take a few seconds</p>;
  } else if (needsPassword) {
    title = "This link has a password";
    below = (
      <>
        {wrong && (
          <p role="alert" className="flex items-center gap-2.5 font-semibold text-[color:var(--red)]">
            <CircleAlert size={20} className="flex-none" aria-hidden />
            That password did not work.
          </p>
        )}
        {another("quiet")}
      </>
    );
  } else if (login) {
    title = "Sign in to open it";
    below = (
      <>
        <div role="alert">
          <p className="font-semibold">TeraBox asks for a sign-in for this link.</p>
          <p className="t2">Sign in once, then Trauso reads it again.</p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          {another("secondary")}
          <button type="button" className="btn primary" autoFocus disabled={props.signingIn} onClick={props.onSignIn}>
            {props.signingIn ? "Waiting" : "Sign in"}
          </button>
        </div>
        {props.signInError && (
          <p role="alert" className="select-text break-words text-[color:var(--red)]">{props.signInError}</p>
        )}
      </>
    );
  } else if (problem) {
    const [head, advice] = (problem.code && PROBLEMS[problem.code]) || ["Trauso could not read this link.", problem.message];
    below = (
      <div role="alert" className="flex max-w-full gap-2.5 text-left">
        <CircleAlert size={20} className="flex-none text-[color:var(--red)]" aria-hidden />
        <div className="min-w-0">
          <p className="font-semibold text-[color:var(--red)]">{head}</p>
          <p className="t2 select-text break-words">{advice}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      <Valley />
      <div className="absolute inset-0 overflow-y-auto">
        <div className="flex flex-col items-center gap-[22px] px-5 pb-6 pt-[160px] text-center max-[999px]:pt-[114px] [@media(max-height:659px)]:pt-[114px]">
          <h1 className="t-start max-w-full">{title}</h1>
          {needsPassword ? (
            <form
              className={`field ink w-[560px] max-w-full flex-none text-left ${wrong ? "bad" : ""}`}
              onSubmit={(e) => {
                e.preventDefault();
                if (password) props.onRead(password);
              }}
            >
              <Lock size={20} className="t2 flex-none" aria-hidden />
              <input
                aria-label="Password"
                aria-invalid={wrong || undefined}
                placeholder="Password"
                type={shown ? "text" : "password"}
                value={password}
                autoFocus
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="ib"
                aria-label={shown ? "Hide password" : "Show password"}
                title={shown ? "Hide password" : "Show password"}
                onClick={() => setShown(!shown)}
              >
                {shown ? <EyeOff size={20} aria-hidden /> : <Eye size={20} aria-hidden />}
              </button>
              <button type="submit" className="btn primary" disabled={!password}>Open</button>
            </form>
          ) : (
            !login && (
              <LinkField
                value={url}
                onChange={props.onUrlChange}
                onSubmit={() => props.onRead()}
                onCancel={props.onCancel}
                reading={reading}
                failed={failed}
                autoFocus
                placeholder="https://terabox.com/s/..."
                className="ink w-[560px] max-w-full flex-none text-left"
              />
            )
          )}
          {below}
        </div>
      </div>
      <button type="button" className="ib absolute right-[18px] top-3.5 max-[999px]:right-2.5" aria-label="Settings" title="Settings" onClick={props.onSettings}>
        <Settings size={20} aria-hidden />
      </button>
    </div>
  );
}

const TONES = {
  i: "var(--ink)",
  c: "var(--cobalt)",
  p: "var(--cobalt-pressed)",
  s: "var(--sun)",
  k: "var(--sky)",
  l: "var(--line)",
};

// Width, height, tone: read off the mockups. Decoration only, no file behind any bar.
const bars = (list: string) =>
  list.split(" ").map((bar) => ({ w: parseInt(bar), h: Number(bar.split(/[a-z]/)[1]), tone: TONES[bar.replace(/\d/g, "") as keyof typeof TONES] }));

const NORMAL = bars(
  "15i630 27i540 17p433 25c360 17c324 19k335 32s271 32k209 25c189 16k116 35c108 17l126 27k96 23c107 28s86 29c93 21c65 36i83 21c98 29c99 32c80 22c85 18l57 30i81 23l59 29c94 26c101 34i87 35c97 29l127 23l82 32c93 25c161 27s213 28c296 18c305 21c344 19c345 23c445 34c494 21s572",
);
const COMPACT = bars(
  "11c498 16k462 20k364 26c254 26c141 23c95 19l70 24k76 13s84 16i59 12c86 21c83 22l63 13c52 21c49 20p73 26c70 23s55 21i74 13c41 21c79 19k86 18l89 21c72 16c66 22p72 21c68 21s67 24c80 24l103 25l90 19i72 22c164 26p289 13l319 11l350 19i451",
);

function Valley() {
  const list = useCompact() ? COMPACT : NORMAL;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 flex items-end gap-0.5 border-0 border-b-[3px] border-solid border-[color:var(--ink)]">
      {list.map((bar, i) => (
        <i key={i} className="min-w-0" style={{ flex: `${bar.w} 0 0`, height: bar.h, maxHeight: "100%", background: bar.tone }} />
      ))}
    </div>
  );
}

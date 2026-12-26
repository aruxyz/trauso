import { useEffect, useState } from "react";
import { Eye, EyeOff, Lock } from "lucide-react";
import { errorCopy } from "./errors";
import { LinkField } from "./link-field";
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
  onSignIn: () => void;
  signingIn: boolean;
  signInError: string | null;
  reading: boolean;
  problem: ShareProblem | null;
  /** Set when a share is still open behind this screen: leaves the new link and goes back to it. */
  onBack?: () => void;
}

export function StartScreen(props: StartScreenProps) {
  const { url, reading, problem } = props;
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const login = !reading && problem?.code === "login_required";
  const wrong = !reading && problem?.code === "wrong_password";
  const needsPassword = !reading && (wrong || problem?.code === "password_required");
  const copy = !reading && problem && !login && !needsPassword ? errorCopy(problem.code) : null;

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
        if (props.onBack) props.onBack();
        else props.onUrlChange("");
      }}
    >
      {props.onBack ? "Back to my files" : "Use another link"}
    </button>
  );

  if (login) {
    return (
      <div className="page">
        <div className="mid">
          <div className="state">
            <Lock aria-hidden />
            <h1>{props.signingIn ? "Finish signing in in the TeraBox window" : "Sign in to open this link"}</h1>
            <p className="t2">You only do this once, on TeraBox's own page.</p>
            <div className="go">
              {another("s")}
              <button type="button" className="btn p" autoFocus disabled={props.signingIn} onClick={props.onSignIn}>
                {props.signingIn ? "Waiting" : "Sign in"}
              </button>
            </div>
            {props.signInError && <p role="alert" className="red select-text break-words">{props.signInError}</p>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="mid">
        <div className="card hero">
          <svg className="logo" viewBox="0 0 20 20" aria-hidden>
            <rect width="20" height="20" rx="4.5" fill="var(--cobalt)" />
            <path d="M2 4h2v7H2zM5 4h2v4H5zM13 4h2v4h-2zM16 4h2v7h-2z" fill="#fff" />
            <rect x="8" y="4" width="4" height="12" rx="0.5" fill="var(--sun)" />
          </svg>
          <h1>{needsPassword ? "This link needs a password" : "Paste a TeraBox link"}</h1>
          {needsPassword ? (
            <form
              className={`field big ${wrong ? "bad" : ""}`}
              onSubmit={(e) => {
                e.preventDefault();
                if (password) props.onRead(password);
              }}
            >
              <Lock aria-hidden className="t2 flex-none" />
              <input
                aria-label="Password"
                aria-invalid={wrong || undefined}
                aria-describedby={wrong ? "link-message" : undefined}
                placeholder="Password"
                type={shown ? "text" : "password"}
                value={password}
                autoFocus
                onChange={(e) => setPassword(e.target.value)}
              />
              <button type="button" className="ib" aria-label={shown ? "Hide password" : "Show password"} title={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}>
                {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              </button>
              <button type="submit" className="btn p" disabled={!password}>Open</button>
            </form>
          ) : (
            <LinkField
              big
              value={url}
              onChange={props.onUrlChange}
              onSubmit={() => props.onRead()}
              onCancel={props.onCancel}
              reading={reading}
              failed={!!copy}
              retry={copy?.action === "retry"}
              autoFocus
              placeholder="https://terabox.com/s/..."
            />
          )}
          <div className="msg" id="link-message" role={copy || wrong ? "alert" : "status"}>
            {reading ? (
              <p className="t2 flex items-center justify-center gap-2"><span className="spin" />Reading the link. This can take a few seconds.</p>
            ) : needsPassword ? (
              <>
                {wrong && <p className="red font-semibold">Wrong password. Try again.</p>}
                {another("q")}
              </>
            ) : (
              copy && (
                <>
                  <p className="red font-semibold">{copy.title}</p>
                  <p className="t2 select-text">{copy.body}</p>
                </>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

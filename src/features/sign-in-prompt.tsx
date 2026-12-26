import type { TeraboxSession } from "./use-terabox-account";

interface SignInPromptProps {
  title: string;
  note: string;
  account: TeraboxSession;
  autoFocus?: boolean;
  onDismiss?: () => void;
}

/** Asks for the TeraBox sign-in right where the download was about to happen. */
export function SignInPrompt({ title, note, account, autoFocus, onDismiss }: SignInPromptProps) {
  return (
    <div className="flex min-h-16 flex-none items-center gap-3 border-0 border-t border-solid border-[color:var(--line)] bg-[var(--mist)] px-8 py-3">
      <div className="min-w-0 flex-1" role="status">
        <p className="font-semibold">{title}</p>
        <p className={`sm break-words ${account.error ? "text-[color:var(--red)]" : "t2"}`}>
          {account.error ?? (account.waiting ? "Finish signing in in the TeraBox window." : note)}
        </p>
      </div>
      {onDismiss && <button className="btn quiet" onClick={onDismiss}>Not now</button>}
      <button className="btn primary" autoFocus={autoFocus} disabled={account.waiting} onClick={account.signIn}>
        {account.waiting ? "Waiting" : "Sign in"}
      </button>
    </div>
  );
}

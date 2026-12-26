import { createPortal } from "react-dom";
import { hideImg } from "./shelf";
import { usePageDialog } from "./use-page-dialog";
import type { useTeraboxAccount } from "./use-terabox-account";

interface SignInDialogProps {
  title: string;
  note: string;
  account: ReturnType<typeof useTeraboxAccount>;
  onDismiss: () => void;
  /** Shown standing among the pale spines. */
  picture?: string | null;
}

// Heights of the pale spines, in percent. Decoration only.
const SPINES = [
  52, 66, 48, 72, 58, 44, 80, 62, 54, 70, 46, 60, 82, 50, 68, 56, 76, 42, 64, 58, 72, 48, 66, 54,
  78, 46, 60, 74, 52, 68, 44, 62, 56, 80, 50, 70, 46, 64, 58, 76, 48, 66, 54, 60,
];

export function SignInDialog({ title, note, account, onDismiss, picture }: SignInDialogProps) {
  const dialog = usePageDialog();
  const { waiting, error } = account;

  return createPortal(
    <>
      <div aria-hidden className="fixed inset-x-0 bottom-0 top-9 z-30 bg-[rgba(11,24,64,0.55)]" />
      <dialog
        ref={dialog}
        aria-modal="true"
        aria-labelledby="sign-in-title"
        aria-describedby="sign-in-note"
        className="sheet fixed inset-x-0 bottom-0 top-9 z-40 m-auto h-fit max-h-[calc(100%-68px)] w-[480px] overflow-y-auto rounded-2xl border-0 bg-white p-0 text-[color:var(--ink)]"
        onClose={onDismiss}
      >
        <div aria-hidden className="relative flex h-32 items-end gap-0.5 border-0 border-b-[3px] border-solid border-[color:var(--ink)] bg-[var(--sky)]">
          {SPINES.map((height, i) => (
            <i key={i} className="min-w-0 flex-1" style={{ height: `${height}%`, background: i % 3 ? "var(--line)" : "var(--white)" }} />
          ))}
          {picture && <img src={picture} alt="" referrerPolicy="no-referrer" onError={hideImg} className="absolute bottom-0 left-1/2 h-24 w-[170px] -translate-x-1/2 object-cover" />}
        </div>
        <div className="px-7 pb-6 pt-6">
          <h2 id="sign-in-title" className="t-title m-0 break-words [text-wrap:balance]">
            {waiting ? "Finish signing in in the TeraBox window" : title}
          </h2>
          <p id="sign-in-note" role="status" className={`mt-3 select-text break-words ${error ? "text-[color:var(--red)]" : "t2"}`}>
            {error ?? note}
          </p>
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button type="button" className="btn secondary" onClick={onDismiss}>Not now</button>
            <button type="button" className="btn primary" disabled={waiting} onClick={account.signIn}>
              {waiting ? "Waiting" : "Sign in"}
            </button>
          </div>
        </div>
      </dialog>
    </>,
    document.body,
  );
}

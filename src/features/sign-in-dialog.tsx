import { createPortal } from "react-dom";
import { usePageDialog } from "./use-page-dialog";
import type { useTeraboxAccount } from "./use-terabox-account";

interface SignInDialogProps {
  title: string;
  note: string;
  account: ReturnType<typeof useTeraboxAccount>;
  onDismiss: () => void;
}

export function SignInDialog({ title, note, account, onDismiss }: SignInDialogProps) {
  const dialog = usePageDialog();
  const { waiting, error } = account;

  return createPortal(
    <>
      <div aria-hidden className="fixed inset-x-0 bottom-0 top-9 z-30 bg-[rgba(11,24,64,0.5)]" />
      <dialog
        ref={dialog}
        aria-modal="true"
        aria-labelledby="sign-in-title"
        aria-describedby="sign-in-note"
        className="page fixed inset-x-0 bottom-0 top-9 z-40 m-auto h-fit max-h-[calc(100%-68px)] overflow-y-auto"
        onClose={onDismiss}
      >
        <h2 id="sign-in-title" className="m-0 break-words text-[20px] font-semibold leading-7 [text-wrap:balance]">
          {waiting ? "Finish signing in in the TeraBox window" : title}
        </h2>
        <p id="sign-in-note" role="status" className={`mt-2 select-text break-words ${error ? "red" : "t2"}`}>
          {error ?? note}
        </p>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn s" onClick={onDismiss}>Not now</button>
          <button type="button" className="btn p" disabled={waiting} onClick={account.signIn}>
            {waiting ? "Waiting" : "Sign in"}
          </button>
        </div>
      </dialog>
    </>,
    document.body,
  );
}

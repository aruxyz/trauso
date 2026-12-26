import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { teraboxAccount, teraboxLogin, teraboxLogout } from "../lib/api";
import type { TeraboxAccount } from "../lib/types";

/** The TeraBox session lives in the backend. The UI only ever learns whether there is one. */
export function useTeraboxAccount() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Goes up on every successful sign-in, also when one replaces an old session. */
  const [signIns, setSignIns] = useState(0);

  useEffect(() => {
    const unlisten = listen<TeraboxAccount>("terabox-account", ({ payload }) => {
      setSignedIn(payload.signed_in);
      setWaiting(false);
      if (payload.signed_in) setSignIns((n) => n + 1);
    });
    unlisten
      .then(() => teraboxAccount())
      .then((account) => setSignedIn((known) => known ?? account.signed_in))
      .catch((e) => console.error("Could not check the TeraBox account:", e));
    return () => {
      unlisten.then((stop) => stop()).catch(console.error);
    };
  }, []);

  const signIn = useCallback(async () => {
    setError(null);
    setWaiting(true);
    try {
      await teraboxLogin();
    } catch (e) {
      setWaiting(false);
      setError(`Could not open the sign-in window. ${String(e)}`);
    }
  }, []);

  const signOut = useCallback(async () => {
    setError(null);
    try {
      setSignedIn((await teraboxLogout()).signed_in);
      setWaiting(false);
    } catch (e) {
      setError(`Could not sign out. ${String(e)}`);
    }
  }, []);

  return { signedIn, waiting, error, signIns, signIn, signOut };
}

export type TeraboxSession = ReturnType<typeof useTeraboxAccount>;

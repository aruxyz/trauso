import { createContext } from "react";
import type { useTeraboxAccount } from "./use-terabox-account";
import type { DownloadParams } from "../lib/types";

export interface PlayerEnv {
  /** The same values a download of this share uses. */
  params: Omit<DownloadParams, "fs_id">;
  account: ReturnType<typeof useTeraboxAccount>;
  /** A new link is being read. */
  reading: boolean;
  /** Settings covers the page. */
  away: boolean;
  /** Opens the password screen again for the link on screen. */
  onPassword: () => void;
}

export const PlayerContext = createContext<PlayerEnv | null>(null);

import type { DownloadErrorKind, StreamErrorCode } from "../lib/types";

export type ErrorAction = "retry" | "link" | "password" | "download";

export interface ErrorCopy {
  title: string;
  body: string;
  action?: ErrorAction;
  /** The same reason on one line, for a row in Downloads. */
  row: string;
}

const OTHER: ErrorCopy = { title: "Couldn't open this link", body: "Wait a moment, then try again.", action: "retry", row: "Couldn't download this file. Try again." };

const UNPLAYABLE: ErrorCopy = { title: "This video can't play here", body: "Download it to watch it in another app.", action: "download", row: OTHER.row };

const PASSWORD: ErrorCopy = { title: "This link needs a password", body: "Open the link again and enter its password.", action: "password", row: "Open the link again and enter its password." };

const BUSY: ErrorCopy = { title: "TeraBox is busy right now", body: "Wait a few minutes, then try again.", action: "retry", row: "TeraBox is busy. Try again in a few minutes." };

const ERRORS: Partial<Record<StreamErrorCode, ErrorCopy>> = {
  expired: { title: "This link no longer works", body: "The files were deleted or the link expired. Ask for a new link.", action: "link", row: "Deleted or expired. Ask for a new link." },
  busy: BUSY,
  server_error: BUSY,
  too_large: { title: "This share is too big to open", body: "Ask the sender to split it into smaller links.", action: "link", row: "Too big for TeraBox to send." },
  network: { title: "Can't reach TeraBox", body: "Check your internet, then try again.", action: "retry", row: "Can't reach TeraBox. Check your internet." },
  invalid_url: { title: "That's not a TeraBox link", body: "Copy the whole link and paste it here.", action: "link", row: "TeraBox can't find this file." },
  verification: { title: "TeraBox asks for verification", body: "Finish it on the TeraBox site, then try again.", action: "retry", row: "TeraBox asks for verification. Finish it on the TeraBox site, then retry." },
  password_required: PASSWORD,
  wrong_password: PASSWORD,
  unsupported_format: UNPLAYABLE,
  no_range: UNPLAYABLE,
};

const DOWNLOAD_ERRORS: Record<DownloadErrorKind | "other", string> = {
  link_refused: "TeraBox kept refusing the download link. Try again later.",
  server_busy: "TeraBox is busy. Try again in a few minutes.",
  not_found: "TeraBox can't find this file. Try again or ask for a new link.",
  network: "The connection was lost. Check your internet, then try again.",
  disk_full: "Your disk is full. Free some space, then try again.",
  other: OTHER.row,
};

/** What a failed row says: the known reason, else the message that came with it. */
export const rowError = (code?: StreamErrorCode | null, message?: string, kind?: DownloadErrorKind | "other") =>
  (code && ERRORS[code]?.row) || (kind && DOWNLOAD_ERRORS[kind]) || message || OTHER.row;

export const errorCopy = (code?: StreamErrorCode | null): ErrorCopy => (code && ERRORS[code]) || OTHER;

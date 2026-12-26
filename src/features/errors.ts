import type { StreamErrorCode } from "../lib/types";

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

const ERRORS: Partial<Record<StreamErrorCode, ErrorCopy>> = {
  expired: { title: "This link no longer works", body: "The files were deleted or the link expired. Ask for a new link.", action: "link", row: "Deleted or expired. Ask for a new link." },
  busy: { title: "TeraBox is busy right now", body: "Wait a few minutes, then try again.", action: "retry", row: "TeraBox is busy. Try again in a few minutes." },
  too_large: { title: "This share is too big to open", body: "Ask the sender to split it into smaller links.", action: "link", row: "Too big for TeraBox to send." },
  network: { title: "Can't reach TeraBox", body: "Check your internet, then try again.", action: "retry", row: "Can't reach TeraBox. Check your internet." },
  invalid_url: { title: "That's not a TeraBox link", body: "Copy the whole link and paste it here.", action: "link", row: "TeraBox can't find this file." },
  password_required: PASSWORD,
  wrong_password: PASSWORD,
  unsupported_format: UNPLAYABLE,
  no_range: UNPLAYABLE,
};

/** What a failed row says: the known reason, else what the download engine reported. */
export const rowError = (code?: StreamErrorCode | null, message?: string) =>
  (code && ERRORS[code]?.row) || message || OTHER.row;

export const errorCopy = (code?: StreamErrorCode | null): ErrorCopy => (code && ERRORS[code]) || OTHER;

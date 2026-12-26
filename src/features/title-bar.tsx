import { getCurrentWindow } from "@tauri-apps/api/window";

const BUTTONS = [
  { name: "Minimize", path: "M1 6H11", run: () => getCurrentWindow().minimize() },
  { name: "Maximize", path: "M1.5 1.5H10.5V10.5H1.5Z", run: () => getCurrentWindow().toggleMaximize() },
  { name: "Close", path: "M1.5 1.5L10.5 10.5M10.5 1.5L1.5 10.5", run: () => getCurrentWindow().close() },
];

export function TitleBar() {
  return (
    <div data-tauri-drag-region className="flex h-9 flex-none items-center justify-between bg-white">
      <div className="pointer-events-none flex items-center gap-2 pl-3.5">
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
          <rect width="20" height="20" rx="4.5" fill="var(--cobalt)" />
          <path d="M2 4h2v7H2zM5 4h2v4H5zM13 4h2v4h-2zM16 4h2v7h-2z" fill="#fff" />
          <rect x="8" y="4" width="4" height="12" rx="0.5" fill="var(--sun)" />
        </svg>
        <span className="sm font-semibold">Trauso</span>
      </div>
      <div className="flex">
        {BUTTONS.map((b) => (
          <button
            key={b.name}
            type="button"
            aria-label={b.name}
            title={b.name}
            onClick={b.run}
            // Inset ring: these touch the window edge, where an outer ring is cut off.
            className={`flex h-9 w-[46px] items-center justify-center focus-visible:-outline-offset-4 ${
              b.name === "Close" ? "hover:bg-[#c42b1c] hover:text-white" : "hover:bg-[var(--mist)]"
            }`}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
              <path d={b.path} fill="none" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          </button>
        ))}
      </div>
    </div>
  );
}

import { Link } from "lucide-react";

interface LinkFieldProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  reading: boolean;
  failed?: boolean;
  retry?: boolean;
  placeholder: string;
  autoFocus?: boolean;
  /** The start page's field; the app bar's is the smaller one. */
  big?: boolean;
}

export function LinkField(props: LinkFieldProps) {
  const { value, reading, failed, big } = props;
  return (
    <form
      className={`field ${big ? "big" : ""} ${failed ? "bad" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (reading) props.onCancel();
        else if (value.trim()) props.onSubmit();
      }}
    >
      <Link aria-hidden className="t2 flex-none" />
      <input
        aria-label="TeraBox link"
        value={value}
        autoFocus={props.autoFocus}
        readOnly={reading}
        aria-invalid={failed || undefined}
        aria-describedby={failed ? "link-message" : undefined}
        spellCheck={false}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
      />
      <button type="submit" className={`btn ${reading || !big ? "s" : "p"}`} disabled={!reading && !value.trim()}>
        {reading ? "Cancel" : !big ? "Open" : props.retry ? "Try again" : "Get files"}
      </button>
    </form>
  );
}

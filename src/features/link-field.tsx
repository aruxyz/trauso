import { Link } from "lucide-react";

interface LinkFieldProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  reading: boolean;
  failed?: boolean;
  placeholder: string;
  className?: string;
  autoFocus?: boolean;
}

export function LinkField(props: LinkFieldProps) {
  const { value, reading, failed } = props;
  return (
    <form
      className={`field ${failed ? "bad" : ""} ${props.className ?? ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (reading) props.onCancel();
        else if (value.trim()) props.onSubmit();
      }}
    >
      <Link size={20} strokeWidth={2} className="t2 flex-none" aria-hidden />
      <input
        aria-label="TeraBox link"
        value={value}
        autoFocus={props.autoFocus}
        readOnly={reading}
        aria-invalid={failed || undefined}
        spellCheck={false}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
      />
      <button type="submit" className={`btn ${reading ? "secondary" : "primary"}`} disabled={!reading && !value.trim()}>
        {reading ? "Cancel" : failed ? "Try again" : "Get files"}
      </button>
    </form>
  );
}

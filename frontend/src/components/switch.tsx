import { cx } from "@/lib/ui";

interface Props {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}

export function Switch({ checked, onChange, label, disabled }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={cx(
        "inline-flex min-h-8 items-center gap-2.5 border-0 bg-transparent p-0 text-[13px] disabled:opacity-45",
        checked ? "text-fg" : "text-muted",
      )}
      onClick={() => onChange(!checked)}
    >
      <span
        aria-hidden="true"
        className={cx(
          "relative h-5 w-9 rounded-full border transition-colors",
          checked ? "border-accent bg-accent" : "border-line-strong bg-surface-3",
        )}
      >
        <span
          className={cx(
            "absolute top-0.5 left-0.5 size-3.5 rounded-full transition-transform",
            checked ? "translate-x-4 bg-white" : "bg-muted",
          )}
        />
      </span>
      <span>{label}</span>
    </button>
  );
}

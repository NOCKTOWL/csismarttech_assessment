/** Shared Tailwind class strings for patterns used across components. */
export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

const btnBase =
  "inline-flex min-h-9 items-center justify-center gap-2 whitespace-nowrap rounded-lg border px-3.5 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45";

export const ui = {
  panel:
    "min-w-0 rounded-xl border border-line/50 bg-surface p-4 shadow-[inset_0_1px_0_rgb(255_255_255/0.05),0_18px_40px_-26px_rgb(0_0_0/0.55)]",
  panelTitle: "text-[11px] font-semibold uppercase tracking-[0.1em] text-muted",
  subTitle: "text-[13px] font-semibold",
  section: "border-t border-line/60 pt-4",
  hint: "text-[13px] text-muted [@media(min-width:75rem)_and_(max-height:860px)]:hidden",
  btn: `${btnBase} border-line bg-surface-2 hover:enabled:border-line-strong hover:enabled:bg-surface-3`,
  btnPrimary: `${btnBase} border-accent bg-accent text-white hover:enabled:brightness-110`,
  btnGhost: `${btnBase} border-transparent bg-transparent text-muted hover:enabled:border-line hover:enabled:bg-surface-2 hover:enabled:text-fg`,
  btnDanger: `${btnBase} border-transparent bg-transparent text-bad hover:enabled:border-bad/45 hover:enabled:bg-bad/10`,
  field:
    "min-h-9 rounded-lg border border-line bg-surface-2 px-3.5 transition-colors placeholder:text-muted hover:border-line-strong",
  iconBtn:
    "grid size-9 place-items-center rounded-lg border border-line text-muted transition-colors hover:border-line-strong hover:text-fg",
  pill:
    "inline-flex min-h-8 items-center gap-2 rounded-full border border-line px-3 text-xs font-medium text-muted transition-colors hover:border-line-strong hover:bg-surface-2 hover:text-fg aria-expanded:border-line-strong aria-expanded:bg-surface-2 aria-expanded:text-fg",
  badge: "min-w-5 rounded-full bg-surface-3 px-1.5 text-center text-[11px] text-fg",
  bannerBase: "flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-[13px]",
  bannerDanger: "border-bad/40 bg-bad/10",
  bannerWarn: "border-warn/40 bg-warn/10",
  grid4: "grid grid-cols-4 gap-2 max-[460px]:grid-cols-2",
};

export const MODE_TAG: Record<string, string> = {
  AUTOMATIC: "text-ok bg-ok/12",
  MANUAL: "text-accent bg-accent/12",
  EMERGENCY: "text-bad bg-bad/12",
  FAIL_SAFE: "text-bad bg-bad/12",
  DEGRADED: "text-warn bg-warn/12",
};
export const MODE_DOT: Record<string, string> = {
  AUTOMATIC: "bg-ok",
  MANUAL: "bg-accent",
  EMERGENCY: "bg-bad",
  FAIL_SAFE: "bg-bad",
  DEGRADED: "bg-warn",
};

import type { ReactNode } from "react";

export function StatusBanner({
  tone,
  message,
  action,
}: {
  tone: "error" | "warn";
  message: string;
  action?: ReactNode;
}) {
  return (
    <div
      className={
        tone === "error"
          ? "rounded-card border border-error/40 bg-error/10 px-4 py-3 text-sm text-error flex items-center justify-between gap-3"
          : "rounded-card border border-warnDot/40 bg-warnDot/10 px-4 py-3 text-sm text-warnDot"
      }
    >
      <span>{message}</span>
      {action}
    </div>
  );
}

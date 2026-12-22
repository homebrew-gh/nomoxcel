import type { ReactNode } from "react";

export function OverlayPanel({
  title,
  onClose,
  children,
  wide = false,
  size,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  size?: "default" | "wide" | "xl";
}) {
  const resolved = size ?? (wide ? "wide" : "default");
  const widthClass =
    resolved === "xl"
      ? "max-w-6xl"
      : resolved === "wide"
        ? "max-w-2xl"
        : "max-w-lg";
  const heightClass = resolved === "xl" ? "max-h-[94vh]" : "max-h-[90vh]";
  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="overlay-title"
      onClick={onClose}
    >
      <div
        className={`card w-full ${widthClass} ${heightClass} overflow-y-auto p-6 shadow-lg`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="overlay-title" className="text-lg font-semibold text-onSurface">
            {title}
          </h2>
          <button type="button" className="btn-ghost text-sm shrink-0" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="mt-4">{children}</div>
      </div>
    </div>
  );
}

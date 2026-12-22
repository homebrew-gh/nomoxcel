import { useState } from "react";
import clsx from "clsx";

export function CopyableText({
  value,
  className,
  emptyLabel = "—",
}: {
  value: string | null | undefined;
  className?: string;
  emptyLabel?: string;
}) {
  const [copied, setCopied] = useState(false);

  if (!value) {
    return <span className="text-onSurfaceVariant">{emptyLabel}</span>;
  }

  return (
    <button
      type="button"
      className={clsx(
        "cursor-copy truncate text-left text-onSurface hover:text-primary",
        className,
      )}
      title={copied ? "Copied to clipboard" : value}
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {value}
    </button>
  );
}

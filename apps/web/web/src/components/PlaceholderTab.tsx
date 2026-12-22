import type { ReactNode } from "react";

// All bottom-nav tabs render this for the skeleton release. Feature PRs will
// drop in real screens (purchases, spends, UTXOs, summary, settings).
export function PlaceholderTab({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="p-4 sm:p-6">
      <div className="card p-6">
        <h2 className="text-onSurface text-lg font-semibold">{title}</h2>
        <p className="text-onSurfaceVariant text-sm mt-1">{description}</p>
        <div className="mt-4 inline-flex items-center gap-2 rounded-pill border border-outline px-3 py-1 text-xs text-onSurfaceVariant">
          <span className="h-1.5 w-1.5 rounded-full bg-warnDot" />
          Coming soon
        </div>
        {children ? <div className="mt-5">{children}</div> : null}
      </div>
    </div>
  );
}

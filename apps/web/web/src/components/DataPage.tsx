import type { ReactNode } from "react";

export function DataPage({
  eyebrow,
  title,
  description,
  actions,
  children,
}: {
  eyebrow?: string;
  title: string;
  description: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 p-4 sm:p-6 space-y-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          {eyebrow ? (
            <p className="text-xs uppercase tracking-[0.2em] text-primary">
              {eyebrow}
            </p>
          ) : null}
          <h1 className="mt-1 text-2xl font-semibold text-onSurface">{title}</h1>
          <p className="mt-2 max-w-2xl text-sm text-onSurfaceVariant">
            {description}
          </p>
        </div>
        {actions ? <div className="shrink-0">{actions}</div> : null}
      </div>
      {children}
    </div>
  );
}

export function MetricCard({
  label,
  labelDetail,
  value,
  detail,
  tone = "default",
}: {
  label: string;
  labelDetail?: string;
  value: string;
  detail?: string;
  tone?: "default" | "primary" | "success" | "warn";
}) {
  const toneClass =
    tone === "primary"
      ? "text-primary"
      : tone === "success"
        ? "text-successDot"
        : tone === "warn"
          ? "text-warnDot"
          : "text-onSurface";

  return (
    <section className="card min-w-0 p-4">
      <p className="text-xs uppercase tracking-[0.16em] text-onSurfaceVariant">
        {label}
      </p>
      {labelDetail ? (
        <p className="mt-0.5 text-xs text-onSurfaceVariant">{labelDetail}</p>
      ) : null}
      <p
        className={`mt-3 break-words text-xl font-semibold leading-snug tracking-tight sm:text-2xl ${toneClass}`}
      >
        {value}
      </p>
      {detail ? (
        <p className="mt-2 break-words text-xs text-onSurfaceVariant">{detail}</p>
      ) : null}
    </section>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-card border border-dashed border-outline bg-bg/50 p-6 text-center">
      <p className="font-semibold text-onSurface">{title}</p>
      <p className="mx-auto mt-2 max-w-xl text-sm text-onSurfaceVariant">
        {description}
      </p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function DataTable({
  columns,
  children,
}: {
  columns: string[];
  children: ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-card border border-outline">
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-outline text-sm">
          <thead className="bg-surfaceVariant text-onSurfaceVariant">
            <tr>
              {columns.map((column) => (
                <th
                  key={column}
                  scope="col"
                  className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.14em]"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-outline bg-surface">{children}</tbody>
        </table>
      </div>
    </div>
  );
}

export function MutedTableRow({
  colSpan,
  children,
}: {
  colSpan: number;
  children: ReactNode;
}) {
  return (
    <tr>
      <td className="px-4 py-8 text-center text-onSurfaceVariant" colSpan={colSpan}>
        {children}
      </td>
    </tr>
  );
}

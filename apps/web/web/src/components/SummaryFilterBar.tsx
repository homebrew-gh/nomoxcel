import clsx from "clsx";
import type { Fund, Wallet } from "../lib/appData";
import type { SummaryFilterState } from "../lib/summaryFilters";

type SummaryFilterBarProps = {
  filters: SummaryFilterState;
  funds: Fund[];
  wallets: Wallet[];
  years: string[];
  onChange: (next: SummaryFilterState) => void;
};

export function SummaryFilterBar({
  filters,
  funds,
  wallets,
  years,
  onChange,
}: SummaryFilterBarProps) {
  return (
    <div className="space-y-4 rounded-card border border-outline bg-bg p-4">
      <FilterRow
        label="Fund"
        options={[
          { id: null, label: "All" },
          ...funds.map((fund) => ({ id: fund.id, label: fund.name })),
        ]}
        selectedId={filters.fundId}
        onSelect={(fundId) => onChange({ ...filters, fundId })}
      />
      <FilterRow
        label="Wallet"
        options={[
          { id: null, label: "All" },
          ...wallets.map((wallet) => ({ id: wallet.id, label: wallet.name })),
        ]}
        selectedId={filters.walletId}
        onSelect={(walletId) => onChange({ ...filters, walletId })}
        emptyHint={
          wallets.length === 0
            ? "No wallets yet. Add wallets in Settings to filter by wallet."
            : undefined
        }
      />
      <FilterRow
        label="Year"
        options={[
          { id: null, label: "All" },
          ...years.map((year) => ({ id: year, label: year })),
        ]}
        selectedId={filters.year}
        onSelect={(year) => onChange({ ...filters, year })}
      />
    </div>
  );
}

function FilterRow({
  label,
  options,
  selectedId,
  onSelect,
  emptyHint,
}: {
  label: string;
  options: Array<{ id: string | null; label: string }>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  emptyHint?: string;
}) {
  return (
    <div>
      <p className="text-xs font-medium text-onSurfaceVariant">{label}</p>
      <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
        {options.map((option) => (
          <button
            key={option.id ?? "all"}
            type="button"
            className={clsx(
              "filter-chip shrink-0",
              selectedId === option.id && "filter-chip-selected",
            )}
            onClick={() => onSelect(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
      {emptyHint ? (
        <p className="mt-1 text-xs text-onSurfaceVariant">{emptyHint}</p>
      ) : null}
    </div>
  );
}

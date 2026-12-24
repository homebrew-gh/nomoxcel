import { Outlet } from "react-router-dom";
import { StatusBanner } from "../../components/StatusBanner";
import { SubNav } from "../../components/SubNav";
import { useHouseholdData } from "../../lib/householdData";

/** The coins themselves, what happened to them, and the tools for putting old records right. */
export function UtxoTab() {
  const { error, syncError, clearSyncError } = useHouseholdData();
  return (
    <div className="min-w-0">
      <SubNav
        label="UTXO views"
        links={[
          { to: "/app/utxos", label: "Coins", end: true },
          { to: "/app/utxos/activity", label: "Activity" },
          { to: "/app/utxos/tools", label: "Tools" },
        ]}
      />
      {error || syncError ? (
        <div className="space-y-4 px-4 pt-4 sm:px-6">
          {error ? <StatusBanner tone="error" message={error} /> : null}
          {syncError ? (
            <StatusBanner
              tone="error"
              message={syncError}
              action={
                <button type="button" className="btn-ghost text-sm" onClick={clearSyncError}>
                  Dismiss
                </button>
              }
            />
          ) : null}
        </div>
      ) : null}
      <Outlet />
    </div>
  );
}

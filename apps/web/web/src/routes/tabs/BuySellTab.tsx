import { Outlet } from "react-router-dom";
import { StatusBanner } from "../../components/StatusBanner";
import { SubNav } from "../../components/SubNav";
import { useHouseholdData } from "../../lib/householdData";

export function BuySellTab() {
  const { error, syncError, syncing, clearSyncError } = useHouseholdData();

  return (
    <div className="min-w-0">
      <SubNav
        label="Buy and spend views"
        links={[
          { to: "/app/buy-sell", label: "Purchases", end: true },
          { to: "/app/buy-sell/spends", label: "Spends" },
        ]}
      />
      <div className="space-y-4">
        {error ? (
          <div className="px-4 pt-4 sm:px-6">
            <StatusBanner tone="error" message={error} />
          </div>
        ) : null}
        {syncError ? (
          <div className="px-4 sm:px-6">
            <StatusBanner
              tone="error"
              message={syncError}
              action={
                <button type="button" className="btn-ghost text-sm" onClick={clearSyncError}>
                  Dismiss
                </button>
              }
            />
          </div>
        ) : null}
        {syncing ? (
          <div className="px-4 sm:px-6">
            <StatusBanner tone="warn" message="Saving…" />
          </div>
        ) : null}
        <Outlet />
      </div>
    </div>
  );
}

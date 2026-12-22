import { Outlet } from "react-router-dom";
import { BuySellSubNav } from "../../components/BuySellSubNav";
import { StatusBanner } from "../../components/StatusBanner";
import { useRelayData } from "../../lib/useRelayData";

export function BuySellTab() {
  const { error, syncError, syncing, errors, clearSyncError } = useRelayData();

  return (
    <div className="min-w-0">
      <BuySellSubNav />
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
            <StatusBanner tone="warn" message="Saving to relay in the background…" />
          </div>
        ) : null}
        {errors.length > 0 ? (
          <div className="px-4 sm:px-6">
            <StatusBanner
              tone="warn"
              message={`${errors.length} relay record(s) could not be decrypted or parsed.`}
            />
          </div>
        ) : null}
        <Outlet />
      </div>
    </div>
  );
}

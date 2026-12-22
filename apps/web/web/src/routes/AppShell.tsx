import { useState } from "react";
import { Navigate, NavLink, Outlet, useNavigate } from "react-router-dom";
import clsx from "clsx";
import { Logo } from "../components/Logo";
import { useAuth } from "../lib/auth";
import { hasRelayConfigured } from "../lib/relayUrl";
import { BtcPriceProvider, useBtcPrice } from "../lib/btcPrice";
import { BtcUnitProvider } from "../lib/btcUnit";
import { formatBtcHeader } from "../lib/format";
import { RelayDataProvider, useRelayData } from "../lib/relayData";

// Top-bar + bottom-nav scaffold mirroring the Android MainAppScaffold layout
// (apps/android/app/src/main/kotlin/io/nomoxcel/utxo/ui/MainAppScaffold.kt).
// Tabs are placeholders for the skeleton release; the routing structure is
// the actual deliverable so feature PRs can drop in real screens.
export function AppShell() {
  const { status, loading, refresh, lock } = useAuth();
  const navigate = useNavigate();
  const [refreshing, setRefreshing] = useState(false);

  if (loading) return null;
  if (!status?.has_state) return <Navigate to="/setup" replace />;
  if (!status.unlocked) return <Navigate to="/unlock" replace />;
  if (!hasRelayConfigured(status)) return <Navigate to="/relay-setup" replace />;

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      window.setTimeout(() => setRefreshing(false), 250);
    }
  };

  const onLock = async () => {
    await lock();
    navigate("/unlock", { replace: true });
  };

  return (
    <BtcPriceProvider>
      <BtcUnitProvider>
        <RelayDataProvider>
          <AppShellContent
            refreshing={refreshing}
            onRefresh={onRefresh}
            onLock={onLock}
          />
        </RelayDataProvider>
      </BtcUnitProvider>
    </BtcPriceProvider>
  );
}

function AppShellContent({
  refreshing,
  onRefresh,
  onLock,
}: {
  refreshing: boolean;
  onRefresh: () => Promise<void>;
  onLock: () => Promise<void>;
}) {
  const { usd: btcUsd, refresh: refreshBtcPrice } = useBtcPrice();
  const { reload: reloadRelay } = useRelayData();

  const onRefreshAll = async () => {
    await onRefresh();
    await Promise.all([reloadRelay(), refreshBtcPrice()]);
  };

  return (
    <div className="h-full flex flex-col">
      <header className="border-b border-outline bg-bg sticky top-0 z-10">
        <div className="mx-auto max-w-5xl px-4 h-14 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => void onRefreshAll()}
            className="flex items-center gap-2 rounded-card px-2 py-1 hover:bg-surfaceVariant transition-colors"
            title="Refresh"
          >
            <Logo />
            <span
              className={clsx(
                "h-2 w-2 rounded-full transition-colors",
                refreshing ? "bg-warnDot" : "bg-successDot",
              )}
            />
          </button>
          <div className="flex items-center gap-2">
            <span className="hidden sm:inline text-sm text-primary font-mono">
              {formatBtcHeader(btcUsd)}
            </span>
            <button type="button" className="btn-ghost py-1 px-3 text-sm" onClick={onLock}>
              Lock now
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl">
          <Outlet />
        </div>
      </main>

      <nav className="border-t border-outline bg-surface">
        <div className="mx-auto max-w-5xl grid grid-cols-4 text-xs">
          <BottomTab to="/app/home" label="Home" end={false} />
          <BottomTab to="/app/buy-sell" label="Buy/Spend" />
          <BottomTab to="/app/utxos" label="UTXO" />
          <BottomTab to="/app/settings" label="Settings" />
        </div>
      </nav>
    </div>
  );
}

function BottomTab({
  to,
  label,
  end = true,
}: {
  to: string;
  label: string;
  end?: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        clsx(
          "flex items-center justify-center py-3 transition-colors font-mono",
          isActive
            ? "text-primary border-t-2 border-primary -mt-px"
            : "text-onSurfaceVariant hover:text-onSurface",
        )
      }
    >
      {label}
    </NavLink>
  );
}

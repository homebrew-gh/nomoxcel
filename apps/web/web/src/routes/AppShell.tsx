import type { ReactNode } from "react";
import { NavLink, Outlet } from "react-router-dom";
import clsx from "clsx";
import { Logo } from "../components/Logo";
import { useBtcPrice } from "../lib/btcPrice";
import { formatBtcHeader } from "../lib/format";
import { useHouseholdData } from "../lib/householdData";

/** The bars around every screen. `action` sits at the top right. */
export function AppFrame({ action }: { action: ReactNode }) {
  const { usd: btcUsd, refresh: refreshBtcPrice } = useBtcPrice();
  const { reload } = useHouseholdData();

  const onRefreshAll = async () => {
    await Promise.all([reload(), refreshBtcPrice()]);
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
            <span className="h-2 w-2 rounded-full bg-successDot" />
          </button>
          <div className="flex items-center gap-2">
            <span className="hidden sm:inline text-sm text-primary font-mono">
              {formatBtcHeader(btcUsd)}
            </span>
            {action}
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
          <BottomTab to="/app/buy-sell" label="Buy/Spend" end={false} />
          <BottomTab to="/app/utxos" label="UTXO" end={false} />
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

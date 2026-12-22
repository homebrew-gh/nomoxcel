import { NavLink } from "react-router-dom";
import clsx from "clsx";

function SubNavLink({
  to,
  label,
  end,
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
          "rounded-pill px-4 py-1.5 text-sm font-medium transition-colors",
          isActive
            ? "bg-primary text-onPrimary"
            : "text-onSurfaceVariant hover:text-onSurface",
        )
      }
    >
      {label}
    </NavLink>
  );
}

export function BuySellSubNav() {
  return (
    <div className="sticky top-0 z-[9] border-b border-outline bg-surface/95 backdrop-blur-sm">
      <div className="px-4 py-3 sm:px-6">
        <div
          className="inline-flex rounded-pill border border-outline bg-bg p-0.5"
          role="tablist"
          aria-label="Buy and spend views"
        >
          <SubNavLink to="/app/buy-sell" label="Purchases" end />
          <SubNavLink to="/app/buy-sell/spends" label="Spends" end />
        </div>
      </div>
    </div>
  );
}

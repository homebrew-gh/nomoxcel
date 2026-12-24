import { NavLink } from "react-router-dom";
import clsx from "clsx";

/** The switch at the top of a tab, between its pages. */
export function SubNav({ label, links }: { label: string; links: { to: string; label: string; end?: boolean }[] }) {
  return (
    <div className="sticky top-0 z-[9] border-b border-outline bg-surface/95 backdrop-blur-sm">
      <div className="px-4 py-3 sm:px-6">
        <nav className="inline-flex rounded-pill border border-outline bg-bg p-0.5" aria-label={label}>
          {links.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              end={l.end}
              className={({ isActive }) =>
                clsx(
                  "rounded-pill px-4 py-1.5 text-sm font-medium transition-colors",
                  isActive ? "bg-primary text-onPrimary" : "text-onSurfaceVariant hover:text-onSurface",
                )
              }
            >
              {l.label}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  );
}

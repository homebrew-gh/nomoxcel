import { Outlet } from "react-router-dom";
import { SubNav } from "../../components/SubNav";

export function HomeTab() {
  return (
    <div className="min-w-0">
      <SubNav
        label="Home views"
        links={[
          { to: "/app/home", label: "Summary", end: true },
          { to: "/app/home/insights", label: "Insights" },
        ]}
      />
      <Outlet />
    </div>
  );
}

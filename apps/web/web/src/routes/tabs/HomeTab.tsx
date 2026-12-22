import { Outlet } from "react-router-dom";
import { HomeSubNav } from "../../components/HomeSubNav";

export function HomeTab() {
  return (
    <div className="min-w-0">
      <HomeSubNav />
      <Outlet />
    </div>
  );
}

/** The app on NoMoXcel's own server: sign-in, then the screens. */
import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthCard } from "../components/AuthCard";
import { BtcPriceProvider } from "../lib/btcPrice";
import { BtcUnitProvider } from "../lib/btcUnit";
import { AppFrame } from "../routes/AppShell";
import { appRoutes } from "../routes/appRoutes";
import { ServerDataProvider } from "./ServerData";
import { SessionProvider, useSession } from "./SessionContext";
import { WatchProvider } from "./WatchContext";
import { FirstHousehold, Join, ResetPassword, SignIn } from "./SignIn";

const ServerSettings = lazy(() => import("./ServerSettings"));

export default function ServerApp() {
  return (
    <SessionProvider>
      <Gate />
    </SessionProvider>
  );
}

function Gate() {
  const { state, refresh, signOut } = useSession();
  const { pathname } = useLocation();

  // Browsers drop the sign-in cookie here, so signing in would only lead back to signing in.
  if (!window.isSecureContext) return <NeedsHttps />;
  // These links work whether or not someone is signed in on this browser.
  if (pathname === "/reset-password") return <ResetPassword />;
  if (state.status === "loading") return <p className="p-8 text-center text-onSurfaceVariant">Loading…</p>;
  if (state.status === "unreachable") {
    return (
      <AuthCard title="Can't reach the server" subtitle={state.message}>
        <button type="button" className="btn-primary w-full" onClick={() => void refresh()}>
          Try again
        </button>
      </AuthCard>
    );
  }
  if (state.status !== "signed-in") return pathname === "/invite" ? <Join /> : <SignIn />;
  if (!state.household) return <FirstHousehold />;
  return (
    <BtcPriceProvider>
      <BtcUnitProvider>
        <ServerDataProvider key={state.household.slug} slug={state.household.slug}>
          <WatchProvider>
          <Routes>
            {appRoutes(
              <AppFrame
                action={
                  <button type="button" className="btn-ghost py-1 px-3 text-sm" onClick={() => void signOut()}>
                    Sign out
                  </button>
                }
              />,
              <Suspense fallback={<p className="p-6 text-sm text-onSurfaceVariant">Loading…</p>}>
                <ServerSettings />
              </Suspense>,
            )}
            <Route path="*" element={<Navigate to="/app/home" replace />} />
          </Routes>
          </WatchProvider>
        </ServerDataProvider>
      </BtcUnitProvider>
    </BtcPriceProvider>
  );
}

function NeedsHttps() {
  return (
    <AuthCard title="Open NoMoXcel over https" subtitle="This address isn't encrypted, so NoMoXcel won't sign you in here.">
      <div className="space-y-3 text-sm text-onSurface">
        <p>In StartOS, open NoMoXcel&apos;s Web UI and use one of the addresses that start with https://.</p>
        <p>
          If your browser warns about the certificate, this device doesn&apos;t trust your server yet. Start9 explains how to{" "}
          <a className="text-primary underline" href="https://docs.start9.com/start-os/trust-ca.html" target="_blank" rel="noreferrer">
            trust its certificate
          </a>
          .
        </p>
      </div>
    </AuthCard>
  );
}

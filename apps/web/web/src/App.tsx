import { Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./lib/auth";
import { hasRelayConfigured } from "./lib/relayUrl";
import { SetupRoute } from "./routes/SetupRoute";
import { UnlockRoute } from "./routes/UnlockRoute";
import { RelaySetupRoute } from "./routes/RelaySetupRoute";
import { AppShell } from "./routes/AppShell";
import { BuySellTab } from "./routes/tabs/BuySellTab";
import { PurchasesTab } from "./routes/tabs/PurchasesTab";
import { SpendsTab } from "./routes/tabs/SpendsTab";
import { UtxoTab } from "./routes/tabs/UtxoTab";
import { HomeTab } from "./routes/tabs/HomeTab";
import { SummaryTab } from "./routes/tabs/SummaryTab";
import { InsightsTab } from "./routes/tabs/InsightsTab";
import { TaxProfileRoute } from "./routes/insights/TaxProfileRoute";
import { TaxImpactCalculatorRoute } from "./routes/insights/TaxImpactCalculatorRoute";
import { WealthProjectorRoute } from "./routes/insights/WealthProjectorRoute";
import { BtcLoanCalculatorRoute } from "./routes/insights/BtcLoanCalculatorRoute";
import { SavingsGoalRoute } from "./routes/insights/SavingsGoalRoute";
import { LtcgLadderRoute } from "./routes/insights/LtcgLadderRoute";
import { NetProceedsCalculatorRoute } from "./routes/insights/NetProceedsCalculatorRoute";
import { SafeWithdrawalCalculatorRoute } from "./routes/insights/SafeWithdrawalCalculatorRoute";
import { TaxFilingExportRoute } from "./routes/insights/TaxFilingExportRoute";
import { SettingsTab } from "./routes/tabs/SettingsTab";

export function App() {
  return (
    <AuthProvider>
      <Gate />
    </AuthProvider>
  );
}

// Top-level route guard. The backend's /api/auth/status drives every redirect
// so we never have to keep two sources of truth in sync. Sequence:
//   no encrypted state -> /setup
//   has state but locked -> /unlock
//   unlocked but no relay -> /relay-setup
//   unlocked and relay set -> /app/*
function Gate() {
  const { status, loading } = useAuth();

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center text-onSurfaceVariant">
        Loading…
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/setup" element={<SetupRoute />} />
      <Route path="/unlock" element={<UnlockRoute />} />
      <Route path="/relay-setup" element={<RelaySetupRoute />} />
      <Route path="/app" element={<AppShell />}>
        <Route index element={<Navigate to="home" replace />} />
        <Route path="home" element={<HomeTab />}>
          <Route index element={<SummaryTab />} />
          <Route path="insights" element={<InsightsTab />} />
          <Route path="insights/tax-profile" element={<TaxProfileRoute />} />
          <Route path="insights/tax-impact-calculator" element={<TaxImpactCalculatorRoute />} />
          <Route path="insights/wealth-projector" element={<WealthProjectorRoute />} />
          <Route path="insights/btc-loan-estimator" element={<BtcLoanCalculatorRoute />} />
          <Route path="insights/savings-goals" element={<SavingsGoalRoute />} />
          <Route path="insights/ltcg-ladder" element={<LtcgLadderRoute />} />
          <Route path="insights/net-proceeds-calculator" element={<NetProceedsCalculatorRoute />} />
          <Route path="insights/safe-withdrawal-calculator" element={<SafeWithdrawalCalculatorRoute />} />
          <Route path="insights/tax-filing-export" element={<TaxFilingExportRoute />} />
          <Route
            path="insights/purchase-calculator"
            element={<Navigate to="/app/home/insights/tax-impact-calculator" replace />}
          />
        </Route>
        <Route path="summary" element={<Navigate to="/app/home" replace />} />
        <Route path="buy-sell" element={<BuySellTab />}>
          <Route index element={<PurchasesTab />} />
          <Route path="spends" element={<SpendsTab />} />
        </Route>
        <Route path="utxos" element={<UtxoTab />} />
        <Route path="settings" element={<SettingsTab />} />
      </Route>
      <Route path="*" element={<RootRedirect />} />
    </Routes>
  );

  function RootRedirect() {
    if (!status) return <Navigate to="/setup" replace />;
    if (!status.has_state) return <Navigate to="/setup" replace />;
    if (!status.unlocked) return <Navigate to="/unlock" replace />;
    if (!hasRelayConfigured(status)) return <Navigate to="/relay-setup" replace />;
    return <Navigate to="/app/home" replace />;
  }
}

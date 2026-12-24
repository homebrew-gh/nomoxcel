import type { ReactNode } from "react";
import { Navigate, Route } from "react-router-dom";
import { BuySellTab } from "./tabs/BuySellTab";
import { PurchasesTab } from "./tabs/PurchasesTab";
import { SpendsTab } from "./tabs/SpendsTab";
import { CoinActivityTab } from "./tabs/CoinActivityTab";
import { CoinsTab } from "./tabs/CoinsTab";
import { CoinToolsTab } from "./tabs/CoinToolsTab";
import { UtxoTab } from "./tabs/UtxoTab";
import { HomeTab } from "./tabs/HomeTab";
import { SummaryTab } from "./tabs/SummaryTab";
import { InsightsTab } from "./tabs/InsightsTab";
import { TaxProfileRoute } from "./insights/TaxProfileRoute";
import { TaxImpactCalculatorRoute } from "./insights/TaxImpactCalculatorRoute";
import { WealthProjectorRoute } from "./insights/WealthProjectorRoute";
import { BtcLoanCalculatorRoute } from "./insights/BtcLoanCalculatorRoute";
import { SavingsGoalRoute } from "./insights/SavingsGoalRoute";
import { LtcgLadderRoute } from "./insights/LtcgLadderRoute";
import { NetProceedsCalculatorRoute } from "./insights/NetProceedsCalculatorRoute";
import { SafeWithdrawalCalculatorRoute } from "./insights/SafeWithdrawalCalculatorRoute";
import { TaxFilingExportRoute } from "./insights/TaxFilingExportRoute";

/** The screens, inside `shell`. */
export function appRoutes(shell: ReactNode, settings: ReactNode) {
  return (
    <Route path="/app" element={shell}>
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
      <Route path="utxos" element={<UtxoTab />}>
        <Route index element={<CoinsTab />} />
        <Route path="activity" element={<CoinActivityTab />} />
        <Route path="tools" element={<CoinToolsTab />} />
      </Route>
      <Route path="settings" element={settings} />
    </Route>
  );
}

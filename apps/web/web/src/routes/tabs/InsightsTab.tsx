import { Link } from "react-router-dom";
import { DataPage } from "../../components/DataPage";
import { isTaxProfileComplete } from "../../lib/taxProfile";
import { hasSavingsGoals } from "../../lib/savingsGoals";
import { useHouseholdData } from "../../lib/householdData";

const TOOLS = [
  {
    slug: "tax-filing-export",
    title: "Tax Filing Export",
    description:
      "Form 8949 rows and TurboTax-ready CSV from your recorded spends — built locally, no third-party upload.",
  },
  {
    slug: "ltcg-ladder",
    title: "LTCG Qualification Ladder",
    description:
      "See when tax lots cross the one-year long-term threshold and how much of your stack qualifies today.",
  },
  {
    slug: "net-proceeds-calculator",
    title: "Net Proceeds Calculator",
    description:
      "Work backward from net cash needed — gross sale, sats to spend, and estimated tax drag.",
  },
  {
    slug: "safe-withdrawal-calculator",
    title: "Safe Withdrawal Estimator",
    description:
      "Model annual net spending from your stack with tax-aware sales and a year-by-year balance path.",
  },
  {
    slug: "savings-goals",
    title: "Savings Goals",
    description:
      "Set USD or BTC targets and track progress across your unspent stack — by fund, wallet, or overall.",
  },
  {
    slug: "tax-impact-calculator",
    title: "Tax Impact Calculator",
    description:
      "Estimate capital gains tax when spending sats from your UTXOs — by fund or hand-picked outputs.",
  },
  {
    slug: "wealth-projector",
    title: "Wealth Projector",
    description:
      "Project your unspent stack with optional DCA using power-law corridor pricing (conservative default).",
  },
  {
    slug: "btc-loan-estimator",
    title: "BTC Loan Estimator",
    description:
      "Model interest, payments, and margin-call / liquidation prices for a loan against your UTXOs.",
  },
] as const;

export function InsightsTab() {
  const { taxProfile, savingsGoals } = useHouseholdData();
  const profileReady = isTaxProfileComplete(taxProfile);
  const goalsConfigured = hasSavingsGoals(savingsGoals);

  return (
    <DataPage
      eyebrow="Home"
      title="Insights"
      description="Calculators and projections built from your purchases and UTXOs."
    >
      <Link
        to="/app/home/insights/tax-profile"
        className="card flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:border-primary/50"
      >
        <h2 className="inline-flex items-center gap-2 text-base font-semibold text-onSurface">
          Tax Profile
          {profileReady ? (
            <span className="text-successDot text-sm font-normal" aria-label="Configured">
              ✓
            </span>
          ) : null}
        </h2>
        <span className="shrink-0 text-sm text-primary">
          {profileReady ? "Edit profile →" : "Set up profile →"}
        </span>
      </Link>

      <div className="grid gap-3 sm:grid-cols-2">
        {TOOLS.map((tool) => (
          <Link
            key={tool.slug}
            to={`/app/home/insights/${tool.slug}`}
            className="card block p-5 transition-colors hover:border-primary/50"
          >
            <h2 className="inline-flex items-center gap-2 text-lg font-semibold text-onSurface">
              {tool.title}
              {tool.slug === "savings-goals" && goalsConfigured ? (
                <span
                  className="text-successDot text-sm font-normal"
                  aria-label="Goals configured"
                >
                  ✓
                </span>
              ) : null}
            </h2>
            <p className="mt-2 text-sm text-onSurfaceVariant">{tool.description}</p>
            <span className="mt-4 inline-block text-sm text-primary">Open tool →</span>
          </Link>
        ))}
      </div>
    </DataPage>
  );
}

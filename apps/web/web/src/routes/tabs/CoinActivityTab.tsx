import { useState } from "react";
import { DataPage } from "../../components/DataPage";
import { OverlayPanel } from "../../components/OverlayPanel";
import { ProvenanceFlowDiagram } from "../../components/ProvenanceFlowDiagram";
import { useBtcUnit } from "../../lib/btcUnit";
import { formatCalendarDate } from "../../lib/format";
import { useHouseholdData } from "../../lib/householdData";
import { canReverseTransfer } from "../../lib/transferMath";
import { WatchCoins } from "../../server/WatchCoins";

/** What happened to the coins: what watching found, and the moves that were recorded. */
export function CoinActivityTab() {
  const { purchases, purchaseGroups, utxos, transfers, spends, wallets, syncing, reverseTransferById } = useHouseholdData();
  const { formatAmount } = useBtcUnit();
  const [provenanceUtxoId, setProvenanceUtxoId] = useState<string | null>(null);

  return (
    <>
      <DataPage eyebrow="Activity" title="What happened to your coins" description="What was seen on the blockchain, and the moves you recorded.">
        <WatchCoins />

        <section className="card p-5 space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-onSurface">Transfer history</h2>
            <p className="mt-1 text-sm text-onSurfaceVariant">
              Each move you recorded, the newest first. A move can be undone until its coin is used again.
            </p>
          </div>
          {transfers.length === 0 ? (
            <p className="text-sm text-onSurfaceVariant">No transfers recorded.</p>
          ) : (
            <div className="space-y-2">
              {[...transfers].reverse().map((transfer) => {
                const reversal = canReverseTransfer(
                  transfer,
                  utxos,
                  transfers,
                  spends,
                );
                return (
                  <div
                    key={transfer.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-outline bg-bg px-4 py-3 text-sm"
                  >
                    <div>
                      <div className="font-medium text-onSurface">
                        {transfer.label || "Transfer"} · {formatAmount(transfer.destination.amount_sats)}
                      </div>
                      <div className="text-onSurfaceVariant">
                        {formatCalendarDate(transfer.transfer_date)} · {transfer.sources.length} input(s)
                      </div>
                      {!reversal.ok ? (
                        <div className="text-xs text-warnDot">{reversal.reason}</div>
                      ) : null}
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className="btn-ghost text-sm"
                        onClick={() =>
                          setProvenanceUtxoId(transfer.destination.utxo_id)
                        }
                      >
                        View provenance
                      </button>
                      <button
                        type="button"
                        className="btn-ghost text-sm text-error"
                        disabled={!reversal.ok || syncing}
                        onClick={() => reverseTransferById(transfer.id)}
                      >
                        Reverse
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </DataPage>

      {provenanceUtxoId ? (
        <OverlayPanel title="UTXO provenance" size="xl" onClose={() => setProvenanceUtxoId(null)}>
          <ProvenanceFlowDiagram
            focusUtxoId={provenanceUtxoId}
            purchases={purchases}
            purchaseGroups={purchaseGroups}
            utxos={utxos}
            transfers={transfers}
            spends={spends}
            wallets={wallets}
            onClose={() => setProvenanceUtxoId(null)}
          />
        </OverlayPanel>
      ) : null}
    </>
  );
}

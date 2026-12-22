import type { Spend } from "./appData";

/** Legacy spend: full disposal with no per-output rows — exclude from available pool. */
export function isLegacyFullSpendOfUtxo(
  utxoId: string,
  spends: Spend[],
): boolean {
  return spends.some(
    (spend) =>
      spend.utxo_ids.includes(utxoId) &&
      (!spend.utxo_disposals || spend.utxo_disposals.length === 0),
  );
}

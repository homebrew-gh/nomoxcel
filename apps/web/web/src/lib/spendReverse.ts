import type { Spend, Utxo } from "./appData";

function parseUtxoOutpointFromId(utxoId: string): { txid: string; vout: number } {
  const index = utxoId.lastIndexOf("#");
  if (index <= 0 || index >= utxoId.length - 1) {
    return { txid: "pending", vout: 0 };
  }
  const txid = utxoId.slice(0, index);
  const vout = Number(utxoId.slice(index + 1));
  return { txid, vout: Number.isFinite(vout) ? vout : 0 };
}

/** Undo a spend on the UTXO list — matches Android [reverseSpendOnUtxos]. */
export function reverseSpendOnUtxos(spend: Spend, utxos: Utxo[]): Utxo[] {
  const disposals = spend.utxo_disposals;
  if (!disposals?.length) {
    throw new Error("Cannot delete or reverse a spend without per-UTXO disposals.");
  }

  const additionById = new Map(disposals.map((d) => [d.utxo_id, d.sats_disposed]));
  const handledIds = new Set<string>();
  const restored: Utxo[] = [];

  for (const utxo of utxos) {
    const add = additionById.get(utxo.id) ?? 0;
    if (add > 0) {
      restored.push({ ...utxo, amount_sats: utxo.amount_sats + add });
      handledIds.add(utxo.id);
    } else {
      restored.push(utxo);
    }
  }

  for (const disposal of disposals) {
    if (handledIds.has(disposal.utxo_id)) continue;
    const { txid, vout } = parseUtxoOutpointFromId(disposal.utxo_id);
    restored.push({
      id: disposal.utxo_id,
      txid,
      vout,
      amount_sats: disposal.sats_disposed,
    });
  }

  return restored;
}

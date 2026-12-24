/** Splitting a coin that is really several: what the form's numbers come to, before the server does it. */
import type { Utxo } from "./appData";

export type PartInput = { sats: string; address: string };
export type SplitPreview = { parts: { amountSats: number; address: string | null }[]; leftSats: number; problem: string | null };

/** The most there is to give out: what the coin holds and the fee its purchases already paid. */
export const splittable = (coin: Utxo) => coin.amount_sats + (coin.fees_sats ?? 0);

export function previewSplit(coin: Utxo, inputs: PartInput[]): SplitPreview {
  const filled = inputs.filter((p) => p.sats.trim() || p.address.trim());
  const parts = filled.map((p) => ({ amountSats: Number(p.sats.replace(/[,\s]/g, "") || NaN), address: p.address.trim() || null }));
  const whole = parts.every((p) => Number.isSafeInteger(p.amountSats) && p.amountSats > 0);
  const leftSats = splittable(coin) - parts.reduce((n, p) => n + (p.amountSats > 0 ? p.amountSats : 0), 0);
  const addresses = parts.flatMap((p) => p.address ?? []);
  const problem = !whole
    ? "Fill in each coin's amount in whole sats."
    : parts.length < 2
      ? "Fill in at least two coins."
      : new Set(addresses).size < addresses.length
        ? "Two of them have the same address. Each needs its own, or none."
        : leftSats < 0
          ? "Together they are more than this coin and its fee."
          : null;
  return { parts, leftSats, problem };
}

/** More left over than old network fees are likely to come to: a chunk may be missing. */
export const leavesALot = (coin: Utxo, leftSats: number) => leftSats > (coin.fees_sats ?? 0) + coin.amount_sats / 100;

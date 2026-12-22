import type { TaxProfile, Utxo } from "./appData";
import type { PurchasesByGroupId } from "./costBasis";
import {
  runTaxImpactCalculator,
  type TaxImpactCalculatorResult,
} from "./taxImpactCalculator";
import type { DispositionSlice } from "./taxLotMath";

export type NetProceedsResult = {
  targetNetUsd: number;
  grossProceedsUsd: number;
  totalTaxUsd: number;
  netProceedsUsd: number;
  effectiveTaxRatePct: number;
  satsToSell: number;
  priceUsd: number;
  saleDate: string;
  sourceLabel: string;
  taxImpact: TaxImpactCalculatorResult;
};

export function netProceedsFromResult(result: TaxImpactCalculatorResult): number {
  return result.totalProceedsUsd - result.taxEstimate.totalTax;
}

export function applyDispositionsToPool(
  pool: Utxo[],
  slices: DispositionSlice[],
): Utxo[] {
  const soldByUtxo = new Map<string, number>();
  for (const slice of slices) {
    soldByUtxo.set(
      slice.utxoId,
      (soldByUtxo.get(slice.utxoId) ?? 0) + slice.satsDisposed,
    );
  }

  const next: Utxo[] = [];
  for (const utxo of pool) {
    const sold = soldByUtxo.get(utxo.id) ?? 0;
    if (sold <= 0) {
      next.push(utxo);
      continue;
    }
    const remaining = utxo.amount_sats - sold;
    if (remaining > 0) {
      next.push({ ...utxo, amount_sats: remaining });
    }
  }
  return next;
}

export function runNetProceedsCalculator(input: {
  poolUtxos: Utxo[];
  targetNetUsd: number;
  pricePerBtcUsd: number;
  saleDate: Date;
  saleDateLabel: string;
  purchasesByGroup: PurchasesByGroupId;
  taxProfile: TaxProfile;
  sourceLabel: string;
}): NetProceedsResult | null {
  const { poolUtxos, targetNetUsd, pricePerBtcUsd } = input;
  if (targetNetUsd <= 0 || pricePerBtcUsd <= 0 || poolUtxos.length === 0) {
    return null;
  }

  const maxPoolSats = poolUtxos.reduce((sum, utxo) => sum + utxo.amount_sats, 0);
  if (maxPoolSats <= 0) return null;

  const maxResult = runTaxImpactCalculator({
    ...input,
    requestedSats: maxPoolSats,
  });
  if (!maxResult) return null;

  const maxNet = netProceedsFromResult(maxResult);
  if (maxNet < targetNetUsd) return null;

  let lo = 1;
  let hi = maxPoolSats;
  let bestResult = maxResult;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const result = runTaxImpactCalculator({
      ...input,
      requestedSats: mid,
    });
    if (!result) {
      lo = mid + 1;
      continue;
    }
    const net = netProceedsFromResult(result);
    if (net >= targetNetUsd) {
      bestResult = result;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  const grossProceedsUsd = bestResult.totalProceedsUsd;
  const totalTaxUsd = bestResult.taxEstimate.totalTax;
  const netProceedsUsd = netProceedsFromResult(bestResult);

  return {
    targetNetUsd,
    grossProceedsUsd,
    totalTaxUsd,
    netProceedsUsd,
    effectiveTaxRatePct:
      grossProceedsUsd > 0 ? (totalTaxUsd / grossProceedsUsd) * 100 : 0,
    satsToSell: bestResult.totalSelectedSats,
    priceUsd: pricePerBtcUsd,
    saleDate: input.saleDateLabel,
    sourceLabel: input.sourceLabel,
    taxImpact: bestResult,
  };
}

export function runNetProceedsForPoolSats(input: {
  poolUtxos: Utxo[];
  targetNetUsd: number;
  pricePerBtcUsd: number;
  saleDate: Date;
  saleDateLabel: string;
  purchasesByGroup: PurchasesByGroupId;
  taxProfile: TaxProfile;
  sourceLabel: string;
}): { result: NetProceedsResult; remainingPool: Utxo[] } | null {
  const result = runNetProceedsCalculator(input);
  if (!result) return null;

  const slices = result.taxImpact.selectedUtxos.flatMap((row) => row.slices);
  const remainingPool = applyDispositionsToPool(input.poolUtxos, slices);
  return { result, remainingPool };
}

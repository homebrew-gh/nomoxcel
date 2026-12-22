import type { Spend, TaxProfile, Utxo } from "./appData";
import type { PurchasesByGroupId } from "./costBasis";
import { isLegacyFullSpendOfUtxo } from "./spendHelpers";
import {
  netCapitalGains,
  selectDispositionSlicesTaxOptimal,
  type DispositionSlice,
  type TaxTerm,
} from "./taxLotMath";
import {
  estimateTaxImpact,
  filingStatusLabel,
  type TaxEstimate,
} from "./taxImpactTax";

export type SelectedUtxoResult = {
  utxo: Utxo;
  usedSats: number;
  costBasisTotalUsd: number;
  proceedsUsd: number;
  gainUsd: number;
  longTermGainUsd: number;
  shortTermGainUsd: number;
  hasFallbackEstimate: boolean;
  slices: DispositionSlice[];
  costBasisPerBtcUsd: number;
  termLabel: string;
};

export type TaxImpactCalculatorResult = {
  selectedUtxos: SelectedUtxoResult[];
  requestedSats: number;
  totalSelectedSats: number;
  totalProceedsUsd: number;
  sourceLabel: string;
  longTermGainUsd: number;
  shortTermGainUsd: number;
  taxableLongTermUsd: number;
  taxableShortTermUsd: number;
  netCapitalGainUsd: number;
  taxEstimate: TaxEstimate;
  stateLabel: string;
  filingStatus: TaxProfile["filing_status"];
  applyMdCapGainsSurtax: boolean;
  priceUsd: number;
  saleDate: string;
  filingStatusLabel: string;
  containsFallbackEstimates: boolean;
};

export function unspentUtxos(utxos: Utxo[], spends: Spend[]): Utxo[] {
  return utxos.filter(
    (utxo) =>
      utxo.amount_sats > 0 && !isLegacyFullSpendOfUtxo(utxo.id, spends),
  );
}

export function unspentUtxosInFund(
  fundId: string,
  utxos: Utxo[],
  spends: Spend[],
): Utxo[] {
  const trimmed = fundId.trim();
  return unspentUtxos(utxos, spends).filter((utxo) => {
    const uf = utxo.fund_id?.trim();
    return uf != null && uf !== "" && uf === trimmed;
  });
}

function termLabelForSlices(slices: DispositionSlice[]): string {
  const hasLong = slices.some((slice) => slice.term === "long_term");
  const hasShort = slices.some((slice) => slice.term === "short_term");
  if (hasLong && hasShort) return "Mixed";
  if (hasLong) return "LTCG";
  return "STCG";
}

export function selectUtxosTaxOptimal(
  poolUtxos: Utxo[],
  requestedSats: number,
  pricePerBtcUsd: number,
  saleDate: Date,
  purchasesByGroup: PurchasesByGroupId,
): {
  selectedUtxos: SelectedUtxoResult[];
  longTermGainUsd: number;
  shortTermGainUsd: number;
  containsFallbackEstimates: boolean;
  totalSelectedSats: number;
} {
  const slices = selectDispositionSlicesTaxOptimal(
    poolUtxos,
    purchasesByGroup,
    requestedSats,
    pricePerBtcUsd,
    saleDate,
  );
  const utxoById = new Map(poolUtxos.map((utxo) => [utxo.id, utxo]));
  const selectedUtxos = Array.from(
    slices.reduce((groups, slice) => {
      const list = groups.get(slice.utxoId) ?? [];
      list.push(slice);
      groups.set(slice.utxoId, list);
      return groups;
    }, new Map<string, DispositionSlice[]>()),
  )
    .map(([utxoId, utxoSlices]) => {
      const utxo = utxoById.get(utxoId);
      if (!utxo) return null;
      const usedSats = utxoSlices.reduce((sum, slice) => sum + slice.satsDisposed, 0);
      const costBasisTotalUsd = utxoSlices.reduce((sum, slice) => sum + slice.basisUsd, 0);
      return {
        utxo,
        usedSats,
        costBasisTotalUsd,
        proceedsUsd: utxoSlices.reduce((sum, slice) => sum + slice.proceedsUsd, 0),
        gainUsd: utxoSlices.reduce((sum, slice) => sum + slice.gainUsd, 0),
        longTermGainUsd: utxoSlices
          .filter((slice) => slice.term === "long_term")
          .reduce((sum, slice) => sum + slice.gainUsd, 0),
        shortTermGainUsd: utxoSlices
          .filter((slice) => slice.term === "short_term")
          .reduce((sum, slice) => sum + slice.gainUsd, 0),
        hasFallbackEstimate: utxoSlices.some((slice) => slice.isFallbackEstimate),
        slices: utxoSlices,
        costBasisPerBtcUsd:
          usedSats > 0 ? costBasisTotalUsd / (usedSats / 100_000_000) : 0,
        termLabel: termLabelForSlices(utxoSlices),
      };
    })
    .filter((row): row is SelectedUtxoResult => row != null);

  return {
    selectedUtxos,
    longTermGainUsd: slices
      .filter((slice) => slice.term === "long_term")
      .reduce((sum, slice) => sum + slice.gainUsd, 0),
    shortTermGainUsd: slices
      .filter((slice) => slice.term === "short_term")
      .reduce((sum, slice) => sum + slice.gainUsd, 0),
    containsFallbackEstimates: slices.some((slice) => slice.isFallbackEstimate),
    totalSelectedSats: slices.reduce((sum, slice) => sum + slice.satsDisposed, 0),
  };
}

export function runTaxImpactCalculator(input: {
  poolUtxos: Utxo[];
  requestedSats: number;
  pricePerBtcUsd: number;
  saleDate: Date;
  saleDateLabel: string;
  purchasesByGroup: PurchasesByGroupId;
  taxProfile: TaxProfile;
  sourceLabel: string;
}): TaxImpactCalculatorResult | null {
  const {
    poolUtxos,
    requestedSats,
    pricePerBtcUsd,
    saleDate,
    saleDateLabel,
    purchasesByGroup,
    taxProfile,
    sourceLabel,
  } = input;

  if (requestedSats <= 0 || pricePerBtcUsd <= 0 || poolUtxos.length === 0) {
    return null;
  }

  const selection = selectUtxosTaxOptimal(
    poolUtxos,
    requestedSats,
    pricePerBtcUsd,
    saleDate,
    purchasesByGroup,
  );
  const netGains = netCapitalGains(
    selection.shortTermGainUsd,
    selection.longTermGainUsd,
  );
  const taxEstimate = estimateTaxImpact(taxProfile, netGains);
  const totalProceedsUsd = selection.selectedUtxos.reduce(
    (sum, row) => sum + row.proceedsUsd,
    0,
  );

  return {
    selectedUtxos: selection.selectedUtxos,
    requestedSats,
    totalSelectedSats: selection.totalSelectedSats,
    totalProceedsUsd,
    sourceLabel,
    longTermGainUsd: selection.longTermGainUsd,
    shortTermGainUsd: selection.shortTermGainUsd,
    taxableLongTermUsd: netGains.taxableLongTermUsd,
    taxableShortTermUsd: netGains.taxableShortTermUsd,
    netCapitalGainUsd: netGains.netCapitalGainUsd,
    taxEstimate,
    stateLabel: taxProfile.state,
    filingStatus: taxProfile.filing_status,
    applyMdCapGainsSurtax: taxProfile.apply_md_cap_gains_surtax,
    priceUsd: pricePerBtcUsd,
    saleDate: saleDateLabel,
    filingStatusLabel: filingStatusLabel(taxProfile.filing_status),
    containsFallbackEstimates: selection.containsFallbackEstimates,
  };
}

export type { TaxTerm };

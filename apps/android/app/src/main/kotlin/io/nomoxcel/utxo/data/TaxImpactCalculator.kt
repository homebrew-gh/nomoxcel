package io.nomoxcel.utxo.data

import java.time.Instant

fun unspentUtxos(utxos: List<Utxo>, spends: List<Spend>): List<Utxo> =
    utxos.filter { it.amountSats > 0 && !isLegacyFullSpendOfUtxo(it.id, spends) }

fun unspentUtxosInFund(fundId: String, utxos: List<Utxo>, spends: List<Spend>): List<Utxo> {
    val trimmed = fundId.trim()
    return unspentUtxos(utxos, spends).filter {
        val uf = it.fundId?.trim()
        !uf.isNullOrEmpty() && uf == trimmed
    }
}

data class SelectedUtxoResult(
    val utxo: Utxo,
    val usedSats: Long,
    val costBasisTotalUsd: Double,
    val proceedsUsd: Double,
    val gainUsd: Double,
    val longTermGainUsd: Double,
    val shortTermGainUsd: Double,
    val hasFallbackEstimate: Boolean,
    val slices: List<DispositionSlice>,
) {
    val costBasisPerBtcUsd: Double
        get() = if (usedSats > 0L) costBasisTotalUsd / (usedSats / 100_000_000.0) else 0.0

    val termLabel: String
        get() = when {
            slices.any { it.term == TaxTerm.LongTerm } && slices.any { it.term == TaxTerm.ShortTerm } -> "Mixed"
            slices.any { it.term == TaxTerm.LongTerm } -> "LTCG"
            else -> "STCG"
        }
}

data class TaxImpactCalculatorResult(
    val selectedUtxos: List<SelectedUtxoResult>,
    val requestedSats: Long,
    val totalSelectedSats: Long,
    val totalProceedsUsd: Double,
    val sourceLabel: String,
    val longTermGainUsd: Double,
    val shortTermGainUsd: Double,
    val taxableLongTermUsd: Double,
    val taxableShortTermUsd: Double,
    val netCapitalGainUsd: Double,
    val taxEstimate: TaxImpactEstimate,
    val stateLabel: String,
    val filingStatus: TaxFilingStatus,
    val applyMdCapGainsSurtax: Boolean,
    val priceUsd: Double,
    val saleDate: String,
    val filingStatusLabel: String,
    val containsFallbackEstimates: Boolean,
)

fun selectUtxosTaxOptimal(
    poolUtxos: List<Utxo>,
    requestedSats: Long,
    pricePerBtcUsd: Double,
    saleDate: Instant,
    purchasesByGroupId: Map<String, List<GroupPurchaseSlice>>,
): TaxOptimalSelection {
    val slices = selectDispositionSlicesTaxOptimal(
        utxos = poolUtxos,
        purchasesByGroupId = purchasesByGroupId,
        requestedSats = requestedSats,
        salePriceUsdPerBtc = pricePerBtcUsd,
        saleDate = saleDate,
    )
    val utxoById = poolUtxos.associateBy { it.id }
    val selectedUtxos = slices
        .groupBy { it.utxoId }
        .mapNotNull { (utxoId, utxoSlices) ->
            val utxo = utxoById[utxoId] ?: return@mapNotNull null
            SelectedUtxoResult(
                utxo = utxo,
                usedSats = utxoSlices.sumOf { it.satsDisposed },
                costBasisTotalUsd = utxoSlices.sumOf { it.basisUsd },
                proceedsUsd = utxoSlices.sumOf { it.proceedsUsd },
                gainUsd = utxoSlices.sumOf { it.gainUsd },
                longTermGainUsd = utxoSlices.filter { it.term == TaxTerm.LongTerm }.sumOf { it.gainUsd },
                shortTermGainUsd = utxoSlices.filter { it.term == TaxTerm.ShortTerm }.sumOf { it.gainUsd },
                hasFallbackEstimate = utxoSlices.any { it.isFallbackEstimate },
                slices = utxoSlices,
            )
        }

    return TaxOptimalSelection(
        selectedUtxos = selectedUtxos,
        longTermGainUsd = slices.filter { it.term == TaxTerm.LongTerm }.sumOf { it.gainUsd },
        shortTermGainUsd = slices.filter { it.term == TaxTerm.ShortTerm }.sumOf { it.gainUsd },
        containsFallbackEstimates = slices.any { it.isFallbackEstimate },
        totalSelectedSats = slices.sumOf { it.satsDisposed },
    )
}

data class TaxOptimalSelection(
    val selectedUtxos: List<SelectedUtxoResult>,
    val longTermGainUsd: Double,
    val shortTermGainUsd: Double,
    val containsFallbackEstimates: Boolean,
    val totalSelectedSats: Long,
)

fun runTaxImpactCalculator(
    poolUtxos: List<Utxo>,
    requestedSats: Long,
    pricePerBtcUsd: Double,
    saleDate: Instant,
    saleDateLabel: String,
    purchasesByGroupId: Map<String, List<GroupPurchaseSlice>>,
    taxProfile: TaxProfile,
    sourceLabel: String,
): TaxImpactCalculatorResult? {
    if (requestedSats <= 0 || pricePerBtcUsd <= 0 || poolUtxos.isEmpty()) return null

    val selection = selectUtxosTaxOptimal(poolUtxos, requestedSats, pricePerBtcUsd, saleDate, purchasesByGroupId)
    val netGains = netCapitalGains(selection.shortTermGainUsd, selection.longTermGainUsd)
    val taxEstimate = estimateTaxImpact(taxProfile, netGains)
    val totalProceedsUsd = selection.selectedUtxos.sumOf { it.proceedsUsd }

    return TaxImpactCalculatorResult(
        selectedUtxos = selection.selectedUtxos,
        requestedSats = requestedSats,
        totalSelectedSats = selection.totalSelectedSats,
        totalProceedsUsd = totalProceedsUsd,
        sourceLabel = sourceLabel,
        longTermGainUsd = selection.longTermGainUsd,
        shortTermGainUsd = selection.shortTermGainUsd,
        taxableLongTermUsd = netGains.taxableLongTermUsd,
        taxableShortTermUsd = netGains.taxableShortTermUsd,
        netCapitalGainUsd = netGains.netCapitalGainUsd,
        taxEstimate = taxEstimate,
        stateLabel = taxProfile.state,
        filingStatus = taxProfile.filingStatus,
        applyMdCapGainsSurtax = taxProfile.applyMdCapGainsSurtax,
        priceUsd = pricePerBtcUsd,
        saleDate = saleDateLabel,
        filingStatusLabel = filingStatusLabel(taxProfile.filingStatus),
        containsFallbackEstimates = selection.containsFallbackEstimates,
    )
}

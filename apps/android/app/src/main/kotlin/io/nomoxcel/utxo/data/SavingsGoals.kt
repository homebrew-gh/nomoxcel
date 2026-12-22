package io.nomoxcel.utxo.data

import java.util.UUID

private const val SATS_PER_BTC = 100_000_000.0

fun createSavingsGoal(
    name: String,
    scope: SavingsGoalScope,
    fundId: String?,
    walletId: String?,
    targetUnit: SavingsGoalTargetUnit,
    targetValue: Double,
): SavingsGoal = SavingsGoal(
    id = UUID.randomUUID().toString(),
    name = name.trim(),
    scope = scope,
    fundId = if (scope == SavingsGoalScope.Fund) fundId else null,
    walletId = if (scope == SavingsGoalScope.Wallet) walletId else null,
    targetUnit = targetUnit,
    targetValue = targetValue,
    createdAt = java.time.Instant.now().toString(),
)

fun normalizeSavingsGoal(
    name: String,
    scope: SavingsGoalScope,
    fundId: String?,
    walletId: String?,
    targetUnit: SavingsGoalTargetUnit,
    targetValue: Double,
): SavingsGoal? {
    val trimmedName = name.trim()
    if (trimmedName.isEmpty()) return null
    if (!targetValue.isFinite() || targetValue <= 0) return null
    if (scope == SavingsGoalScope.Fund && fundId.isNullOrBlank()) return null
    if (scope == SavingsGoalScope.Wallet && walletId.isNullOrBlank()) return null
    return createSavingsGoal(trimmedName, scope, fundId, walletId, targetUnit, targetValue)
}

fun fundDisplayName(fundId: String?, funds: List<Fund>): String {
    if (fundId.isNullOrBlank()) return "Unassigned fund"
    return funds.find { it.id == fundId }?.name ?: fundId
}

fun walletDisplayName(walletId: String?, wallets: List<Wallet>): String {
    if (walletId.isNullOrBlank()) return "Unassigned wallet"
    return wallets.find { it.id == walletId }?.name ?: walletId
}

fun savingsGoalScopeLabel(goal: SavingsGoal, funds: List<Fund>, wallets: List<Wallet>): String =
    when (goal.scope) {
        SavingsGoalScope.Fund -> fundDisplayName(goal.fundId, funds)
        SavingsGoalScope.Wallet -> walletDisplayName(goal.walletId, wallets)
        SavingsGoalScope.Overall -> "All unspent UTXOs"
    }

fun unspentUtxosForGoal(utxos: List<Utxo>, spends: List<Spend>, goal: SavingsGoal): List<Utxo> {
    val pool = unspentUtxos(utxos, spends)
    return when (goal.scope) {
        SavingsGoalScope.Overall -> pool
        SavingsGoalScope.Fund -> {
            val fundId = goal.fundId?.trim().orEmpty()
            pool.filter { it.fundId?.trim() == fundId }
        }
        SavingsGoalScope.Wallet -> {
            val walletId = goal.walletId?.trim().orEmpty()
            pool.filter { it.walletId?.trim() == walletId }
        }
    }
}

data class SavingsGoalProgress(
    val goal: SavingsGoal,
    val scopeLabel: String,
    val currentSats: Long,
    val currentUsd: Double?,
    val targetSats: Long?,
    val targetUsd: Double?,
    val pctComplete: Double?,
    val remainingSats: Long?,
    val remainingUsd: Double?,
    val isComplete: Boolean,
    val utxoCount: Int,
)

fun targetSatsForGoal(goal: SavingsGoal, spotUsd: Double?): Long? = when (goal.targetUnit) {
    SavingsGoalTargetUnit.Btc -> (goal.targetValue * SATS_PER_BTC).toLong()
    SavingsGoalTargetUnit.Usd -> {
        if (spotUsd == null || spotUsd <= 0) null
        else ((goal.targetValue / spotUsd) * SATS_PER_BTC).toLong()
    }
}

fun targetUsdForGoal(goal: SavingsGoal, spotUsd: Double?): Double? = when (goal.targetUnit) {
    SavingsGoalTargetUnit.Usd -> goal.targetValue
    SavingsGoalTargetUnit.Btc -> spotUsd?.let { goal.targetValue * it }
}

fun satsToUsd(sats: Long, spotUsd: Double?): Double? =
    spotUsd?.let { sats * (it / SATS_PER_BTC) }

fun computeSavingsGoalProgress(
    goal: SavingsGoal,
    utxos: List<Utxo>,
    spends: List<Spend>,
    spotUsd: Double?,
    funds: List<Fund>,
    wallets: List<Wallet>,
): SavingsGoalProgress {
    val scopedUtxos = unspentUtxosForGoal(utxos, spends, goal)
    val currentSats = spendableSatsFromUtxos(scopedUtxos)
    val currentUsd = satsToUsd(currentSats, spotUsd)
    val targetSats = targetSatsForGoal(goal, spotUsd)
    val targetUsd = targetUsdForGoal(goal, spotUsd)

    var pctComplete: Double? = null
    var remainingSats: Long? = null
    var remainingUsd: Double? = null

    when (goal.targetUnit) {
        SavingsGoalTargetUnit.Btc -> if (targetSats != null && targetSats > 0) {
            pctComplete = currentSats.toDouble() / targetSats * 100.0
            remainingSats = maxOf(0L, targetSats - currentSats)
            remainingUsd = satsToUsd(remainingSats, spotUsd)
        }
        SavingsGoalTargetUnit.Usd -> if (targetUsd != null && targetUsd > 0) {
            pctComplete = currentUsd?.let { it / targetUsd * 100.0 }
            remainingUsd = currentUsd?.let { maxOf(0.0, targetUsd - it) }
            remainingSats = remainingUsd?.let { usd ->
                if (spotUsd != null && spotUsd > 0) ((usd / spotUsd) * SATS_PER_BTC).toLong() else null
            }
        }
    }

    val isComplete = pctComplete != null && pctComplete >= 100.0
    return SavingsGoalProgress(
        goal = goal,
        scopeLabel = savingsGoalScopeLabel(goal, funds, wallets),
        currentSats = currentSats,
        currentUsd = currentUsd,
        targetSats = targetSats,
        targetUsd = targetUsd,
        pctComplete = pctComplete,
        remainingSats = remainingSats,
        remainingUsd = remainingUsd,
        isComplete = isComplete,
        utxoCount = scopedUtxos.size,
    )
}

data class HoldingBreakdownRow(
    val key: String,
    val label: String,
    val sats: Long,
    val usd: Double?,
    val utxoCount: Int,
)

private fun groupHoldingsByKey(
    utxos: List<Utxo>,
    keyFor: (Utxo) -> String,
    labelFor: (String) -> String,
    spotUsd: Double?,
): List<HoldingBreakdownRow> {
    val groups = utxos.groupBy(keyFor)
    return groups.entries
        .map { (key, groupUtxos) ->
            val sats = spendableSatsFromUtxos(groupUtxos)
            HoldingBreakdownRow(
                key = key,
                label = labelFor(key),
                sats = sats,
                usd = satsToUsd(sats, spotUsd),
                utxoCount = groupUtxos.size,
            )
        }
        .sortedByDescending { it.sats }
}

fun computeFundHoldingsBreakdown(
    utxos: List<Utxo>,
    spends: List<Spend>,
    funds: List<Fund>,
    spotUsd: Double?,
): List<HoldingBreakdownRow> {
    val pool = unspentUtxos(utxos, spends)
    return groupHoldingsByKey(
        pool,
        keyFor = { it.fundId?.trim().orEmpty().ifEmpty { "__unassigned__" } },
        labelFor = { key ->
            if (key == "__unassigned__") "Unassigned fund" else fundDisplayName(key, funds)
        },
        spotUsd = spotUsd,
    )
}

fun computeWalletHoldingsBreakdown(
    utxos: List<Utxo>,
    spends: List<Spend>,
    wallets: List<Wallet>,
    spotUsd: Double?,
): List<HoldingBreakdownRow> {
    val pool = unspentUtxos(utxos, spends)
    return groupHoldingsByKey(
        pool,
        keyFor = { it.walletId?.trim().orEmpty().ifEmpty { "__unassigned__" } },
        labelFor = { key ->
            if (key == "__unassigned__") "Unassigned wallet" else walletDisplayName(key, wallets)
        },
        spotUsd = spotUsd,
    )
}

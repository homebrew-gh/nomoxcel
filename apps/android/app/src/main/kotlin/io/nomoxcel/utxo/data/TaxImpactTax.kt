package io.nomoxcel.utxo.data

const val MD_CAP_GAINS_SURTAX_RATE = 0.02
const val MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD = 350_000.0

enum class StateTaxMethod { None, StaticApprox, MdBrackets }

data class TaxImpactEstimate(
    val federalLtcgTax: Double,
    val federalStcgTax: Double,
    val niit: Double,
    val niitThreshold: Double,
    val niitTaxableBase: Double,
    val estimatedFederalAgi: Double,
    val estimatedMagi: Double,
    val stateTax: Double,
    val localTax: Double,
    val stateTaxMethod: StateTaxMethod,
    val stateEffectiveRatePct: Double?,
    val mdCapGainsSurtax: Double,
    val mdCapGainsSurtaxApplied: Boolean,
    val stateRatePct: Double?,
    val localRatePct: Double?,
    val stateRateLabel: String,
    val localRateLabel: String?,
    val totalTax: Double,
)

private typealias TaxBracket = Pair<Double, Double>

private val SINGLE_ORDINARY_BRACKETS = listOf(
    12_400.0 to 0.10, 50_400.0 to 0.12, 105_700.0 to 0.22, 201_775.0 to 0.24,
    256_225.0 to 0.32, 640_600.0 to 0.35, 1e12 to 0.37,
)

private val MARRIED_JOINT_ORDINARY_BRACKETS = SINGLE_ORDINARY_BRACKETS.map { (ceiling, rate) ->
    if (ceiling >= 1e12) ceiling to rate else ceiling * 2.0 to rate
}

private const val NIIT_RATE = 0.038

private data class FederalTaxConfig(
    val ordinaryBrackets: List<TaxBracket>,
    val ltcg0Ceiling: Double,
    val ltcg15Ceiling: Double,
    val niitThreshold: Double,
)

private val FEDERAL_TAX_CONFIGS = mapOf(
    TaxFilingStatus.Single to FederalTaxConfig(
        ordinaryBrackets = SINGLE_ORDINARY_BRACKETS,
        ltcg0Ceiling = 49_450.0,
        ltcg15Ceiling = 545_500.0,
        niitThreshold = 200_000.0,
    ),
    TaxFilingStatus.MarriedJoint to FederalTaxConfig(
        ordinaryBrackets = MARRIED_JOINT_ORDINARY_BRACKETS,
        ltcg0Ceiling = 98_900.0,
        ltcg15Ceiling = 613_700.0,
        niitThreshold = 250_000.0,
    ),
)

private val MD_SINGLE_BRACKETS = listOf(
    1_000.0 to 0.02, 2_000.0 to 0.03, 3_000.0 to 0.04, 100_000.0 to 0.0475,
    125_000.0 to 0.05, 150_000.0 to 0.0525, 250_000.0 to 0.055, 500_000.0 to 0.0575,
    1_000_000.0 to 0.0625, 1e12 to 0.065,
)

private val MD_MARRIED_JOINT_BRACKETS = MD_SINGLE_BRACKETS.map { (ceiling, rate) ->
    if (ceiling >= 1e12) ceiling to rate else ceiling * 2.0 to rate
}

private val MD_STATE_BRACKETS = mapOf(
    TaxFilingStatus.Single to MD_SINGLE_BRACKETS,
    TaxFilingStatus.MarriedJoint to MD_MARRIED_JOINT_BRACKETS,
)

fun taxOrdinary(income: Double, brackets: List<TaxBracket>): Double {
    var tax = 0.0
    var prev = 0.0
    for ((ceiling, rate) in brackets) {
        if (income <= prev) break
        tax += (minOf(income, ceiling) - prev) * rate
        prev = ceiling
    }
    return tax
}

private fun taxLtcgPortion(incomePlusStcg: Double, ltcg: Double, taxConfig: FederalTaxConfig): Double {
    if (ltcg <= 0) return 0.0
    val in0 = maxOf(0.0, minOf(ltcg, taxConfig.ltcg0Ceiling - incomePlusStcg))
    val in15 = maxOf(0.0, minOf(ltcg - in0, taxConfig.ltcg15Ceiling - incomePlusStcg - in0))
    val in20 = maxOf(0.0, ltcg - in0 - in15)
    return in0 * 0.0 + in15 * 0.15 + in20 * 0.20
}

private fun flatTaxOnGain(netCapitalGainUsd: Double, ratePct: Double?): Double {
    if (ratePct == null || netCapitalGainUsd <= 0) return 0.0
    return netCapitalGainUsd * (ratePct / 100.0)
}

fun computeStateTax(
    profile: TaxProfile,
    incomeBeforeSaleUsd: Double,
    netCapitalGainUsd: Double,
): Triple<Double, StateTaxMethod, Double?> {
    if (netCapitalGainUsd <= 0) return Triple(0.0, StateTaxMethod.None, null)

    if (profile.state.trim().uppercase() == "MD") {
        val brackets = MD_STATE_BRACKETS.getValue(profile.filingStatus)
        val incomeSafe = maxOf(0.0, incomeBeforeSaleUsd)
        val tax = maxOf(
            0.0,
            taxOrdinary(incomeSafe + netCapitalGainUsd, brackets) - taxOrdinary(incomeSafe, brackets),
        )
        return Triple(tax, StateTaxMethod.MdBrackets, (tax / netCapitalGainUsd) * 100.0)
    }

    if (profile.stateCapGainsRatePct != null) {
        val tax = flatTaxOnGain(netCapitalGainUsd, profile.stateCapGainsRatePct)
        return Triple(tax, StateTaxMethod.StaticApprox, profile.stateCapGainsRatePct)
    }

    return Triple(0.0, StateTaxMethod.None, null)
}

fun estimateFederalAgi(profile: TaxProfile, netCapitalGainUsd: Double): Double =
    maxOf(0.0, profile.taxableOrdinaryIncomeUsd) + maxOf(0.0, netCapitalGainUsd)

fun estimateMagi(profile: TaxProfile, netCapitalGainUsd: Double): Double =
    estimateFederalAgi(profile, netCapitalGainUsd)

fun computeNiit(magi: Double, netCapitalGainUsd: Double, niitThreshold: Double): Pair<Double, Double> {
    val magiOver = maxOf(0.0, magi - niitThreshold)
    if (magiOver <= 0 || netCapitalGainUsd <= 0) return 0.0 to 0.0
    val taxableBase = minOf(maxOf(0.0, netCapitalGainUsd), magiOver)
    return NIIT_RATE * taxableBase to taxableBase
}

fun computeMdCapGainsSurtax(profile: TaxProfile, federalAgi: Double, netCapitalGainUsd: Double): Double {
    if (profile.state.trim().uppercase() != "MD") return 0.0
    if (!profile.applyMdCapGainsSurtax) return 0.0
    if (federalAgi <= MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD) return 0.0
    if (netCapitalGainUsd <= 0) return 0.0
    return netCapitalGainUsd * MD_CAP_GAINS_SURTAX_RATE
}

fun estimateTaxImpact(profile: TaxProfile, netGains: NetCapitalGains): TaxImpactEstimate {
    val federal = FEDERAL_TAX_CONFIGS.getValue(profile.filingStatus)
    val incomeSafe = maxOf(0.0, profile.taxableOrdinaryIncomeUsd)
    val gainBase = maxOf(0.0, netGains.netCapitalGainUsd)
    val estimatedFederalAgi = estimateFederalAgi(profile, gainBase)
    val estimatedMagi = estimateMagi(profile, gainBase)

    val federalOrdinaryBefore = taxOrdinary(incomeSafe, federal.ordinaryBrackets)
    val federalOrdinaryAfter = taxOrdinary(incomeSafe + netGains.taxableShortTermUsd, federal.ordinaryBrackets)
    val federalStcgTax = maxOf(0.0, federalOrdinaryAfter - federalOrdinaryBefore)
    val federalLtcgTax = maxOf(
        0.0,
        taxLtcgPortion(incomeSafe + netGains.taxableShortTermUsd, netGains.taxableLongTermUsd, federal),
    )

    val (niit, niitTaxableBase) = computeNiit(estimatedMagi, gainBase, federal.niitThreshold)
    val (stateTax, stateTaxMethod, stateEffectiveRatePct) = computeStateTax(profile, incomeSafe, gainBase)
    val localTax = flatTaxOnGain(gainBase, profile.localCapGainsRatePct)
    val mdCapGainsSurtax = computeMdCapGainsSurtax(profile, estimatedFederalAgi, gainBase)
    val stateRateLabel = profile.stateRateLabel?.trim()?.takeIf { it.isNotEmpty() }
        ?: if (stateTaxMethod == StateTaxMethod.MdBrackets) "MD state (2026 brackets)"
        else "State (${usStateName(profile.state)})"

    return TaxImpactEstimate(
        federalLtcgTax = federalLtcgTax,
        federalStcgTax = federalStcgTax,
        niit = niit,
        niitThreshold = federal.niitThreshold,
        niitTaxableBase = niitTaxableBase,
        estimatedFederalAgi = estimatedFederalAgi,
        estimatedMagi = estimatedMagi,
        stateTax = stateTax,
        localTax = localTax,
        stateTaxMethod = stateTaxMethod,
        stateEffectiveRatePct = stateEffectiveRatePct,
        mdCapGainsSurtax = mdCapGainsSurtax,
        mdCapGainsSurtaxApplied = mdCapGainsSurtax > 0,
        stateRatePct = profile.stateCapGainsRatePct,
        localRatePct = profile.localCapGainsRatePct,
        stateRateLabel = stateRateLabel,
        localRateLabel = profile.localRateLabel,
        totalTax = federalLtcgTax + federalStcgTax + niit + stateTax + localTax + mdCapGainsSurtax,
    )
}

fun niitThresholdLabel(status: TaxFilingStatus): String = when (status) {
    TaxFilingStatus.MarriedJoint -> "\$250,000"
    TaxFilingStatus.Single -> "\$200,000"
}

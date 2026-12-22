package io.nomoxcel.utxo.data

const val CURRENT_TAX_RULES_YEAR = 2026
private const val MAX_RATE_PCT = 100.0

fun parseOptionalRateInput(raw: String): Double? {
    val value = raw.replace("%", "").replace(",", "").trim()
    if (value.isEmpty()) return null
    val parsed = value.toDoubleOrNull() ?: return null
    return parsed.coerceIn(0.0, MAX_RATE_PCT)
}

fun formatRatePct(rate: Double?): String? {
    if (rate == null || rate.isNaN() || rate.isInfinite()) return null
    val rounded = (rate * 1000).toInt() / 1000.0
    return "$rounded%"
}

fun hasCustomTaxRates(profile: TaxProfile?): Boolean {
    if (profile == null) return false
    val hasStateRate = profile.state != "MD" && profile.stateCapGainsRatePct != null
    return hasStateRate || profile.localCapGainsRatePct != null
}

fun hasMdStateBracketEstimate(profile: TaxProfile?): Boolean = profile?.state == "MD"

fun isTaxProfileComplete(profile: TaxProfile?): Boolean {
    if (profile == null) return false
    return profile.state.trim().length == 2 &&
        !profile.taxableOrdinaryIncomeUsd.isNaN() &&
        profile.taxableOrdinaryIncomeUsd >= 0
}

fun normalizeTaxProfile(
    filingStatus: TaxFilingStatus,
    taxableOrdinaryIncomeUsd: Double,
    state: String,
    stateCapGainsRatePct: Double?,
    stateRateLabel: String?,
    localCapGainsRatePct: Double?,
    localRateLabel: String?,
    rateNotes: String?,
    applyMdCapGainsSurtax: Boolean,
): TaxProfile {
    val stateCode = state.trim().uppercase()
    return TaxProfile(
        filingStatus = filingStatus,
        taxableOrdinaryIncomeUsd = maxOf(0.0, taxableOrdinaryIncomeUsd),
        state = stateCode,
        taxRulesYear = CURRENT_TAX_RULES_YEAR,
        stateCapGainsRatePct = if (stateCode == "MD") null else stateCapGainsRatePct,
        stateRateLabel = if (stateCode == "MD") null else stateRateLabel?.trim()?.takeIf { it.isNotEmpty() },
        localCapGainsRatePct = localCapGainsRatePct,
        localRateLabel = localRateLabel?.trim()?.takeIf { it.isNotEmpty() },
        rateNotes = rateNotes?.trim()?.takeIf { it.isNotEmpty() },
        applyMdCapGainsSurtax = stateCode == "MD" && applyMdCapGainsSurtax,
    )
}

fun taxProfileFromPayload(payload: TaxProfilePayload): TaxProfile? {
    if (payload.filingStatus !in TaxFilingStatus.entries.toTypedArray()) return null
    if (payload.state.trim().length != 2) return null
    return TaxProfile(
        filingStatus = payload.filingStatus,
        taxableOrdinaryIncomeUsd = payload.taxableOrdinaryIncomeUsd,
        state = payload.state.trim().uppercase(),
        taxRulesYear = payload.taxRulesYear,
        stateCapGainsRatePct = payload.stateCapGainsRatePct,
        stateRateLabel = payload.stateRateLabel,
        localCapGainsRatePct = payload.localCapGainsRatePct,
        localRateLabel = payload.localRateLabel,
        rateNotes = payload.rateNotes,
        applyMdCapGainsSurtax = payload.applyMdCapGainsSurtax ?: (payload.state.trim().uppercase() == "MD"),
    )
}

fun filingStatusLabel(status: TaxFilingStatus): String = when (status) {
    TaxFilingStatus.Single -> "Single"
    TaxFilingStatus.MarriedJoint -> "Married filing jointly"
}

val US_STATES: List<Pair<String, String>> = listOf(
    "AL" to "Alabama", "AK" to "Alaska", "AZ" to "Arizona", "AR" to "Arkansas",
    "CA" to "California", "CO" to "Colorado", "CT" to "Connecticut", "DE" to "Delaware",
    "DC" to "District of Columbia", "FL" to "Florida", "GA" to "Georgia", "HI" to "Hawaii",
    "ID" to "Idaho", "IL" to "Illinois", "IN" to "Indiana", "IA" to "Iowa",
    "KS" to "Kansas", "KY" to "Kentucky", "LA" to "Louisiana", "ME" to "Maine",
    "MD" to "Maryland", "MA" to "Massachusetts", "MI" to "Michigan", "MN" to "Minnesota",
    "MS" to "Mississippi", "MO" to "Missouri", "MT" to "Montana", "NE" to "Nebraska",
    "NV" to "Nevada", "NH" to "New Hampshire", "NJ" to "New Jersey", "NM" to "New Mexico",
    "NY" to "New York", "NC" to "North Carolina", "ND" to "North Dakota", "OH" to "Ohio",
    "OK" to "Oklahoma", "OR" to "Oregon", "PA" to "Pennsylvania", "RI" to "Rhode Island",
    "SC" to "South Carolina", "SD" to "South Dakota", "TN" to "Tennessee", "TX" to "Texas",
    "UT" to "Utah", "VT" to "Vermont", "VA" to "Virginia", "WA" to "Washington",
    "WV" to "West Virginia", "WI" to "Wisconsin", "WY" to "Wyoming",
)

fun usStateName(code: String?): String {
    if (code.isNullOrBlank()) return "Not set"
    return US_STATES.find { it.first == code }?.second ?: code
}

package io.nomoxcel.utxo.ui.screens

import io.nomoxcel.utxo.data.NetCapitalGains
import io.nomoxcel.utxo.data.TaxFilingStatus
import io.nomoxcel.utxo.data.TaxProfile
import io.nomoxcel.utxo.data.computeStateTax
import io.nomoxcel.utxo.data.estimateTaxImpact
import io.nomoxcel.utxo.data.taxOrdinary
import org.junit.Assert.assertEquals
import org.junit.Test

class TaxCalculatorMathTest {
    private val singleBrackets = listOf(
        12_400.0 to 0.10, 50_400.0 to 0.12, 105_700.0 to 0.22, 201_775.0 to 0.24,
        256_225.0 to 0.32, 640_600.0 to 0.35, 1e12 to 0.37,
    )
    private val marriedBrackets = singleBrackets.map { (ceiling, rate) ->
        if (ceiling >= 1e12) ceiling to rate else ceiling * 2.0 to rate
    }

    @Test
    fun ordinaryFederalBracketBoundaryUsesSelectedFilingStatus() {
        assertEquals(1_240.0, taxOrdinary(12_400.0, singleBrackets), 0.01)
        assertEquals(1_360.0, taxOrdinary(13_400.0, singleBrackets), 0.01)
        assertEquals(2_480.0, taxOrdinary(24_800.0, marriedBrackets), 0.01)
        assertEquals(2_600.0, taxOrdinary(25_800.0, marriedBrackets), 0.01)
    }

    @Test
    fun marylandBracketBoundaryDoublesForMarriedFilingJointly() {
        val mdSingle = listOf(
            1_000.0 to 0.02, 2_000.0 to 0.03, 3_000.0 to 0.04, 100_000.0 to 0.0475,
            125_000.0 to 0.05, 150_000.0 to 0.0525, 250_000.0 to 0.055, 500_000.0 to 0.0575,
            1_000_000.0 to 0.0625, 1e12 to 0.065,
        )
        val mdMarried = mdSingle.map { (ceiling, rate) ->
            if (ceiling >= 1e12) ceiling to rate else ceiling * 2.0 to rate
        }
        val singleProfile = mdProfile(TaxFilingStatus.Single)
        val marriedProfile = mdProfile(TaxFilingStatus.MarriedJoint)

        assertEquals(20.0, computeStateTax(singleProfile, 0.0, 1_000.0).first, 0.01)
        assertEquals(50.0, computeStateTax(singleProfile, 0.0, 2_000.0).first, 0.01)
        assertEquals(40.0, computeStateTax(marriedProfile, 0.0, 2_000.0).first, 0.01)
        assertEquals(100.0, computeStateTax(marriedProfile, 0.0, 4_000.0).first, 0.01)
    }

    @Test
    fun estimateTaxTaxesShortTermAsOrdinaryIncome() {
        val estimate = estimateTaxImpact(
            mdProfile(TaxFilingStatus.Single),
            NetCapitalGains(
                taxableShortTermUsd = 1_000.0,
                taxableLongTermUsd = 0.0,
                netCapitalGainUsd = 1_000.0,
            ),
        )

        assertEquals(100.0, estimate.federalStcgTax, 0.01)
        assertEquals(0.0, estimate.federalLtcgTax, 0.01)
        assertEquals(20.0, estimate.stateTax, 0.01)
    }

    @Test
    fun estimateTaxStacksLongTermGainAboveOrdinaryIncome() {
        val estimate = estimateTaxImpact(
            TaxProfile(
                filingStatus = TaxFilingStatus.Single,
                taxableOrdinaryIncomeUsd = 50_000.0,
                state = "CA",
                taxRulesYear = 2026,
            ),
            NetCapitalGains(
                taxableShortTermUsd = 0.0,
                taxableLongTermUsd = 10_000.0,
                netCapitalGainUsd = 10_000.0,
            ),
        )

        assertEquals(0.0, estimate.federalStcgTax, 0.01)
        assertEquals(1_500.0, estimate.federalLtcgTax, 0.01)
    }

    private fun mdProfile(filingStatus: TaxFilingStatus) = TaxProfile(
        filingStatus = filingStatus,
        taxableOrdinaryIncomeUsd = 0.0,
        state = "MD",
        taxRulesYear = 2026,
    )
}

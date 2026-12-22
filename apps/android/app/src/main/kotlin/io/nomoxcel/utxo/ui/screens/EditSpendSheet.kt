package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.Spend

/** Edit sale metadata only; UTXO disposals and totals are unchanged. */
@Composable
fun EditSpendSheet(
    spend: Spend,
    onDismiss: () -> Unit,
    onSubmit: (Spend) -> Unit,
    modifier: Modifier = Modifier
) {
    key(spend.id) {
        var sellPriceUsd by remember {
            mutableStateOf(
                if (spend.sellPriceUsd == spend.sellPriceUsd.toLong().toDouble()) {
                    spend.sellPriceUsd.toLong().toString()
                } else {
                    spend.sellPriceUsd.toString()
                },
            )
        }
        var saleFeesUsd by remember {
            mutableStateOf(spend.saleFeesUsd?.toString() ?: "")
        }
        var exchangeVendor by remember { mutableStateOf(spend.exchangeVendor) }
        var referenceNumber by remember { mutableStateOf(spend.referenceNumber ?: "") }
        var spendDate by remember { mutableStateOf(spend.spendDate?.take(10) ?: "") }
        var memo by remember { mutableStateOf(spend.memo ?: "") }
        var error by remember { mutableStateOf<String?>(null) }

        Column(
            modifier = modifier
                .padding(24.dp)
                .verticalScroll(rememberScrollState())
        ) {
            Text(
                text = "Edit spend",
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.primary
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = "UTXO breakdown and sats total stay the same. Adjust price, vendor, dates, or notes.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Spacer(modifier = Modifier.height(16.dp))

            OutlinedTextField(
                value = sellPriceUsd,
                onValueChange = { sellPriceUsd = it; error = null },
                label = { Text("Sell price (USD per BTC)") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(modifier = Modifier.height(12.dp))

            OutlinedTextField(
                value = saleFeesUsd,
                onValueChange = { saleFeesUsd = it },
                label = { Text("Selling fees (USD, optional)") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(modifier = Modifier.height(12.dp))

            OutlinedTextField(
                value = exchangeVendor,
                onValueChange = { exchangeVendor = it; error = null },
                label = { Text("Vendor/Exchange") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(modifier = Modifier.height(12.dp))

            OutlinedTextField(
                value = referenceNumber,
                onValueChange = { referenceNumber = it },
                label = { Text("Reference number (optional)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(modifier = Modifier.height(12.dp))

            OutlinedTextField(
                value = spendDate,
                onValueChange = { spendDate = it },
                label = { Text("Spend date") },
                placeholder = { Text("YYYY-MM-DD") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(modifier = Modifier.height(12.dp))

            OutlinedTextField(
                value = memo,
                onValueChange = { memo = it },
                label = { Text("Note (optional)") },
                modifier = Modifier.fillMaxWidth(),
                minLines = 2,
                maxLines = 4
            )

            error?.let { msg ->
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = msg,
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodySmall
                )
            }
            Spacer(modifier = Modifier.height(24.dp))

            Button(
                onClick = {
                    val price = sellPriceUsd.trim().toDoubleOrNull()
                    val exchangeTrim = exchangeVendor.trim()
                    when {
                        price == null || price < 0 -> error = "Enter a valid sell price (USD per BTC)"
                        exchangeTrim.isBlank() -> error = "Enter exchange or vendor"
                        else -> {
                            val feesUsd = saleFeesUsd.trim().toDoubleOrNull()?.takeIf { it >= 0 }
                            onSubmit(
                                spend.copy(
                                    sellPriceUsd = price,
                                    exchangeVendor = exchangeTrim,
                                    referenceNumber = referenceNumber.trim().takeIf { it.isNotBlank() },
                                    spendDate = spendDate.trim().takeIf { it.isNotBlank() }?.let { "${it}T00:00:00Z" },
                                    saleFeesUsd = feesUsd,
                                    memo = memo.trim().takeIf { it.isNotBlank() },
                                )
                            )
                            onDismiss()
                        }
                    }
                },
                modifier = Modifier.fillMaxWidth()
            ) {
                Text("Save changes")
            }
        }
    }
}

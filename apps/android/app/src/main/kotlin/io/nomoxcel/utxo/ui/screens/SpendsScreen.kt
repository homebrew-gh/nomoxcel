package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.ui.formatSatsString
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.canSelectUtxoForSpend
import io.nomoxcel.utxo.ui.GlowCard
import io.nomoxcel.utxo.ui.SatsText
import io.nomoxcel.utxo.ui.theme.LocalMonoTypography

/** Sort order for spends by date (spend_date). */
private enum class SpendDateSortOrder { NewestFirst, OldestFirst }

private fun List<Spend>.sortedBySpendDate(order: SpendDateSortOrder): List<Spend> {
    val cmp = compareBy<Spend> { it.spendDate ?: "" }
    return when (order) {
        SpendDateSortOrder.NewestFirst -> sortedWith(cmp.reversed())
        SpendDateSortOrder.OldestFirst -> sortedWith(cmp)
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun SpendsScreen(
    loaded: Boolean,
    spends: List<Spend>,
    utxos: List<Utxo>,
    isRefreshing: Boolean,
    onRefresh: () -> Unit,
    purchases: List<Purchase>,
    /** These two run on the server. They answer with what went wrong, or null when it was done. */
    onSell: suspend (Spend) -> String?,
    onUpdateSpend: (Spend) -> Unit,
    onUndoSpend: suspend (String) -> String?,
    modifier: Modifier = Modifier
) {
    var showAddSheet by remember { mutableStateOf(false) }
    var spendToEdit by remember { mutableStateOf<Spend?>(null) }
    var spendIdPendingUndo by remember { mutableStateOf<String?>(null) }
    var filterYear by remember { mutableStateOf<String?>(null) }
    var filterExchange by remember { mutableStateOf<String?>(null) }
    var spendDateSortOrder by remember { mutableStateOf(SpendDateSortOrder.NewestFirst) }
    var showFilters by remember { mutableStateOf(false) }
    val spendableUtxos = remember(utxos, spends) {
        utxos.filter { canSelectUtxoForSpend(it, spends) }
    }

    fun resetFilters() {
        filterYear = null
        filterExchange = null
        spendDateSortOrder = SpendDateSortOrder.NewestFirst
    }

    val purchaseNames = remember(purchases) { purchases.associate { it.id to it.exchange } }
    val uniqueYears = remember(spends) {
        spends.mapNotNull { it.spendDate?.take(4) }.filter { it.length == 4 }.toSet().sortedDescending()
    }
    val uniqueExchanges = remember(spends) {
        spends.map { it.exchangeVendor }.filter { it.isNotBlank() }.toSet().sorted()
    }
    val filteredSpends = remember(spends, filterYear, filterExchange) {
        val year = filterYear
        val exchange = filterExchange
        spends.filter { s ->
            (year == null || (s.spendDate != null && s.spendDate.startsWith(year))) &&
                (exchange == null || s.exchangeVendor == exchange)
        }
    }

    spendIdPendingUndo?.let { id ->
        val scope = rememberCoroutineScope()
        var busy by remember { mutableStateOf(false) }
        var problem by remember { mutableStateOf<String?>(null) }
        AlertDialog(
            onDismissRequest = { if (!busy) spendIdPendingUndo = null },
            title = { Text("Undo this spend?") },
            text = { Text(problem ?: "The spend is removed, and its coins go back to how they were before it.") },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        busy = true
                        scope.launch {
                            problem = onUndoSpend(id)
                            busy = false
                            if (problem == null) spendIdPendingUndo = null
                        }
                    }
                ) { Text(if (busy) "Undoing…" else if (problem != null) "Try again" else "Undo") }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { spendIdPendingUndo = null }) { Text("Cancel") }
            }
        )
    }

    Box(modifier = modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(16.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Spends",
                    style = MaterialTheme.typography.titleLarge,
                    color = MaterialTheme.colorScheme.primary
                )
                if (spends.isNotEmpty()) OutlinedButton(onClick = { showFilters = !showFilters }) {
                    Text(if (showFilters) "Hide filters" else "Filter")
                }
            }
            if (showFilters && spends.isNotEmpty()) {
                Column(modifier = Modifier.padding(horizontal = 16.dp)) {
                    Text(
                        text = "Vendor/Exchange",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Row(
                        modifier = Modifier
                            .horizontalScroll(rememberScrollState())
                            .padding(vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        FilterChip(
                            selected = filterExchange == null,
                            onClick = { filterExchange = null },
                            label = { Text("All") }
                        )
                        uniqueExchanges.forEach { ex ->
                            FilterChip(
                                selected = filterExchange == ex,
                                onClick = { filterExchange = ex },
                                label = { Text(ex) }
                            )
                        }
                    }
                    Text(
                        text = "Year",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Row(
                        modifier = Modifier
                            .horizontalScroll(rememberScrollState())
                            .padding(vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        FilterChip(
                            selected = filterYear == null,
                            onClick = { filterYear = null },
                            label = { Text("All") }
                        )
                        uniqueYears.forEach { yr ->
                            FilterChip(
                                selected = filterYear == yr,
                                onClick = { filterYear = yr },
                                label = { Text(yr) }
                            )
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text(
                            text = "Sort by date:",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        OutlinedButton(
                            onClick = { spendDateSortOrder = SpendDateSortOrder.NewestFirst },
                            colors = if (spendDateSortOrder == SpendDateSortOrder.NewestFirst) {
                                ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.primary)
                            } else ButtonDefaults.outlinedButtonColors()
                        ) {
                            Text("Newest first")
                        }
                        OutlinedButton(
                            onClick = { spendDateSortOrder = SpendDateSortOrder.OldestFirst },
                            colors = if (spendDateSortOrder == SpendDateSortOrder.OldestFirst) {
                                ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.primary)
                            } else ButtonDefaults.outlinedButtonColors()
                        ) {
                            Text("Oldest first")
                        }
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OutlinedButton(onClick = { resetFilters(); showFilters = false }) {
                            Text("Reset")
                        }
                    }
                }
            }
            PullToRefreshBox(
                isRefreshing = isRefreshing,
                onRefresh = onRefresh,
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
            ) {
                if (filteredSpends.isEmpty()) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(16.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        when {
                            spends.isNotEmpty() -> EmptyScreen("No spends match your filters", "", "Clear filters", ::resetFilters)
                            !loaded -> NotHereYet()
                            spendableUtxos.isEmpty() -> EmptyScreen("No spends yet", "Once you have a coin, record it here when you sell or spend bitcoin.")
                            else -> EmptyScreen("No spends yet", "Record one when you sell or spend bitcoin.", "Record spend") { showAddSheet = true }
                        }
                    }
                } else {
                    val sortedSpends = filteredSpends.sortedBySpendDate(spendDateSortOrder)
                    LazyColumn(
                        contentPadding = PaddingValues(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        items(sortedSpends, key = { it.id }) { spend ->
                            SpendCard(
                                spend = spend,
                                onEdit = { spendToEdit = spend },
                                purchaseNames = purchaseNames,
                                onUndo = { spendIdPendingUndo = spend.id },
                                modifier = Modifier.animateItem()
                            )
                        }
                    }
                }
            }
        }

        if (spends.isNotEmpty()) FloatingActionButton(
            onClick = { showAddSheet = true },
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(16.dp),
            containerColor = MaterialTheme.colorScheme.primary,
            contentColor = MaterialTheme.colorScheme.onPrimary
        ) {
            Icon(Icons.Default.Add, contentDescription = "Add spend")
        }
    }

    if (showAddSheet) {
        ModalBottomSheet(
            onDismissRequest = { showAddSheet = false },
            properties = ModalBottomSheetProperties(
                securePolicy = SecureFlagPolicy.Inherit,
                shouldDismissOnBackPress = true
            )
        ) {
            AddSpendSheet(
                availableUtxos = spendableUtxos,
                onDismiss = { showAddSheet = false },
                onSell = onSell
            )
        }
    }

    spendToEdit?.let { editing ->
        ModalBottomSheet(
            onDismissRequest = { spendToEdit = null },
            properties = ModalBottomSheetProperties(
                securePolicy = SecureFlagPolicy.Inherit,
                shouldDismissOnBackPress = true
            )
        ) {
            EditSpendSheet(
                spend = editing,
                onDismiss = { spendToEdit = null },
                onSubmit = { updated ->
                    onUpdateSpend(updated)
                    spendToEdit = null
                }
            )
        }
    }
}

@Composable
private fun SpendCard(
    spend: Spend,
    onEdit: () -> Unit,
    purchaseNames: Map<String, String>,
    onUndo: () -> Unit,
    modifier: Modifier = Modifier
) {
    var expanded by remember(spend.id) { mutableStateOf(false) }
    val grossUsd = spend.totalSats * (spend.sellPriceUsd / 100_000_000.0)
    val netUsd = spend.saleFeesUsd?.let { grossUsd - it } ?: grossUsd
    val mono = LocalMonoTypography.current
    val labels = remember(spend) { spend.sources.associate { it.utxo.id to it.utxo.shownName } }

    GlowCard(modifier = modifier) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
        ) {
            Text(
                text = spend.exchangeVendor,
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.primary
            )
            spend.spendDate?.let { date ->
                Text(
                    text = date.take(10),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            spend.memo?.takeIf { it.isNotBlank() }?.let { m ->
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = m,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Spacer(modifier = Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                SatsText(
                    value = spend.totalSats,
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurface
                )
                Text(
                    text = "≈ $%.2f".format(netUsd),
                    style = mono.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            spend.saleFeesUsd?.let { fees ->
                Text(
                    text = "Selling fees: $%.2f".format(fees),
                    style = mono.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Text(
                text = "%.2f USD/BTC".format(spend.sellPriceUsd),
                style = mono.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            spend.referenceNumber?.let { ref ->
                Text(
                    text = "Ref: $ref",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Spacer(modifier = Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                TextButton(onClick = { expanded = !expanded }) {
                    Text(if (expanded) "Hide breakdown" else "Breakdown")
                }
                TextButton(onClick = onEdit) { Text("Edit") }
                TextButton(onClick = onUndo) { Text("Undo") }
            }
            if (expanded) {
                Spacer(modifier = Modifier.height(8.dp))
                val disposals = spend.utxoDisposals
                if (disposals.isNullOrEmpty()) {
                    Text(
                        text = "No per-UTXO breakdown on this record.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                } else {
                    disposals.forEach { d ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = labels[d.utxoId] ?: "Unnamed coin",
                                    style = mono.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurface
                                )
                                d.costBasisUsd?.let { b ->
                                    Text(
                                        text = "Basis (this slice): $%.2f".format(b),
                                        style = mono.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                d.lots.forEach { lot ->
                                    val from = lot.purchaseId?.let { purchaseNames[it] } ?: "Manual basis"
                                    val bought = lot.acquiredAt?.take(10) ?: "no date"
                                    Text(
                                        text = "$from, $bought: ${formatSatsString(lot.sats)} sats, basis $%.2f".format(lot.basisUsd),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                            SatsText(
                                value = d.satsDisposed,
                                style = mono.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }
        }
    }
}

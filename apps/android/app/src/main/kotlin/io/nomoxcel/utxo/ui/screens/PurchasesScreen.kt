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
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.Wallet
import io.nomoxcel.utxo.ui.GlowCard
import io.nomoxcel.utxo.ui.SatsText
import io.nomoxcel.utxo.ui.parseDateToInstant
import io.nomoxcel.utxo.ui.theme.LocalMonoTypography
import java.time.Instant

/** Sort order for purchases by date (purchase_date). */
enum class PurchaseDateSortOrder { NewestFirst, OldestFirst }

private fun List<Purchase>.sortedByPurchaseDate(order: PurchaseDateSortOrder): List<Purchase> {
    val cmp = compareBy<Purchase> { parseDateToInstant(it.purchaseDate) ?: Instant.EPOCH }
    return when (order) {
        PurchaseDateSortOrder.NewestFirst -> sortedWith(cmp.reversed())
        PurchaseDateSortOrder.OldestFirst -> sortedWith(cmp)
    }
}

private fun normalizeDisplayDate(raw: String): String {
    val inst = parseDateToInstant(raw) ?: return raw.take(10)
    return inst.atOffset(java.time.ZoneOffset.UTC).toLocalDate().toString()
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun PurchasesScreen(
    loaded: Boolean,
    /** Another tab asked for the form. */
    openAdd: Boolean,
    onAddOpened: () -> Unit,
    purchases: List<Purchase>,
    wallets: List<Wallet>,
    utxos: List<Utxo>,
    purchaseGroups: List<PurchaseGroup>,
    isRefreshing: Boolean,
    onRefresh: () -> Unit,
    onAddPurchaseSubmit: (Purchase) -> Unit,
    onUpdatePurchase: (Purchase) -> Unit,
    onDeletePurchase: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    var showAddSheet by remember { mutableStateOf(false) }
    LaunchedEffect(openAdd) { if (openAdd) { showAddSheet = true; onAddOpened() } }
    var showEditPurchase by remember { mutableStateOf<Purchase?>(null) }
    var deleteConfirmId by remember { mutableStateOf<String?>(null) }
    var purchaseDateSortOrder by remember { mutableStateOf(PurchaseDateSortOrder.NewestFirst) }
    var filterYear by remember { mutableStateOf<String?>(null) }
    var filterExchange by remember { mutableStateOf<String?>(null) }
    var showFilters by remember { mutableStateOf(false) }

    fun resetFilters() {
        filterYear = null
        filterExchange = null
        purchaseDateSortOrder = PurchaseDateSortOrder.NewestFirst
    }

    val uniqueYears = remember(purchases) {
        purchases.map { it.purchaseDate.take(4) }.filter { it.length == 4 }.toSet().sortedDescending()
    }
    val uniqueExchanges = remember(purchases) {
        purchases.map { it.exchange }.filter { it.isNotBlank() }.toSet().sorted()
    }
    val filteredPurchases = remember(purchases, filterYear, filterExchange) {
        val year = filterYear
        val exchange = filterExchange
        purchases.filter { p ->
            (year == null || p.purchaseDate.startsWith(year)) &&
            (exchange == null || p.exchange == exchange)
        }
    }

    // Build groupId → wallet-name lookup once. Each card in the (potentially long) LazyColumn
    // used to do `utxos.find { groupId == gid }` + `wallets.find { id == wid }` on every
    // composition, which is O(U + W) per visible card and a clear hot path during scroll.
    val walletNameByGroupId = remember(utxos, wallets) {
        val walletNameById = wallets.associate { it.id to it.name }
        val map = HashMap<String, String>(utxos.size)
        for (u in utxos) {
            val gid = u.groupId ?: continue
            if (gid in map) continue
            val wid = u.walletId ?: continue
            walletNameById[wid]?.let { name -> map[gid] = name }
        }
        map
    }

    fun walletNameForPurchase(p: Purchase): String? {
        val gid = p.groupId ?: return null
        return walletNameByGroupId[gid]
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
                    text = "Purchases",
                    style = MaterialTheme.typography.titleLarge,
                    color = MaterialTheme.colorScheme.primary
                )
                if (purchases.isNotEmpty()) OutlinedButton(onClick = { showFilters = !showFilters }) {
                    Text(if (showFilters) "Hide filters" else "Filter")
                }
            }
            if (showFilters && purchases.isNotEmpty()) {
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
                            onClick = { purchaseDateSortOrder = PurchaseDateSortOrder.NewestFirst },
                            colors = if (purchaseDateSortOrder == PurchaseDateSortOrder.NewestFirst) {
                                ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.primary)
                            } else ButtonDefaults.outlinedButtonColors()
                        ) {
                            Text("Newest first")
                        }
                        OutlinedButton(
                            onClick = { purchaseDateSortOrder = PurchaseDateSortOrder.OldestFirst },
                            colors = if (purchaseDateSortOrder == PurchaseDateSortOrder.OldestFirst) {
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
                if (filteredPurchases.isEmpty()) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(16.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        when {
                            purchases.isNotEmpty() -> EmptyScreen("No purchases match your filters", "", "Clear filters", ::resetFilters)
                            loaded -> EmptyScreen("No purchases yet", "Add what you bought and what you paid.", "Add a purchase") { showAddSheet = true }
                            else -> NotHereYet()
                        }
                    }
                } else {
                    val sortedPurchases = filteredPurchases.sortedByPurchaseDate(purchaseDateSortOrder)
                    LazyColumn(
                        contentPadding = PaddingValues(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        items(sortedPurchases, key = { it.id }) { p ->
                            PurchaseCard(
                                purchase = p,
                                walletName = walletNameForPurchase(p),
                                onEdit = { showEditPurchase = p },
                                onDelete = { deleteConfirmId = p.id },
                                modifier = Modifier.animateItem()
                            )
                        }
                    }
                }
            }
        }

        if (purchases.isNotEmpty() || !loaded) FloatingActionButton(
            onClick = { showAddSheet = true },
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(16.dp),
            containerColor = MaterialTheme.colorScheme.primary,
            contentColor = MaterialTheme.colorScheme.onPrimary
        ) {
            Icon(Icons.Default.Add, contentDescription = "Add purchase")
        }
    }

    if (showAddSheet) {
        ModalBottomSheet(
            onDismissRequest = { showAddSheet = false },
            properties = ModalBottomSheetProperties(
                securePolicy = SecureFlagPolicy.Inherit,
                isFocusable = true,
                shouldDismissOnBackPress = true
            )
        ) {
            AddPurchaseSheet(
                onDismiss = { showAddSheet = false },
                onSubmit = { purchase ->
                    onAddPurchaseSubmit(purchase)
                    showAddSheet = false
                }
            )
        }
    }

    showEditPurchase?.let { p ->
        ModalBottomSheet(
            onDismissRequest = { showEditPurchase = null },
            properties = ModalBottomSheetProperties(
                securePolicy = SecureFlagPolicy.Inherit,
                isFocusable = true,
                shouldDismissOnBackPress = true
            )
        ) {
            EditPurchaseSheet(
                purchase = p,
                onDismiss = { showEditPurchase = null },
                onSubmit = { updated ->
                    onUpdatePurchase(updated)
                    showEditPurchase = null
                }
            )
        }
    }

    deleteConfirmId?.let { id ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { deleteConfirmId = null },
            title = { Text("Delete purchase?") },
            text = { Text("This will remove the purchase from the list.") },
            confirmButton = {
                androidx.compose.material3.Button(
                    onClick = {
                        onDeletePurchase(id)
                        deleteConfirmId = null
                    },
                    colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error)
                ) { Text("Delete") }
            },
            dismissButton = {
                OutlinedButton(onClick = { deleteConfirmId = null }) { Text("Cancel") }
            }
        )
    }
}

@Composable
private fun PurchaseCard(
    purchase: Purchase,
    walletName: String?,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier
) {
    val usdAtPurchase = purchase.btcAmountSats * (purchase.btcPriceUsd / 100_000_000.0)
    val mono = LocalMonoTypography.current
    GlowCard(modifier = modifier) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = purchase.exchange,
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.primary
                    )
                    Text(
                        text = normalizeDisplayDate(purchase.purchaseDate),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                Row {
                    OutlinedButton(onClick = onEdit, modifier = Modifier.padding(end = 4.dp)) {
                        Text("Edit")
                    }
                    OutlinedButton(
                        onClick = onDelete,
                        colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)
                    ) {
                        Text("Delete")
                    }
                }
            }
            Spacer(modifier = Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                SatsText(
                    value = purchase.btcAmountSats,
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurface
                )
                Text(
                    text = "≈ $%.2f".format(usdAtPurchase),
                    style = mono.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            purchase.referenceNumber?.let { ref ->
                Text(
                    text = "Ref: $ref",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            walletName?.let { w ->
                Text(
                    text = "Wallet: $w",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }
}

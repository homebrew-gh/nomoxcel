package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import io.nomoxcel.utxo.data.Fund
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.Transfer
import io.nomoxcel.utxo.data.movesBehind
import io.nomoxcel.utxo.data.server.Taken
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.Wallet
import io.nomoxcel.utxo.data.unassignedPurchases
import io.nomoxcel.utxo.data.UnassignedPurchase
import io.nomoxcel.utxo.ui.GlowCard
import io.nomoxcel.utxo.ui.SatsText
import io.nomoxcel.utxo.ui.PurchasesByGroupId
import io.nomoxcel.utxo.ui.byGroupId
import io.nomoxcel.utxo.ui.formatSatsString
import io.nomoxcel.utxo.ui.holdingPeriod
import io.nomoxcel.utxo.ui.parseDateToInstant
import io.nomoxcel.utxo.ui.utxoCostBasisPerBtc
import io.nomoxcel.utxo.ui.utxoCostBasisUsd
import io.nomoxcel.utxo.ui.theme.LocalMonoTypography
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Sort order for UTXOs by date (received_at). */
enum class UtxoDateSortOrder { NewestFirst, OldestFirst }

private fun List<Utxo>.sortedByDate(order: UtxoDateSortOrder): List<Utxo> {
    val cmp = compareBy<Utxo> { parseDateToInstant(it.receivedAt) ?: Instant.EPOCH }
        .thenBy { it.id }
    return when (order) {
        UtxoDateSortOrder.NewestFirst -> sortedWith(cmp.reversed())
        UtxoDateSortOrder.OldestFirst -> sortedWith(cmp)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UTXOScreen(
    purchases: List<Purchase>,
    utxos: List<Utxo>,
    wallets: List<Wallet>,
    funds: List<Fund>,
    purchaseGroups: List<PurchaseGroup>,
    btcPriceUsd: Double?,
    isRefreshing: Boolean,
    loaded: Boolean,
    onAddPurchase: () -> Unit,
    onRefresh: () -> Unit,
    transfers: List<Transfer>,
    /** Runs on the server. Answers with what went wrong, or null when it was done. */
    onAssign: suspend (taken: List<Taken>, feesSats: Long, address: String?, label: String?, receivedAt: String?, walletId: String, fundId: String?) -> String?,
    onUpdateUtxo: (Utxo) -> Unit,
    onDeleteUtxo: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    var showAssignSheet by remember { mutableStateOf(false) }
    var selectedPurchaseIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var showEditUtxo by remember { mutableStateOf<Utxo?>(null) }
    var deleteConfirmUtxoId by remember { mutableStateOf<String?>(null) }
    var expandedUtxoIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var selectedWalletFilter by remember { mutableStateOf<String?>(null) }
    var selectedFundFilter by remember { mutableStateOf<String?>(null) }
    var utxoDateSortOrder by remember { mutableStateOf(UtxoDateSortOrder.NewestFirst) }
    var showFilters by remember { mutableStateOf(false) }

    // Precompute groupId → purchases once per `purchases` change. Each per-UTXO helper that used
    // to call `purchases.filter { groupId == gid }` now does an O(1) map lookup, eliminating the
    // O(N×M) hit during scroll/recomposition.
    val purchasesByGroupId = remember(purchases, purchaseGroups) { purchases.byGroupId(purchaseGroups) }

    val unassigned = remember(purchases, purchaseGroups) {
        unassignedPurchases(purchases, purchaseGroups)
    }

    val fundOptions = remember(utxos, funds) {
        val fundIdsOnUtxos = utxos.mapNotNull { it.fundId }.distinct()
        funds + fundIdsOnUtxos
            .filter { id -> funds.none { it.id == id } }
            .map { id -> Fund(id = id, name = "Fund: $id") }
    }

    val walletsToShow = remember(wallets, utxos, selectedWalletFilter, selectedFundFilter) {
        when {
            selectedWalletFilter != null -> wallets.filter { it.id == selectedWalletFilter }
            selectedFundFilter != null -> wallets.filter { w ->
                utxos.any { it.walletId == w.id && it.fundId == selectedFundFilter }
            }
            // An archived wallet is out of the way unless it still holds something.
            else -> wallets.filter { w -> w.archivedAt == null || utxos.any { it.walletId == w.id } }
        }
    }

    val utxosByWalletId = remember(utxos, selectedFundFilter, utxoDateSortOrder) {
        val fundIdFilter = selectedFundFilter
        val filtered = if (fundIdFilter == null) utxos else utxos.filter { it.fundId == fundIdFilter }
        filtered
            .groupBy { it.walletId ?: "" }
            .mapValues { (_, list) -> list.sortedByDate(utxoDateSortOrder) }
    }

    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "UTXO",
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.primary
            )
            if (utxos.isNotEmpty()) OutlinedButton(onClick = { showFilters = !showFilters }) {
                Text(if (showFilters) "Hide filters" else "Filter")
            }
        }

        PullToRefreshBox(
            isRefreshing = isRefreshing,
            onRefresh = onRefresh,
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f, fill = true),
        ) {
        LazyColumn(
            modifier = Modifier.fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 0.dp)
        ) {
            // Before the first coin there is one thing to do: add a purchase, then assign it.
            if (utxos.isEmpty() && purchases.isEmpty()) {
                item(key = "utxo-none") {
                    if (loaded) EmptyScreen("No coins yet", "They are made from your purchases, so add one first.", "Add a purchase", onAddPurchase) else NotHereYet()
                }
                return@LazyColumn
            }
            item(key = "utxo-unassigned-section") {
                Column {
                    Text(
                        text = if (utxos.isEmpty() && unassigned.isNotEmpty()) "No coins yet" else "Unassigned purchases",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.primary
                    )
                    if (utxos.isEmpty() && unassigned.isNotEmpty()) {
                        Text("Choose the purchases that make up a coin in your wallet.", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    if (unassigned.isEmpty()) {
                        Text(
                            text = "No unassigned purchases. Add purchases in the Purchases tab.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    } else {
                        OutlinedButton(
                            onClick = { selectedPurchaseIds = unassigned.map { it.purchase.id }.toSet() },
                            modifier = Modifier.padding(bottom = 8.dp)
                        ) {
                            Text("Select all")
                        }
                        unassigned.forEach { entry ->
                            val p = entry.purchase
                            val checked = selectedPurchaseIds.contains(p.id)
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.padding(vertical = 4.dp)
                            ) {
                                Checkbox(
                                    checked = checked,
                                    onCheckedChange = { sel ->
                                        selectedPurchaseIds = if (sel) selectedPurchaseIds + p.id
                                        else selectedPurchaseIds - p.id
                                    }
                                )
                                Column {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(
                                            text = "${p.exchange} — ",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSurface
                                        )
                                        SatsText(
                                            value = entry.unassignedSats,
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSurface
                                        )
                                        if (entry.unassignedSats < p.btcAmountSats) {
                                            Text(
                                                text = " left of ",
                                                style = MaterialTheme.typography.bodyMedium,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant
                                            )
                                            SatsText(
                                                value = p.btcAmountSats,
                                                style = MaterialTheme.typography.bodyMedium,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant
                                            )
                                        }
                                    }
                                }
                            }
                        }
                        Button(
                            onClick = {
                                if (selectedPurchaseIds.isEmpty()) return@Button
                                showAssignSheet = true
                            },
                            modifier = Modifier.padding(top = 8.dp)
                        ) {
                            Text("Assign purchases")
                        }
                    }
                    Spacer(modifier = Modifier.height(24.dp))
                    HorizontalDivider()
                    Spacer(modifier = Modifier.height(16.dp))
                }
            }

            if (wallets.isEmpty()) {
                item(key = "utxo-no-wallets") {
                    Text(
                        text = "No wallets. Add wallets in Settings → Wallet config.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            } else {
                if (showFilters) {
                    item(key = "utxo-filters") {
                        UtxoFilterSection(
                            wallets = wallets,
                            fundOptions = fundOptions,
                            selectedWalletFilter = selectedWalletFilter,
                            onSelectWalletFilter = { selectedWalletFilter = it },
                            selectedFundFilter = selectedFundFilter,
                            onSelectFundFilter = { selectedFundFilter = it },
                            sortOrder = utxoDateSortOrder,
                            onSortOrderChange = { utxoDateSortOrder = it }
                        )
                    }
                }

                walletsToShow.forEach { wallet ->
                    val utxosInWallet = utxosByWalletId[wallet.id].orEmpty()
                    if (utxosInWallet.isEmpty() && (selectedWalletFilter != null || selectedFundFilter != null)) return@forEach

                    item(key = "utxo-wallet-header-${wallet.id}") {
                        Column {
                            Text(
                                text = if (wallet.archivedAt == null) wallet.name else "${wallet.name} (archived)",
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.primary
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                        }
                    }

                    items(
                        items = utxosInWallet,
                        key = { it.id }
                    ) { u ->
                        UtxoCardItem(
                            utxo = u,
                            purchasesByGroupId = purchasesByGroupId,
                            funds = funds,
                            transfers = transfers,
                            btcPriceUsd = btcPriceUsd,
                            expanded = expandedUtxoIds.contains(u.id),
                            onToggleExpanded = {
                                expandedUtxoIds = if (expandedUtxoIds.contains(u.id)) {
                                    expandedUtxoIds - u.id
                                } else {
                                    expandedUtxoIds + u.id
                                }
                            },
                            onEdit = { showEditUtxo = u },
                            onDelete = { deleteConfirmUtxoId = u.id }
                        )
                    }
                }
            }
        }
        }
    }

    if (showAssignSheet) {
        ModalBottomSheet(
            onDismissRequest = { showAssignSheet = false },
            properties = ModalBottomSheetProperties(
                securePolicy = SecureFlagPolicy.Inherit,
                isFocusable = true,
                shouldDismissOnBackPress = true
            )
        ) {
            AssignPurchasesSheet(
                rows = unassigned.filter { it.purchase.id in selectedPurchaseIds },
                wallets = wallets.filter { it.archivedAt == null },
                funds = funds,
                onDismiss = { showAssignSheet = false },
                onAssign = onAssign,
                onDone = {
                    selectedPurchaseIds = emptySet()
                    showAssignSheet = false
                }
            )
        }
    }

    showEditUtxo?.let { u ->
        ModalBottomSheet(
            onDismissRequest = { showEditUtxo = null },
            properties = ModalBottomSheetProperties(
                securePolicy = SecureFlagPolicy.Inherit,
                isFocusable = true,
                shouldDismissOnBackPress = true
            )
        ) {
            EditUtxoSheet(
                utxo = u,
                wallets = wallets.filter { it.archivedAt == null || it.id == u.walletId },
                funds = funds,
                onDismiss = { showEditUtxo = null },
                onSubmit = { updated ->
                    onUpdateUtxo(updated)
                    showEditUtxo = null
                }
            )
        }
    }

    deleteConfirmUtxoId?.let { id ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { deleteConfirmUtxoId = null },
            title = { Text("Delete UTXO?") },
            text = { Text("This removes the coin, and its purchases can be assigned again.") },
            confirmButton = {
                Button(
                    onClick = {
                        onDeleteUtxo(id)
                        deleteConfirmUtxoId = null
                    },
                    colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error)
                ) {
                    Text("Delete")
                }
            },
            dismissButton = {
                OutlinedButton(onClick = { deleteConfirmUtxoId = null }) {
                    Text("Cancel")
                }
            }
        )
    }
}

@Composable
private fun UtxoFilterSection(
    wallets: List<Wallet>,
    fundOptions: List<Fund>,
    selectedWalletFilter: String?,
    onSelectWalletFilter: (String?) -> Unit,
    selectedFundFilter: String?,
    onSelectFundFilter: (String?) -> Unit,
    sortOrder: UtxoDateSortOrder,
    onSortOrderChange: (UtxoDateSortOrder) -> Unit,
) {
    Column {
        Text(
            text = "Wallet",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.height(8.dp))
        Row(
            modifier = Modifier
                .horizontalScroll(rememberScrollState())
                .padding(vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            FilterChip(
                selected = selectedWalletFilter == null,
                onClick = { onSelectWalletFilter(null) },
                label = { Text("All") }
            )
            wallets.forEach { w ->
                FilterChip(
                    selected = selectedWalletFilter == w.id,
                    onClick = { onSelectWalletFilter(w.id) },
                    label = { Text(w.name) }
                )
            }
        }
        Spacer(modifier = Modifier.height(12.dp))
        Text(
            text = "Fund",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.height(8.dp))
        Row(
            modifier = Modifier
                .horizontalScroll(rememberScrollState())
                .padding(vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            FilterChip(
                selected = selectedFundFilter == null,
                onClick = { onSelectFundFilter(null) },
                label = { Text("All") }
            )
            fundOptions.forEach { f ->
                FilterChip(
                    selected = selectedFundFilter == f.id,
                    onClick = { onSelectFundFilter(f.id) },
                    label = { Text(f.name) }
                )
            }
        }
        Spacer(modifier = Modifier.height(16.dp))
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
                onClick = { onSortOrderChange(UtxoDateSortOrder.NewestFirst) },
                colors = if (sortOrder == UtxoDateSortOrder.NewestFirst) {
                    ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.primary)
                } else ButtonDefaults.outlinedButtonColors()
            ) {
                Text("Newest first")
            }
            OutlinedButton(
                onClick = { onSortOrderChange(UtxoDateSortOrder.OldestFirst) },
                colors = if (sortOrder == UtxoDateSortOrder.OldestFirst) {
                    ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.primary)
                } else ButtonDefaults.outlinedButtonColors()
            ) {
                Text("Oldest first")
            }
        }
        Spacer(modifier = Modifier.height(16.dp))
    }
}

@Composable
private fun UtxoCardItem(
    utxo: Utxo,
    purchasesByGroupId: PurchasesByGroupId,
    funds: List<Fund>,
    transfers: List<Transfer>,
    btcPriceUsd: Double?,
    expanded: Boolean,
    onToggleExpanded: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
) {
    val mono = LocalMonoTypography.current
    val holding = remember(utxo, purchasesByGroupId) { holdingPeriod(utxo, purchasesByGroupId) }
    val ltcgDays = holding.daysUntilAll
    val isLt = holding.isLong
    val costBasisTotal = utxoCostBasisUsd(utxo, purchasesByGroupId)
    val currentValueUsd = btcPriceUsd?.let { utxo.amountSats * (it / 100_000_000.0) }
    val unrealizedGain = if (currentValueUsd != null && costBasisTotal > 0) currentValueUsd - costBasisTotal else null

    GlowCard {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(
                            text = utxo.shownName,
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        val badgeColor = if (isLt) {
                            MaterialTheme.colorScheme.primary.copy(alpha = 0.15f)
                        } else {
                            MaterialTheme.colorScheme.error.copy(alpha = 0.15f)
                        }
                        val badgeTextColor = if (isLt) {
                            MaterialTheme.colorScheme.primary
                        } else {
                            MaterialTheme.colorScheme.error
                        }
                        val badgeText = when {
                            isLt -> "LTCG"
                            holding.isMixed -> "PART LTCG"
                            ltcgDays == null -> ""
                            ltcgDays <= 30 -> "${ltcgDays}d"
                            else -> "STCG"
                        }
                        if (badgeText.isNotEmpty()) {
                            Text(
                                text = badgeText,
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = badgeTextColor,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(4.dp))
                                    .background(badgeColor)
                                    .padding(horizontal = 5.dp, vertical = 1.dp)
                            )
                        }
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        SatsText(
                            value = utxo.amountSats,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        unrealizedGain?.let { gain ->
                            val gainColor = if (gain >= 0) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error
                            val sign = if (gain >= 0) "+" else ""
                            Text(
                                text = "${sign}${"$%.0f".format(gain)}",
                                style = mono.bodySmall,
                                color = gainColor
                            )
                        }
                    }
                }
                OutlinedButton(onClick = onToggleExpanded) {
                    Text(if (expanded) "Hide" else "Details")
                }
            }
            if (expanded) {
                Spacer(modifier = Modifier.height(8.dp))
                val constituting = utxo.groupId?.let { gid -> purchasesByGroupId[gid] }.orEmpty()
                val fundName = utxo.fundId?.let { fid -> funds.find { it.id == fid }?.name ?: "Fund: $fid" } ?: "—"
                Text("Current value (USD): ${currentValueUsd?.let { "$%.2f".format(it) } ?: "—"}", style = mono.bodySmall)
                val costBasisPerBtc = utxoCostBasisPerBtc(utxo, purchasesByGroupId)
                Text("Cost basis (\$/BTC): ${"$%.2f".format(costBasisPerBtc)}", style = mono.bodySmall)
                unrealizedGain?.let { gain ->
                    val gainLabel = if (gain >= 0) "Unrealized gain" else "Unrealized loss"
                    val gainColor = if (gain >= 0) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error
                    Text(
                        "$gainLabel: ${"$%.2f".format(kotlin.math.abs(gain))}",
                        style = mono.bodySmall,
                        color = gainColor
                    )
                }
                when {
                    holding.isMixed -> Text(
                        "Holding period: ${formatSatsString(holding.longSats)} of ${formatSatsString(holding.totalSats)} sats are LTCG" + (ltcgDays?.let { ", all of it in $it day${if (it != 1L) "s" else ""}" } ?: ""),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    isLt -> Text("Holding period: LTCG eligible", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                    ltcgDays == null -> Text("Holding period: unknown (no date)", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    else -> Text("LTCG in $ltcgDays day${if (ltcgDays != 1L) "s" else ""}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                Text("Address: ${utxo.address ?: "—"}", style = MaterialTheme.typography.bodySmall)
                Text("Fund: $fundName", style = MaterialTheme.typography.bodySmall)
                val purchasesShownMax = 10
                val purchasesText = if (constituting.isEmpty()) "—" else {
                    val shown = constituting.take(purchasesShownMax).joinToString {
                        "${it.purchase.exchange} ${formatSatsString(it.receivedSats)} sats"
                    }
                    if (constituting.size <= purchasesShownMax) shown else "$shown … and ${constituting.size - purchasesShownMax} more"
                }
                Text("Purchases: $purchasesText", style = MaterialTheme.typography.bodySmall)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Fees: ", style = MaterialTheme.typography.bodySmall)
                    SatsText(value = utxo.feesSats ?: 0L, style = MaterialTheme.typography.bodySmall)
                }
                Text("Received: ${utxo.receivedAt?.take(10) ?: "—"}", style = MaterialTheme.typography.bodySmall)
                Text("Transaction: ${if (utxo.txid == "pending") "—" else "${utxo.txid}:${utxo.vout}"}", style = MaterialTheme.typography.bodySmall)
                movesBehind(utxo.id, transfers).forEach { t ->
                    val from = t.sources.mapNotNull { it.walletName }.distinct().joinToString(", ").ifEmpty { "another wallet" }
                    Text(
                        "Moved ${t.date.take(10)} from $from, ${t.sources.size} coin${if (t.sources.size == 1) "" else "s"}",
                        style = MaterialTheme.typography.bodySmall
                    )
                }
                Spacer(modifier = Modifier.height(12.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = onEdit) {
                        Text("Edit")
                    }
                    OutlinedButton(
                        onClick = onDelete,
                        colors = ButtonDefaults.outlinedButtonColors(
                            contentColor = MaterialTheme.colorScheme.error
                        )
                    ) {
                        Text("Delete")
                    }
                }
            }
        }
    }
}

@Composable
private fun AssignPurchasesSheet(
    rows: List<UnassignedPurchase>,
    wallets: List<Wallet>,
    funds: List<Fund>,
    onDismiss: () -> Unit,
    onAssign: suspend (taken: List<Taken>, feesSats: Long, address: String?, label: String?, receivedAt: String?, walletId: String, fundId: String?) -> String?,
    onDone: () -> Unit,
) {
    var receivedInputs by rememberSaveable(rows) {
        mutableStateOf(rows.associate { it.purchase.id to "" })
    }
    var useAllUnassigned by rememberSaveable(rows) {
        mutableStateOf(emptySet<String>())
    }
    var feesInput by rememberSaveable(rows) { mutableStateOf("0") }
    var address by rememberSaveable { mutableStateOf("") }
    var label by rememberSaveable { mutableStateOf("") }
    var receivedAt by rememberSaveable { mutableStateOf("") }
    var selectedWalletId by rememberSaveable { mutableStateOf("") }
    var selectedFundId by rememberSaveable { mutableStateOf<String?>(null) }
    var error by rememberSaveable { mutableStateOf<String?>(null) }
    val slashDateFmt = remember { DateTimeFormatter.ofPattern("yyyy/MM/dd") }
    val assignSheetScroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }

    val totalGrossSats = rows.sumOf { row ->
        (receivedInputs[row.purchase.id]?.trim()?.toLongOrNull()?.coerceAtLeast(0L) ?: 0L)
    }
    val feesSats = feesInput.trim().toLongOrNull()?.coerceAtLeast(0L) ?: 0L
    val utxoAmountSats = (totalGrossSats - feesSats).coerceAtLeast(0L)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(assignSheetScroll)
            .navigationBarsPadding()
            .imePadding()
            .padding(24.dp)
    ) {
        Text("Assign purchases to new UTXO", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.height(8.dp))
        Text(
            "Enter the sats taken from each purchase for this UTXO (the full amount, before fees). Network fees are separate; the UTXO amount equals total sats taken minus fees.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(16.dp))
        rows.forEach { row ->
            val gross = receivedInputs[row.purchase.id]?.trim()?.toLongOrNull()?.coerceAtLeast(0L) ?: 0L
            val remainingAfter = if (gross > 0L) {
                (row.unassignedSats - gross).coerceAtLeast(0L)
            } else {
                row.unassignedSats
            }
            OutlinedTextField(
                value = receivedInputs[row.purchase.id] ?: "",
                onValueChange = { value ->
                    useAllUnassigned = useAllUnassigned - row.purchase.id
                    receivedInputs = receivedInputs + (row.purchase.id to value.filter { it.isDigit() })
                    error = null
                },
                label = { Text("${row.purchase.exchange} sats from purchase") },
                supportingText = {
                    Column {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("Unassigned: ")
                            SatsText(value = row.unassignedSats, style = MaterialTheme.typography.bodySmall)
                        }
                        if (gross > 0L) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("After this UTXO: ")
                                SatsText(value = remainingAfter, style = MaterialTheme.typography.bodySmall)
                                Text(" left to assign")
                            }
                        }
                    }
                },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.fillMaxWidth(),
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(top = 4.dp, bottom = 8.dp),
            ) {
                Checkbox(
                    checked = row.purchase.id in useAllUnassigned,
                    onCheckedChange = { checked ->
                        useAllUnassigned = if (checked) {
                            useAllUnassigned + row.purchase.id
                        } else {
                            useAllUnassigned - row.purchase.id
                        }
                        if (checked) {
                            receivedInputs = receivedInputs + (row.purchase.id to row.unassignedSats.toString())
                        }
                        error = null
                    },
                )
                Text(
                    "Use all unassigned sats",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("UTXO amount (sum of purchases − fees): ", style = MaterialTheme.typography.bodyMedium)
            SatsText(value = utxoAmountSats, style = MaterialTheme.typography.bodyMedium)
        }
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = feesInput,
            onValueChange = { feesInput = it.filter { ch -> ch.isDigit() }; error = null },
            label = { Text("Network fees (sats)") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = address,
            onValueChange = { address = it },
            label = { Text("Address (optional)") },
            placeholder = { Text("bc1q...") },
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = label,
            onValueChange = { label = it },
            label = { Text("Label (optional)") },
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(12.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedTextField(
                value = receivedAt,
                onValueChange = { receivedAt = it },
                label = { Text("Date received (optional)") },
                placeholder = { Text("YYYY/MM/DD or YYYY-MM-DD") },
                modifier = Modifier.weight(1f)
            )
            TextButton(
                onClick = {
                    receivedAt = LocalDate.now(ZoneId.systemDefault()).format(slashDateFmt)
                    error = null
                }
            ) { Text("Today") }
        }
        Spacer(Modifier.height(12.dp))
        Text("Wallet", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(4.dp))
        if (wallets.isEmpty()) {
            Text("No wallets. Add one in Settings.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            wallets.forEach { w ->
                OutlinedButton(
                    onClick = { selectedWalletId = w.id; error = null },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(if (selectedWalletId == w.id) "✓ ${w.name}" else w.name)
                }
            }
        }
        Spacer(Modifier.height(12.dp))
        Text("Fund (optional)", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(4.dp))
        OutlinedButton(
            onClick = { selectedFundId = null; error = null },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text(if (selectedFundId == null) "✓ None" else "None")
        }
        funds.forEach { f ->
            OutlinedButton(
                onClick = { selectedFundId = f.id; error = null },
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(if (selectedFundId == f.id) "✓ ${f.name}" else f.name)
            }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
        Spacer(Modifier.height(16.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            OutlinedButton(onClick = onDismiss) { Text("Cancel") }
            Spacer(Modifier.width(8.dp))
            Button(
                enabled = !busy,
                onClick = {
                    val grossAllocations = rows.mapNotNull { row ->
                        val value = receivedInputs[row.purchase.id]?.trim()?.toLongOrNull() ?: return@mapNotNull null
                        if (value <= 0L) return@mapNotNull null
                        row to value
                    }
                    val parsedFees = feesInput.trim().toLongOrNull()
                    val totalGross = grossAllocations.sumOf { it.second }
                    val fee = parsedFees?.coerceAtLeast(0L) ?: 0L
                    for ((row, gross) in grossAllocations) {
                        if (gross > row.unassignedSats) {
                            error = "${row.purchase.exchange}: exceeds unassigned sats"
                            return@Button
                        }
                    }
                    when {
                        grossAllocations.isEmpty() -> error = "Enter sats from at least one purchase"
                        parsedFees == null || parsedFees < 0 -> error = "Enter valid network fees (sats)"
                        totalGross <= 0 -> error = "Enter valid sats"
                        fee >= totalGross -> error = "Network fees must be less than the total sats taken from purchases"
                        selectedWalletId.isBlank() -> error = "Select a wallet"
                        receivedAt.isNotBlank() && parseDateToInstant(receivedAt) == null -> error = "Use YYYY-MM-DD for the date"
                        else -> {
                            busy = true
                            error = null
                            scope.launch {
                                error = onAssign(
                                    grossAllocations.map { Taken(it.first.purchase.id, it.second) },
                                    parsedFees,
                                    address.trim().takeIf { it.isNotBlank() },
                                    label.trim().takeIf { it.isNotBlank() },
                                    receivedAt.trim().takeIf { it.isNotBlank() },
                                    selectedWalletId,
                                    selectedFundId,
                                )
                                busy = false
                                if (error == null) onDone()
                            }
                        }
                    }
                }
            ) { Text(if (busy) "Assigning…" else "Confirm") }
        }
    }
}

@Composable
private fun EditUtxoSheet(
    utxo: Utxo,
    wallets: List<Wallet>,
    funds: List<Fund>,
    onDismiss: () -> Unit,
    onSubmit: (Utxo) -> Unit,
) {
    var address by rememberSaveable(utxo.id) { mutableStateOf(utxo.address ?: "") }
    var label by rememberSaveable(utxo.id) { mutableStateOf(utxo.label ?: "") }
    var receivedAt by rememberSaveable(utxo.id) { mutableStateOf(utxo.receivedAt?.take(10) ?: "") }
    var walletId by rememberSaveable(utxo.id) { mutableStateOf(utxo.walletId ?: "") }
    var fundId by rememberSaveable(utxo.id) { mutableStateOf(utxo.fundId ?: "") }
    var error by rememberSaveable { mutableStateOf<String?>(null) }
    val editSheetScroll = rememberScrollState()
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(editSheetScroll)
            .padding(24.dp)
    ) {
        Text("Edit UTXO", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.height(16.dp))
        androidx.compose.material3.OutlinedTextField(value = address, onValueChange = { address = it }, label = { Text("Address") }, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(12.dp))
        androidx.compose.material3.OutlinedTextField(value = label, onValueChange = { label = it }, label = { Text("Label") }, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(12.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Amount, from its purchases: ", style = MaterialTheme.typography.bodyMedium)
            SatsText(value = utxo.amountSats, style = MaterialTheme.typography.bodyMedium)
        }
        Spacer(Modifier.height(12.dp))
        androidx.compose.material3.OutlinedTextField(value = receivedAt, onValueChange = { receivedAt = it }, label = { Text("Date received") }, placeholder = { Text("YYYY-MM-DD") }, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(12.dp))
        wallets.forEach { w ->
            Button(onClick = { walletId = w.id }, modifier = Modifier.fillMaxWidth()) { Text(if (walletId == w.id) "✓ ${w.name}" else w.name) }
        }
        Spacer(Modifier.height(12.dp))
        Text("Fund", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(4.dp))
        Button(onClick = { fundId = "" }, modifier = Modifier.fillMaxWidth()) { Text(if (fundId.isEmpty()) "✓ None" else "None") }
        funds.forEach { f ->
            Button(onClick = { fundId = f.id }, modifier = Modifier.fillMaxWidth()) { Text(if (fundId == f.id) "✓ ${f.name}" else f.name) }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
        Spacer(Modifier.height(16.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            OutlinedButton(onClick = onDismiss) { Text("Cancel") }
            Spacer(Modifier.height(8.dp))
            Button(
                onClick = {
                    if (receivedAt.isNotBlank() && parseDateToInstant(receivedAt) == null) {
                        error = "Use YYYY-MM-DD for the date"
                        return@Button
                    }
                    onSubmit(
                        utxo.copy(
                            address = address.trim().takeIf { it.isNotBlank() },
                            label = label.trim().takeIf { it.isNotBlank() },
                            receivedAt = receivedAt.trim().takeIf { it.isNotBlank() },
                            walletId = walletId.takeIf { it.isNotBlank() },
                            fundId = fundId.takeIf { it.isNotBlank() }
                        )
                    )
                }
            ) { Text("Save") }
        }
    }
}

package io.nomoxcel.utxo.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Receipt
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.BottomAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.ui.theme.JetBrainsMono
import io.nomoxcel.utxo.data.AmberRelayRepository
import io.nomoxcel.utxo.data.BtcUsdHistoryPoint
import io.nomoxcel.utxo.data.Fund
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.RelayRepository
import io.nomoxcel.utxo.data.SecurePrefs
import io.nomoxcel.utxo.data.SavingsGoal
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.TaxProfile
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.Wallet
import io.nomoxcel.utxo.data.sync.RelayPublishOutbox
import io.nomoxcel.utxo.ui.screens.NetworkDataScreen
import io.nomoxcel.utxo.ui.screens.PurchasesScreen
import io.nomoxcel.utxo.ui.screens.SetPinSheet
import io.nomoxcel.utxo.ui.screens.SettingsScreen
import io.nomoxcel.utxo.ui.screens.SpendsScreen
import io.nomoxcel.utxo.ui.screens.SummaryScreen
import io.nomoxcel.utxo.ui.screens.SavingsGoalsScreen
import io.nomoxcel.utxo.ui.screens.TaxImpactCalculatorScreen
import io.nomoxcel.utxo.ui.screens.TaxProfileScreen
import io.nomoxcel.utxo.ui.screens.InsightTool
import io.nomoxcel.utxo.ui.screens.ToolsHubScreen
import io.nomoxcel.utxo.ui.screens.WealthProjectorScreen
import io.nomoxcel.utxo.ui.screens.UTXOScreen
import android.util.Log
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.collectAsState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale

private val btcPriceFormat = DecimalFormat("#,##0.00", DecimalFormatSymbols.getInstance(Locale.US))

sealed class MainTab(val title: String, val route: String) {
    data object Summary : MainTab("Summary", "summary")
    data object BuySpend : MainTab("Buy/Spend", "purchases")
    data object UTXO : MainTab("UTXO", "utxo")
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun MainAppScaffold(
    relayUrls: List<String>,
    onSaveRelays: (List<String>) -> Unit,
    repository: RelayRepository,
    btcPriceUsd: Double?,
    fetchBtcHistory: suspend (minStartTimeMillis: Long) -> List<BtcUsdHistoryPoint>?,
    themeMode: String,
    onThemeModeChange: (String) -> Unit,
    prefs: SecurePrefs,
    /**
     * Monotonically increases each time `MainActivity.onResume` detects the cached data has
     * aged past the user's chosen retention window. Initial value 0 means "no expiry yet".
     */
    dataExpiryTrigger: Int,
    /**
     * Durable outbox for signed kind-30078 events. Drives the "syncing N…" indicator in the
     * top bar and the "Some changes failed to sync — Retry" snackbar via [RelayPublishOutbox.deadEvents].
     */
    publishOutbox: RelayPublishOutbox,
    /**
     * Process-lifetime [CoroutineScope] used for background publish jobs that must outlive
     * recompositions. The composition-scoped `rememberCoroutineScope()` is only used here for
     * UI-only work (refresh, navigation, snackbars from the user's own taps).
     */
    publishScope: CoroutineScope,
    relayInsecureTls: Boolean,
    onRelayInsecureTlsChange: (Boolean) -> Unit,
    onChangeRelay: () -> Unit,
    onLogout: () -> Unit,
    modifier: Modifier = Modifier
) {
    val pagerState = rememberPagerState(pageCount = { 3 }, initialPage = 0)
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    val refreshMutex = remember { Mutex() }

    var purchases by remember { mutableStateOf<List<Purchase>>(emptyList()) }
    var utxos by remember { mutableStateOf<List<Utxo>>(emptyList()) }
    var wallets by remember { mutableStateOf<List<Wallet>>(emptyList()) }
    var funds by remember { mutableStateOf<List<Fund>>(emptyList()) }
    var purchaseGroups by remember { mutableStateOf<List<PurchaseGroup>>(emptyList()) }
    var spends by remember { mutableStateOf<List<Spend>>(emptyList()) }
    var taxProfile by remember { mutableStateOf<TaxProfile?>(null) }
    var savingsGoals by remember { mutableStateOf<List<SavingsGoal>>(emptyList()) }
    var insightSaving by remember { mutableStateOf(false) }
    var relayConnected by remember { mutableStateOf<Boolean?>(null) }
    var relayError by remember { mutableStateOf<String?>(null) }
    /**
     * Foreground-blocking modal — only used by [assignPurchasesToUtxo], which fans out to three
     * back-to-back encrypted publishes (utxos + purchase_groups + purchases) that produce
     * intermediate states a user shouldn't be able to interact with mid-flight. All other
     * mutations are optimistic + outbox-backed and never set this.
     */
    var isAssigning by remember { mutableStateOf(false) }
    var isRelayRefreshing by remember { mutableStateOf(false) }
    val outboxPendingCount by publishOutbox.pendingCount.collectAsState()

    /**
     * Reload lists from the relay. When [silent] is true, skips the pull-to-refresh style indicator
     * (used after optimistic UI updates while outbox + relay catch up).
     *
     * Performs a SINGLE relay round-trip via [RelayRepository.fetchAllAppData] and decodes every
     * list from that one snapshot. This avoids the previous fan-out (6× WebSocket connections in
     * nsec mode, 6× concurrent Amber decrypts in Amber mode) which was causing individual lists
     * (UTXOs in particular) to silently fail to load on app start.
     *
     * Per-list failures are surfaced via the snackbar instead of being silently swallowed, so a
     * partial fetch never shows blank tabs with no explanation.
     */
    fun refreshData(silent: Boolean = false) {
        (repository as? AmberRelayRepository)?.invalidateCache()
        scope.launch {
            refreshMutex.withLock {
                if (!silent) isRelayRefreshing = true
                try {
                    val snapshotResult = withContext(Dispatchers.IO) { repository.fetchAllAppData() }
                    if (snapshotResult.isFailure) {
                        val e = snapshotResult.exceptionOrNull()
                        Log.e("MainScaffold", "refreshData: fetchAllAppData failed", e)
                        relayConnected = false
                        relayError = "Could not connect to relay. Check the URL for errors.\n${e?.message ?: ""}"
                        return@withLock
                    }
                    val snap = snapshotResult.getOrThrow()
                    val perList = listOf(
                        "purchases" to snap.purchases,
                        "UTXOs" to snap.utxos,
                        "wallets" to snap.wallets,
                        "funds" to snap.funds,
                        "purchase groups" to snap.purchaseGroups,
                        "spends" to snap.spends,
                        "savings goals" to snap.savingsGoals,
                    )
                    relayConnected = true

                    if (perList.all { it.second.isFailure }) {
                        val firstError = perList.firstNotNullOfOrNull { it.second.exceptionOrNull() }
                        relayError = "Could not connect to relay. Check the URL for errors.\n${firstError?.message ?: ""}"
                    } else {
                        relayError = null
                    }

                    snap.purchases.getOrNull()?.let { purchases = it }
                    snap.utxos.getOrNull()?.let { utxos = it }
                    snap.wallets.getOrNull()?.let { wallets = it }
                    snap.purchaseGroups.getOrNull()?.let { purchaseGroups = it }
                    snap.taxProfile.getOrNull()?.let { taxProfile = it }
                    snap.savingsGoals.getOrNull()?.let { savingsGoals = it }

                    val localFunds = prefs.getLocalFunds()
                    snap.funds.getOrNull()?.let { relayFunds ->
                        val relayIds = relayFunds.map { it.id }.toSet()
                        funds = relayFunds + localFunds.filter { it.id !in relayIds }
                    }

                    val localSpends = prefs.getLocalSpends()
                    snap.spends.getOrNull()?.let { relaySpends ->
                        val relaySpendIds = relaySpends.map { it.id }.toSet()
                        spends = relaySpends + localSpends.filter { it.id !in relaySpendIds }
                    }

                    val failed = perList.filter { it.second.isFailure }
                    if (failed.isNotEmpty() && !silent) {
                        for ((name, result) in failed) {
                            Log.w("MainScaffold", "refreshData: $name failed", result.exceptionOrNull())
                        }
                        val names = failed.joinToString(", ") { it.first }
                        val firstMsg = failed.first().second.exceptionOrNull()?.message?.take(120) ?: "unknown error"
                        scope.launch {
                            snackbarHostState.showSnackbar(
                                "Could not load $names: $firstMsg",
                                duration = SnackbarDuration.Long,
                            )
                        }
                    }

                    withContext(Dispatchers.IO) { repository.flushPublishOutbox() }
                } catch (e: Throwable) {
                    Log.e("MainScaffold", "refreshData: exception", e)
                    relayConnected = false
                    relayError = "Could not connect to relay. Check the URL for errors.\n${e.message ?: ""}"
                } finally {
                    if (!silent) isRelayRefreshing = false
                }
            }
        }
    }

    LaunchedEffect(Unit) { refreshData() }

    // Surface a sticky snackbar each time the outbox marks an entry "dead" (48 attempts
    // exhausted). The Retry action revives every dead row back to Pending and kicks the
    // drain — the typical case is a relay outage that lasted longer than the backoff schedule.
    LaunchedEffect(publishOutbox) {
        publishOutbox.deadEvents.collect {
            val res = snackbarHostState.showSnackbar(
                "Some changes couldn't be saved to relay",
                actionLabel = "Retry",
                duration = SnackbarDuration.Indefinite,
            )
            if (res == SnackbarResult.ActionPerformed) {
                publishScope.launch {
                    publishOutbox.retryDead()
                    runCatching { repository.flushPublishOutbox() }
                }
            }
        }
    }

    /**
     * Run an optimistic mutation: apply [mutate] to the in-memory state right now, then publish
     * to the relay on [publishScope] (process-lifetime, [SupervisorJob] — so navigating away or
     * recomposing does not cancel between the `fetch` and `enqueue` steps and lose the write).
     *
     * On `Result.failure` the publish never reached the durable outbox (relay read failed,
     * signer declined, encryption failed). [revert] restores the in-memory state and a "Retry"
     * snackbar is shown; tapping Retry re-runs [mutate] and re-publishes. On `Result.success`
     * the event is durably enqueued and one drain attempt was made; if that didn't actually
     * deliver, the row stays in [publishOutbox] and the top-bar "syncing…" indicator reflects
     * that until the outbox drains it.
     */
    fun launchOptimistic(
        opLabel: String,
        mutate: () -> Unit,
        revert: () -> Unit,
        publish: suspend () -> Result<Unit>,
    ) {
        mutate()
        publishScope.launch {
            val result = runCatching { publish() }.getOrElse { Result.failure(it) }
            if (result.isFailure) {
                Log.w("MainScaffold", "$opLabel failed; reverting", result.exceptionOrNull())
                revert()
                val msg = result.exceptionOrNull()?.message?.take(160) ?: "unknown error"
                val res = snackbarHostState.showSnackbar(
                    "Couldn't save $opLabel: $msg",
                    actionLabel = "Retry",
                    duration = SnackbarDuration.Long,
                )
                if (res == SnackbarResult.ActionPerformed) {
                    launchOptimistic(opLabel, mutate, revert, publish)
                }
            }
        }
    }

    /**
     * Wipe the in-memory app data and trigger a fresh relay fetch with the standard refresh
     * spinner. Used by both the auto-clear timer (via [dataExpiryTrigger]) and the user-driven
     * "Clear cached data now" button in Settings. Local funds/spends, the publish outbox, the
     * BTC price history, and the user's login are intentionally preserved — only the data we
     * always re-fetch from the relay on cold start is cleared.
     */
    fun clearCachedDataAndRefresh(reason: String) {
        purchases = emptyList()
        utxos = emptyList()
        wallets = emptyList()
        funds = emptyList()
        purchaseGroups = emptyList()
        spends = emptyList()
        taxProfile = null
        savingsGoals = emptyList()
        (repository as? AmberRelayRepository)?.invalidateCache()
        scope.launch {
            snackbarHostState.showSnackbar(reason, duration = SnackbarDuration.Short)
        }
        refreshData()
    }

    // Auto-clear: each increment of [dataExpiryTrigger] means MainActivity.onResume saw the
    // cached data had aged past the user's retention window. Triggers initial value 0 are
    // ignored so we don't double-fire alongside the cold-start refresh. Subsequent increments
    // (warm resume, or cold start after expiry) wipe in-memory state and refresh from relay.
    LaunchedEffect(dataExpiryTrigger) {
        if (dataExpiryTrigger == 0) return@LaunchedEffect
        clearCachedDataAndRefresh("Cached data cleared — refreshing from relay…")
    }

    var showSettings by remember { mutableStateOf(false) }
    var showToolsHub by remember { mutableStateOf(false) }
    var activeInsightTool by remember { mutableStateOf<InsightTool?>(null) }
    var showNetworkScreen by remember { mutableStateOf(false) }
    var showSetPinSheet by remember { mutableStateOf(false) }
    var pinLockEnabled by remember { mutableStateOf(prefs.isPinLockEnabled()) }
    var hasPinSet by remember { mutableStateOf(prefs.hasPinSet()) }
    var dataRetentionMinutes by remember { mutableStateOf(prefs.getDataRetentionMinutes()) }

    fun refreshPinState() {
        pinLockEnabled = prefs.isPinLockEnabled()
        hasPinSet = prefs.hasPinSet()
    }

    if (relayError != null) {
        AlertDialog(
            onDismissRequest = { relayError = null },
            title = { Text("Relay Connection Failed") },
            text = { Text(relayError ?: "") },
            confirmButton = {
                Button(onClick = { relayError = null; onChangeRelay() }) {
                    Text("Change Relay URL")
                }
            },
            dismissButton = {
                OutlinedButton(onClick = { relayError = null }) {
                    Text("Dismiss")
                }
            }
        )
    }

    fun closeInsightTool() {
        activeInsightTool = null
        showToolsHub = false
    }

    when (activeInsightTool) {
        InsightTool.SavingsGoals -> SavingsGoalsScreen(
            funds = funds,
            wallets = wallets,
            utxos = utxos,
            spends = spends,
            savingsGoals = savingsGoals,
            spotUsd = btcPriceUsd,
            saving = insightSaving,
            onSaveGoals = { goals ->
                launchOptimistic(
                    opLabel = "savings goals",
                    mutate = { savingsGoals = goals },
                    revert = { refreshData(silent = true) },
                    publish = { repository.saveSavingsGoals(goals) },
                )
            },
            onBack = { activeInsightTool = null },
            modifier = Modifier.fillMaxSize(),
        )
        InsightTool.TaxImpactCalculator -> TaxImpactCalculatorScreen(
            funds = funds,
            utxos = utxos,
            purchases = purchases,
            purchaseGroups = purchaseGroups,
            spends = spends,
            taxProfile = taxProfile,
            defaultBtcPriceUsd = btcPriceUsd,
            onOpenTaxProfile = { activeInsightTool = InsightTool.TaxProfile },
            onBack = { activeInsightTool = null },
            modifier = Modifier.fillMaxSize(),
        )
        InsightTool.WealthProjector -> WealthProjectorScreen(
            funds = funds,
            utxos = utxos,
            purchases = purchases,
            spends = spends,
            spotUsd = btcPriceUsd,
            onBack = { activeInsightTool = null },
            modifier = Modifier.fillMaxSize(),
        )
        InsightTool.TaxProfile -> TaxProfileScreen(
            taxProfile = taxProfile,
            saving = insightSaving,
            onSaveProfile = { profile ->
                launchOptimistic(
                    opLabel = "tax profile",
                    mutate = { taxProfile = profile },
                    revert = { refreshData(silent = true) },
                    publish = { repository.saveTaxProfile(profile) },
                )
            },
            onBack = { activeInsightTool = null },
            modifier = Modifier.fillMaxSize(),
        )
        null -> if (showToolsHub) {
            ToolsHubScreen(
                taxProfile = taxProfile,
                savingsGoals = savingsGoals,
                onSelectTool = { activeInsightTool = it },
                onDismiss = { showToolsHub = false },
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
    if (showToolsHub || activeInsightTool != null) return

    AnimatedVisibility(
        visible = showNetworkScreen,
        enter = fadeIn() + slideInVertically { it / 4 },
        exit = fadeOut() + slideOutVertically { it / 4 }
    ) {
        NetworkDataScreen(
            utxos = utxos,
            purchases = purchases,
            fetchBtcHistory = fetchBtcHistory,
            onDismiss = { showNetworkScreen = false },
            headerBtcPriceUsd = btcPriceUsd,
        )
    }
    if (showNetworkScreen) return

    Scaffold(
        modifier = modifier,
        snackbarHost = {
            SnackbarHost(snackbarHostState) { data ->
                Snackbar(
                    snackbarData = data,
                    containerColor = MaterialTheme.colorScheme.inverseSurface,
                    contentColor = MaterialTheme.colorScheme.inverseOnSurface,
                )
            }
        },
        topBar = {
            Column {
                TopAppBar(
                    title = {
                        // Tap the logo (or the status dot/sync hint next to it) to trigger a
                        // full relay refresh. This replaces the per-screen refresh buttons that
                        // used to live in the Purchases / Spends / UTXO headers.
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable(enabled = !isRelayRefreshing) { refreshData() }
                                .padding(horizontal = 4.dp, vertical = 2.dp)
                        ) {
                            Text(
                                "NoMoXcel",
                                fontWeight = FontWeight.Bold,
                                fontFamily = JetBrainsMono
                            )
                            // Status dot: green when idle and connected, red on connection
                            // failure, yellow flashing while we're either pulling fresh data
                            // (refresh) or have writes still draining out of the outbox. The
                            // sync state takes precedence over the connection state because
                            // a sync in progress is what the user actually cares about right
                            // now; once sync clears we fall back to the green/red indicator.
                            val isSyncing = isRelayRefreshing || outboxPendingCount > 0
                            if (relayConnected != null || isSyncing) {
                                val syncTransition = rememberInfiniteTransition(label = "syncDot")
                                val syncAlpha by syncTransition.animateFloat(
                                    initialValue = 0.35f,
                                    targetValue = 1f,
                                    animationSpec = infiniteRepeatable(
                                        animation = tween(durationMillis = 700),
                                        repeatMode = RepeatMode.Reverse,
                                    ),
                                    label = "syncAlpha",
                                )
                                val dotColor = when {
                                    isSyncing -> Color(0xFFFBC02D).copy(alpha = syncAlpha)
                                    relayConnected == true -> Color(0xFF4CAF50)
                                    else -> Color(0xFFF44336)
                                }
                                Box(
                                    modifier = Modifier
                                        .padding(start = 8.dp)
                                        .size(8.dp)
                                        .clip(CircleShape)
                                        .background(dotColor)
                                )
                            }
                            // Pending writes still being delivered to the relay by the
                            // [RelayPublishOutbox]. Shown only while the outbox holds rows;
                            // the optimistic-UI insert is already on screen, so this is
                            // purely a "still syncing in the background" hint.
                            if (outboxPendingCount > 0) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.padding(start = 10.dp)
                                ) {
                                    CircularProgressIndicator(
                                        strokeWidth = 1.5.dp,
                                        modifier = Modifier.size(10.dp),
                                        color = MaterialTheme.colorScheme.primary
                                    )
                                    Text(
                                        text = "syncing $outboxPendingCount",
                                        style = MaterialTheme.typography.labelSmall,
                                        fontFamily = JetBrainsMono,
                                        color = MaterialTheme.colorScheme.primary,
                                        modifier = Modifier.padding(start = 6.dp)
                                    )
                                }
                            }
                        }
                    },
                    actions = {
                        Text(
                            text = btcPriceUsd?.let { "BTC $${btcPriceFormat.format(it)}" } ?: "BTC —",
                            style = MaterialTheme.typography.titleSmall,
                            fontFamily = JetBrainsMono,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier
                                .padding(8.dp)
                                .clickable(indication = null, interactionSource = remember { MutableInteractionSource() }) { showNetworkScreen = true }
                        )
                        IconButton(onClick = { showToolsHub = true; activeInsightTool = null }) {
                            Icon(Icons.Default.Build, contentDescription = "Tools")
                        }
                        IconButton(onClick = { showSettings = true }) {
                            Icon(Icons.Default.Settings, contentDescription = "Settings")
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.colorScheme.background,
                        titleContentColor = MaterialTheme.colorScheme.primary,
                        actionIconContentColor = MaterialTheme.colorScheme.primary
                    )
                )
                HorizontalDivider(
                    thickness = 1.dp,
                    color = MaterialTheme.colorScheme.outline
                )
            }
        },
        bottomBar = {
            Column {
                HorizontalDivider(
                    thickness = 1.dp,
                    color = MaterialTheme.colorScheme.outline
                )
                BottomAppBar(
                    containerColor = MaterialTheme.colorScheme.surface
                ) {
                    listOf(MainTab.Summary, MainTab.BuySpend, MainTab.UTXO).forEachIndexed { index, tab ->
                        val selected = pagerState.currentPage == index
                        NavigationBarItem(
                            selected = selected,
                            onClick = {
                                scope.launch {
                                    pagerState.scrollToPage(index)
                                }
                            },
                            icon = {
                                Icon(
                                    imageVector = when (tab) {
                                        MainTab.Summary -> Icons.Default.Home
                                        MainTab.BuySpend -> Icons.Default.Receipt
                                        MainTab.UTXO -> Icons.Default.AccountBalance
                                    },
                                    contentDescription = tab.title
                                )
                            },
                            label = { Text(tab.title) },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = MaterialTheme.colorScheme.primary,
                                selectedTextColor = MaterialTheme.colorScheme.primary,
                                unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                indicatorColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.12f)
                            )
                        )
                    }
                }
            }
        }
    ) { paddingValues ->
        Box(modifier = Modifier.fillMaxSize().padding(paddingValues)) {
        HorizontalPager(
            state = pagerState,
            modifier = Modifier.fillMaxSize(),
            userScrollEnabled = true
        ) { page ->
            when (page) {
                0 -> SummaryScreen(
                    purchases = purchases,
                    utxos = utxos,
                    spends = spends,
                    funds = funds,
                    wallets = wallets,
                    purchaseGroups = purchaseGroups,
                    btcPriceUsd = btcPriceUsd,
                    fetchBtcHistory = fetchBtcHistory,
                    modifier = Modifier.fillMaxSize()
                )
                1 -> BuySpendContent(
                    purchases = purchases,
                    spends = spends,
                    utxos = utxos,
                    wallets = wallets,
                    purchaseGroups = purchaseGroups,
                    isRelayRefreshing = isRelayRefreshing,
                    onRefresh = { refreshData() },
                    onAddPurchaseSubmit = { purchase ->
                        launchOptimistic(
                            opLabel = "purchase",
                            mutate = { purchases = purchases + purchase },
                            revert = { purchases = purchases.filter { it.id != purchase.id } },
                            publish = { repository.addPurchase(purchase) },
                        )
                    },
                    onUpdatePurchase = { purchase ->
                        val previous = purchases.find { it.id == purchase.id }
                        launchOptimistic(
                            opLabel = "purchase",
                            mutate = { purchases = purchases.map { if (it.id == purchase.id) purchase else it } },
                            revert = {
                                if (previous != null) {
                                    purchases = purchases.map { if (it.id == purchase.id) previous else it }
                                }
                            },
                            publish = { repository.updatePurchase(purchase) },
                        )
                    },
                    onDeletePurchase = { id ->
                        val previous = purchases.find { it.id == id }
                        launchOptimistic(
                            opLabel = "purchase deletion",
                            mutate = { purchases = purchases.filter { it.id != id } },
                            revert = {
                                if (previous != null && purchases.none { it.id == id }) {
                                    purchases = purchases + previous
                                }
                            },
                            publish = { repository.deletePurchase(id) },
                        )
                    },
                    onAddSpend = { spend ->
                        launchOptimistic(
                            opLabel = "spend",
                            mutate = {
                                spends = spends + spend
                                prefs.addLocalSpend(spend)
                            },
                            revert = {
                                spends = spends.filter { it.id != spend.id }
                                prefs.removeLocalSpend(spend.id)
                            },
                            publish = { repository.addSpend(spend) },
                        )
                    },
                    onUpdateSpend = { spend ->
                        val previous = spends.find { it.id == spend.id }
                        val previousLocal = prefs.getLocalSpends().find { it.id == spend.id }
                        launchOptimistic(
                            opLabel = "spend",
                            mutate = {
                                spends = spends.map { if (it.id == spend.id) spend else it }
                                if (previousLocal != null) prefs.updateLocalSpend(spend)
                            },
                            revert = {
                                if (previous != null) {
                                    spends = spends.map { if (it.id == spend.id) previous else it }
                                }
                                if (previousLocal != null) prefs.updateLocalSpend(previousLocal)
                            },
                            publish = { repository.updateSpend(spend) },
                        )
                    },
                    onDeleteSpend = { spendId ->
                        val previous = spends.find { it.id == spendId }
                        val previousLocal = prefs.getLocalSpends().find { it.id == spendId }
                        launchOptimistic(
                            opLabel = "spend deletion",
                            mutate = {
                                spends = spends.filter { it.id != spendId }
                                prefs.removeLocalSpend(spendId)
                            },
                            revert = {
                                if (previous != null && spends.none { it.id == spendId }) {
                                    spends = spends + previous
                                }
                                if (previousLocal != null) prefs.addLocalSpend(previousLocal)
                            },
                            publish = { repository.deleteSpend(spendId) },
                        )
                    },
                    modifier = Modifier.fillMaxSize()
                )
                2 -> UTXOScreen(
                    purchases = purchases,
                    utxos = utxos,
                    wallets = wallets,
                    funds = funds,
                    purchaseGroups = purchaseGroups,
                    btcPriceUsd = btcPriceUsd,
                    isRelayRefreshing = isRelayRefreshing,
                    onRefresh = { refreshData() },
                    onAssignPurchases = { allocations, amountSats, feesSats, address, label, receivedAt, walletId, fundId ->
                        scope.launch {
                            isAssigning = true
                            try {
                                val result = withContext(Dispatchers.IO) {
                                    repository.assignPurchasesToUtxo(
                                        allocations, amountSats, feesSats, address, label, receivedAt, walletId, fundId
                                    )
                                }
                                if (result.isFailure) {
                                    snackbarHostState.showSnackbar("Failed: ${result.exceptionOrNull()?.message}", duration = SnackbarDuration.Long)
                                } else {
                                    val snap = result.getOrThrow()
                                    purchases = snap.purchases
                                    utxos = utxos + snap.newUtxo
                                    purchaseGroups = purchaseGroups + snap.newGroup
                                    snackbarHostState.showSnackbar("Purchases assigned", duration = SnackbarDuration.Short)
                                    scope.launch {
                                        withContext(Dispatchers.IO) { repository.flushPublishOutbox() }
                                        refreshData(silent = true)
                                    }
                                }
                            } catch (e: Throwable) {
                                snackbarHostState.showSnackbar("Error: ${e.message}", duration = SnackbarDuration.Long)
                            } finally {
                                isAssigning = false
                            }
                        }
                    },
                    onUpdateUtxo = { utxo ->
                        val previous = utxos.find { it.id == utxo.id }
                        launchOptimistic(
                            opLabel = "UTXO",
                            mutate = { utxos = utxos.map { if (it.id == utxo.id) utxo else it } },
                            revert = {
                                if (previous != null) {
                                    utxos = utxos.map { if (it.id == utxo.id) previous else it }
                                }
                            },
                            publish = { repository.updateUtxo(utxo) },
                        )
                    },
                    onDeleteUtxo = { id ->
                        val previous = utxos.find { it.id == id }
                        launchOptimistic(
                            opLabel = "UTXO deletion",
                            mutate = { utxos = utxos.filter { it.id != id } },
                            revert = {
                                if (previous != null && utxos.none { it.id == id }) {
                                    utxos = utxos + previous
                                }
                            },
                            publish = { repository.deleteUtxo(id) },
                        )
                    },
                    modifier = Modifier.fillMaxSize()
                )
            }
        }
        if (isAssigning) {
            // Foreground modal only for assignPurchasesToUtxo: it publishes utxos →
            // purchase_groups → purchases sequentially, and a user-initiated mutation
            // mid-flight (e.g. editing one of the assigned purchases) would race the
            // multi-event sequence in ways the per-list optimistic helpers cannot rescue.
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.4f))
                    .clickable(indication = null, interactionSource = remember { MutableInteractionSource() }) { },
                contentAlignment = Alignment.Center
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
                    Text(
                        "Assigning purchases…",
                        style = MaterialTheme.typography.bodyMedium,
                        color = Color.White,
                        modifier = Modifier.padding(top = 12.dp)
                    )
                }
            }
        }
        }
    }

    if (showSettings) {
        ModalBottomSheet(
            onDismissRequest = { showSettings = false; refreshPinState() },
            sheetState = rememberModalBottomSheetState()
        ) {
            SettingsScreen(
                relayUrls = relayUrls,
                onSaveRelays = onSaveRelays,
                relayInsecureTls = relayInsecureTls,
                onRelayInsecureTlsChange = onRelayInsecureTlsChange,
                themeMode = themeMode,
                onThemeModeChange = onThemeModeChange,
                pinLockEnabled = pinLockEnabled,
                onPinLockEnabledChange = { prefs.setPinLockEnabled(it); refreshPinState() },
                hasPinSet = hasPinSet,
                onSetPinClick = { showSettings = false; showSetPinSheet = true },
                dataRetentionMinutes = dataRetentionMinutes,
                onDataRetentionMinutesChange = { minutes ->
                    dataRetentionMinutes = minutes
                    prefs.setDataRetentionMinutes(minutes)
                    if (minutes == SecurePrefs.DATA_RETENTION_NEVER) {
                        // No window means no need to track the last-backgrounded timestamp.
                        prefs.clearBackgroundedAtMillis()
                    }
                },
                onClearCachedDataNow = {
                    showSettings = false
                    clearCachedDataAndRefresh("Cached data cleared — refreshing from relay…")
                },
                wallets = wallets,
                onAddWallet = { name ->
                    scope.launch {
                        try {
                            val wallet = Wallet(
                                id = java.util.UUID.randomUUID().toString(),
                                name = name,
                                createdAt = java.time.Instant.now().toString()
                            )
                            val result = withContext(Dispatchers.IO) { repository.addWallet(wallet) }
                            if (result.isFailure) {
                                snackbarHostState.showSnackbar("Failed: ${result.exceptionOrNull()?.message}", duration = SnackbarDuration.Long)
                            } else {
                                snackbarHostState.showSnackbar("Wallet saved", duration = SnackbarDuration.Short)
                            }
                        } catch (e: Throwable) {
                            snackbarHostState.showSnackbar("Error: ${e.message}", duration = SnackbarDuration.Long)
                        }
                        refreshData()
                    }
                },
                funds = funds,
                onAddFund = { name ->
                    scope.launch {
                        try {
                            val fund = Fund(
                                id = java.util.UUID.randomUUID().toString(),
                                name = name,
                                createdAt = java.time.Instant.now().toString()
                            )
                            val result = withContext(Dispatchers.IO) { repository.addFund(fund) }
                            if (result.isFailure) {
                                snackbarHostState.showSnackbar("Failed: ${result.exceptionOrNull()?.message}", duration = SnackbarDuration.Long)
                            } else {
                                prefs.addLocalFund(fund)
                                snackbarHostState.showSnackbar("Fund saved", duration = SnackbarDuration.Short)
                            }
                        } catch (e: Throwable) {
                            snackbarHostState.showSnackbar("Error: ${e.message}", duration = SnackbarDuration.Long)
                        }
                        refreshData()
                    }
                },
                onChangeRelay = { showSettings = false; onChangeRelay() },
                onLogout = { showSettings = false; onLogout() }
            )
        }
    }

    if (showSetPinSheet) {
        ModalBottomSheet(
            onDismissRequest = { showSetPinSheet = false; refreshPinState() },
            sheetState = rememberModalBottomSheetState()
        ) {
            SetPinSheet(
                onSetPin = { pin -> prefs.setPin(pin) },
                onDismiss = { showSetPinSheet = false; refreshPinState() }
            )
        }
    }
}

@Composable
private fun BuySpendContent(
    purchases: List<Purchase>,
    spends: List<Spend>,
    utxos: List<Utxo>,
    wallets: List<Wallet>,
    purchaseGroups: List<PurchaseGroup>,
    isRelayRefreshing: Boolean,
    onRefresh: () -> Unit,
    onAddPurchaseSubmit: (Purchase) -> Unit,
    onUpdatePurchase: (Purchase) -> Unit,
    onDeletePurchase: (String) -> Unit,
    onAddSpend: (Spend) -> Unit,
    onUpdateSpend: (Spend) -> Unit,
    onDeleteSpend: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    var showPurchases by remember { mutableStateOf(true) }
    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedButton(
                onClick = { showPurchases = true },
                colors = if (showPurchases) {
                    ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.primary)
                } else {
                    ButtonDefaults.outlinedButtonColors()
                }
            ) {
                Text("Purchases")
            }
            OutlinedButton(
                onClick = { showPurchases = false },
                colors = if (!showPurchases) {
                    ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.primary)
                } else {
                    ButtonDefaults.outlinedButtonColors()
                }
            ) {
                Text("Spends")
            }
        }
        if (showPurchases) {
            PurchasesScreen(
                purchases = purchases,
                wallets = wallets,
                utxos = utxos,
                purchaseGroups = purchaseGroups,
                isRelayRefreshing = isRelayRefreshing,
                onRefresh = onRefresh,
                onAddPurchaseSubmit = onAddPurchaseSubmit,
                onUpdatePurchase = onUpdatePurchase,
                onDeletePurchase = onDeletePurchase
            )
        } else {
            SpendsScreen(
                spends = spends,
                utxos = utxos,
                isRelayRefreshing = isRelayRefreshing,
                onRefresh = onRefresh,
                onAddSpend = onAddSpend,
                onUpdateSpend = onUpdateSpend,
                onDeleteSpend = onDeleteSpend
            )
        }
    }
}

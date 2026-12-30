package io.nomoxcel.utxo.ui

import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Receipt
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.BottomAppBar
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.Parts
import io.nomoxcel.utxo.data.AppData
import io.nomoxcel.utxo.data.BtcUsdHistoryPoint
import io.nomoxcel.utxo.data.Fund
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.SecurePrefs
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.TaxProfile
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.Wallet
import io.nomoxcel.utxo.data.server.ApiError
import io.nomoxcel.utxo.data.server.Changes
import io.nomoxcel.utxo.data.server.Problem
import io.nomoxcel.utxo.data.server.Unreachable
import io.nomoxcel.utxo.data.server.explain
import io.nomoxcel.utxo.data.server.explainCode
import io.nomoxcel.utxo.data.server.stuckChanges
import io.nomoxcel.utxo.data.server.toScreens
import io.nomoxcel.utxo.ui.screens.InsightTool
import io.nomoxcel.utxo.ui.screens.NetworkDataScreen
import io.nomoxcel.utxo.ui.screens.PurchasesScreen
import io.nomoxcel.utxo.ui.screens.SavingsGoalsScreen
import io.nomoxcel.utxo.ui.screens.SetPinSheet
import io.nomoxcel.utxo.ui.screens.SettingsScreen
import io.nomoxcel.utxo.ui.screens.SpendsScreen
import io.nomoxcel.utxo.ui.screens.StuckSheet
import io.nomoxcel.utxo.ui.screens.SummaryScreen
import io.nomoxcel.utxo.ui.screens.TaxImpactCalculatorScreen
import io.nomoxcel.utxo.ui.screens.TaxProfileScreen
import io.nomoxcel.utxo.ui.screens.ToolsHubScreen
import io.nomoxcel.utxo.ui.screens.UTXOScreen
import io.nomoxcel.utxo.ui.screens.WealthProjectorScreen
import io.nomoxcel.utxo.ui.theme.JetBrainsMono
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

private val btcPriceFormat = DecimalFormat("#,##0.00", DecimalFormatSymbols.getInstance(Locale.US))

sealed class MainTab(val title: String, val route: String) {
    data object Summary : MainTab("Summary", "summary")
    data object BuySpend : MainTab("Buy/Spend", "purchases")
    data object UTXO : MainTab("UTXO", "utxo")
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun MainAppScaffold(
    parts: Parts,
    themeMode: String,
    onThemeModeChange: (String) -> Unit,
    onChangeAddress: () -> Unit,
    modifier: Modifier = Modifier
) {
    val prefs = parts.prefs
    val pagerState = rememberPagerState(pageCount = { 3 }, initialPage = 0)
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }

    val ledger by parts.store.ledger.collectAsState()
    val read by remember { parts.store.ledger.map { it.toScreens() }.distinctUntilChanged().flowOn(Dispatchers.Default) }.collectAsState(null)
    val data = read ?: AppData()
    /** Whether an empty list means there is nothing, and not that it hasn't arrived. */
    val loaded = read != null && ledger.cursor != null
    /** Set by a button on another tab. The Purchases screen opens its form and clears it. */
    var addPurchase by remember { mutableStateOf(false) }
    val stuck = remember(ledger) { ledger.stuckChanges() }
    fun goAddPurchase() { addPurchase = true; scope.launch { pagerState.animateScrollToPage(1) } }
    val waiting = remember(ledger) { ledger.edits.count { it.value.stuck == null } }
    val sync by parts.syncer.state.collectAsState()
    val account by parts.session.account.collectAsState()
    val btcPriceUsd by parts.prices.spot.collectAsState()
    val fetchBtcHistory: suspend (Long) -> List<BtcUsdHistoryPoint>? = { parts.prices.history(it) }
    var refreshing by remember { mutableStateOf(false) }

    fun say(message: String, long: Boolean = false) {
        scope.launch { snackbarHostState.showSnackbar(message, duration = if (long) SnackbarDuration.Long else SnackbarDuration.Short) }
    }

    fun refreshData() {
        if (refreshing) return
        refreshing = true
        scope.launch {
            try {
                val problem = parts.scope.async { if (parts.syncer.run(people = true)) null else parts.syncer.state.value.problem }.await()
                parts.prices.refresh()
                problem?.let { say(it, long = true) }
            } finally {
                refreshing = false
            }
        }
    }

    /** A simple edit: on this phone at once, and sent when the server can be reached. */
    fun change(done: String? = null, work: suspend Changes.() -> Unit) {
        parts.scope.launch {
            try {
                parts.changes.work()
                done?.let { say(it) }
            } catch (e: Problem) {
                say(e.message.orEmpty(), long = true)
            }
        }
    }

    /** Something only the server can work out. Answers with what went wrong, or null when it was done. */
    suspend fun operation(work: suspend Changes.() -> Unit): String? {
        val job = parts.scope.async { try { parts.changes.work(); parts.syncer.request(); null } catch (e: Problem) { e.message } }
        try {
            return job.await()
        } catch (e: CancellationException) {
            // The form was closed while it went on. A refusal must still be seen.
            scope.launch { job.await()?.let { say(it, long = true) } }
            throw e
        }
    }

    suspend fun settle(id: String, mine: Boolean): String? = try {
        if (mine) parts.store.keepMine(parts.session.http() ?: throw Problem("Sign in to your server first."), id) else parts.store.settle(id, mine = false)
        parts.syncer.request()
        null
    } catch (e: Problem) {
        e.message
    } catch (e: Unreachable) {
        e.explain()
    } catch (e: ApiError) {
        explainCode(e.code.ifEmpty { e.status.toString() })
    }

    val purchases = data.purchases
    val utxos = data.utxos
    val wallets = data.wallets
    val funds = data.funds
    val purchaseGroups = data.purchaseGroups
    val spends = data.spends
    val transfers = data.transfers
    val taxProfile = data.taxProfile
    val savingsGoals = data.savingsGoals

    var showStuck by remember { mutableStateOf(false) }
    var showSettings by remember { mutableStateOf(false) }
    var showToolsHub by remember { mutableStateOf(false) }
    var activeInsightTool by remember { mutableStateOf<InsightTool?>(null) }
    var showNetworkScreen by remember { mutableStateOf(false) }
    var showSetPinSheet by remember { mutableStateOf(false) }
    var pinLockEnabled by remember { mutableStateOf(prefs.isPinLockEnabled()) }
    var hasPinSet by remember { mutableStateOf(prefs.hasPinSet()) }
    var hasOldFiles by remember { mutableStateOf(prefs.hasOldFiles()) }
    var dataRetentionMinutes by remember { mutableStateOf(prefs.getDataRetentionMinutes()) }

    fun refreshPinState() {
        pinLockEnabled = prefs.isPinLockEnabled()
        hasPinSet = prefs.hasPinSet()
    }

    BackHandler(enabled = showToolsHub || activeInsightTool != null || showNetworkScreen) {
        when {
            activeInsightTool != null -> activeInsightTool = null
            showToolsHub -> showToolsHub = false
            else -> showNetworkScreen = false
        }
    }

    when (activeInsightTool) {
        InsightTool.SavingsGoals -> SavingsGoalsScreen(
            funds = funds,
            wallets = wallets,
            utxos = utxos,
            spends = spends,
            savingsGoals = savingsGoals,
            spotUsd = btcPriceUsd,
            saving = false,
            onSaveGoals = { goals -> change { saveGoals(goals) } },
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
            purchaseGroups = purchaseGroups,
            spends = spends,
            spotUsd = btcPriceUsd,
            onBack = { activeInsightTool = null },
            modifier = Modifier.fillMaxSize(),
        )
        InsightTool.TaxProfile -> TaxProfileScreen(
            taxProfile = taxProfile,
            saving = false,
            onSaveProfile = { profile -> change { saveTaxProfile(profile) } },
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
            purchaseGroups = purchaseGroups,
            fetchBtcHistory = fetchBtcHistory,
            onDismiss = { showNetworkScreen = false },
            priceUsd = btcPriceUsd,
            highest = parts.prices::highest,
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
                        // Tap the logo, or the dot next to it, to ask the server for what's new.
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable(enabled = !refreshing) { refreshData() }
                                .padding(horizontal = 4.dp, vertical = 2.dp)
                        ) {
                            Text(
                                "NoMoXcel",
                                fontWeight = FontWeight.Bold,
                                fontFamily = JetBrainsMono
                            )
                            // Green when the last try reached the server, red when it didn't, and yellow
                            // while something is on its way.
                            val isSyncing = refreshing || sync.busy
                            if (sync.reached != null || isSyncing) {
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
                                    sync.reached == true -> Color(0xFF4CAF50)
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
                            if (waiting > 0) {
                                Text(
                                    text = "$waiting to send",
                                    style = MaterialTheme.typography.labelSmall,
                                    fontFamily = JetBrainsMono,
                                    color = MaterialTheme.colorScheme.primary,
                                    modifier = Modifier.padding(start = 10.dp)
                                )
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
                if (stuck.isNotEmpty()) {
                    NoticeBar("${stuck.size} change${if (stuck.size == 1) " needs" else "s need"} your choice. Tap to look.") { showStuck = true }
                } else if (sync.reached == false && !refreshing) {
                    NoticeBar("Can't reach your server. This is what the phone last had.") { refreshData() }
                }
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
                    loaded = loaded,
                    onAddPurchase = ::goAddPurchase,
                    modifier = Modifier.fillMaxSize()
                )
                1 -> BuySpendContent(
                    loaded = loaded,
                    addPurchase = addPurchase,
                    onAddPurchaseOpened = { addPurchase = false },
                    purchases = purchases,
                    spends = spends,
                    utxos = utxos,
                    wallets = wallets,
                    purchaseGroups = purchaseGroups,
                    isRefreshing = refreshing,
                    onRefresh = { refreshData() },
                    onAddPurchaseSubmit = { purchase -> change { addPurchase(purchase) } },
                    onUpdatePurchase = { purchase -> change { updatePurchase(purchase) } },
                    onDeletePurchase = { id -> change { deletePurchase(id) } },
                    onSell = { spend -> operation { sell(spend) } },
                    onUpdateSpend = { spend -> change { updateSale(spend) } },
                    onUndoSpend = { id -> operation { undoSale(id) } },
                    modifier = Modifier.fillMaxSize()
                )
                2 -> UTXOScreen(
                    loaded = loaded,
                    onAddPurchase = ::goAddPurchase,
                    purchases = purchases,
                    utxos = utxos,
                    wallets = wallets,
                    funds = funds,
                    purchaseGroups = purchaseGroups,
                    btcPriceUsd = btcPriceUsd,
                    isRefreshing = refreshing,
                    onRefresh = { refreshData() },
                    transfers = transfers,
                    onAssign = { taken, feesSats, address, label, receivedAt, walletId, fundId ->
                        operation { assign(taken, feesSats, address, label, receivedAt, walletId, fundId) }
                    },
                    onUpdateUtxo = { utxo -> change { updateCoin(utxo) } },
                    onDeleteUtxo = { id -> change { deleteCoin(id) } },
                    modifier = Modifier.fillMaxSize()
                )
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
                address = account.address,
                person = account.displayName.ifBlank { account.username },
                npubs = account.npubs,
                lastSyncedMs = sync.lastSyncedMs,
                problem = sync.problem,
                waiting = ledger.edits.size,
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
                    parts.scope.launch {
                        val gone = parts.store.forget()
                        say(if (gone) "Taken off this phone. Fetching it again from your server." else "Some changes still have to reach your server, so nothing was removed.", long = true)
                        parts.syncer.request()
                    }
                },
                hasOldFiles = hasOldFiles,
                onRemoveOldFiles = { prefs.removeOldFiles(); hasOldFiles = prefs.hasOldFiles() },
                wallets = wallets,
                onAddWallet = { name -> change("Wallet added") { addWallet(name) } },
                funds = funds,
                onAddFund = { name -> change("Fund added") { addFund(name) } },
                onChangeAddress = { showSettings = false; onChangeAddress() },
                onLogout = {
                    showSettings = false
                    prefs.clearBackgroundedAtMillis()
                    parts.scope.launch { parts.session.signOut() }
                }
            )
        }
    }

    if (showStuck) {
        ModalBottomSheet(onDismissRequest = { showStuck = false }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            StuckSheet(stuck, ::settle)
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

/** One line under the top bar that can be tapped. */
@Composable
private fun NoticeBar(text: String, onClick: () -> Unit) = Text(
    text = text,
    style = MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSecondaryContainer,
    modifier = Modifier
        .fillMaxWidth()
        .background(MaterialTheme.colorScheme.secondaryContainer)
        .clickable(onClick = onClick)
        .padding(horizontal = 16.dp, vertical = 8.dp)
)

@Composable
private fun BuySpendContent(
    loaded: Boolean,
    addPurchase: Boolean,
    onAddPurchaseOpened: () -> Unit,
    purchases: List<Purchase>,
    spends: List<Spend>,
    utxos: List<Utxo>,
    wallets: List<Wallet>,
    purchaseGroups: List<PurchaseGroup>,
    isRefreshing: Boolean,
    onRefresh: () -> Unit,
    onAddPurchaseSubmit: (Purchase) -> Unit,
    onUpdatePurchase: (Purchase) -> Unit,
    onDeletePurchase: (String) -> Unit,
    onSell: suspend (Spend) -> String?,
    onUpdateSpend: (Spend) -> Unit,
    onUndoSpend: suspend (String) -> String?,
    modifier: Modifier = Modifier
) {
    var showPurchases by remember { mutableStateOf(true) }
    LaunchedEffect(addPurchase) { if (addPurchase) showPurchases = true }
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
                loaded = loaded,
                openAdd = addPurchase,
                onAddOpened = onAddPurchaseOpened,
                purchases = purchases,
                wallets = wallets,
                utxos = utxos,
                purchaseGroups = purchaseGroups,
                isRefreshing = isRefreshing,
                onRefresh = onRefresh,
                onAddPurchaseSubmit = onAddPurchaseSubmit,
                onUpdatePurchase = onUpdatePurchase,
                onDeletePurchase = onDeletePurchase
            )
        } else {
            SpendsScreen(
                loaded = loaded,
                spends = spends,
                utxos = utxos,
                isRefreshing = isRefreshing,
                onRefresh = onRefresh,
                purchases = purchases,
                onSell = onSell,
                onUpdateSpend = onUpdateSpend,
                onUndoSpend = onUndoSpend
            )
        }
    }
}

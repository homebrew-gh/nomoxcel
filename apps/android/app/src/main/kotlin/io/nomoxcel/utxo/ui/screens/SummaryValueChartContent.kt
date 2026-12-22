package io.nomoxcel.utxo.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import io.nomoxcel.utxo.data.BtcUsdHistoryPoint
import io.nomoxcel.utxo.ui.theme.LocalMonoTypography
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.hypot

/** Centered dialog with historical-holdings value chart, fetch prices, scrub, and time zoom. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun SummaryValueChartDialog(
    constantStackSats: Long,
    filterSummary: String,
    filterContext: SummaryChartFilterContext,
    chartHistoryStartMillis: Long,
    fetchBtcHistory: suspend (minStartTimeMillis: Long) -> List<BtcUsdHistoryPoint>?,
    onDismiss: () -> Unit,
) {
    Dialog(onDismissRequest = onDismiss) {
        val maxDialogHeight = (LocalConfiguration.current.screenHeightDp * 0.88f).dp
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .wrapContentHeight()
                .heightIn(max = maxDialogHeight),
            shape = MaterialTheme.shapes.extraLarge,
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 2.dp,
            shadowElevation = 6.dp
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 20.dp, end = 8.dp, top = 12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "Stack value history",
                        style = MaterialTheme.typography.titleLarge,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.weight(1f)
                    )
                    IconButton(onClick = onDismiss) {
                        Icon(Icons.Default.Close, contentDescription = "Close")
                    }
                }
                SummaryValueChartContent(
                    constantStackSats = constantStackSats,
                    filterSummary = filterSummary,
                    filterContext = filterContext,
                    chartHistoryStartMillis = chartHistoryStartMillis,
                    fetchBtcHistory = fetchBtcHistory,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 20.dp, end = 20.dp, bottom = 12.dp)
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun SummaryValueChartContent(
    constantStackSats: Long,
    filterSummary: String,
    filterContext: SummaryChartFilterContext,
    chartHistoryStartMillis: Long,
    fetchBtcHistory: suspend (minStartTimeMillis: Long) -> List<BtcUsdHistoryPoint>?,
    modifier: Modifier = Modifier
) {
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var history by remember { mutableStateOf<List<BtcUsdHistoryPoint>?>(null) }

    LaunchedEffect(constantStackSats, filterSummary, chartHistoryStartMillis) {
        loading = true
        error = null
        history = null
        val h = withContext(Dispatchers.IO) { fetchBtcHistory(chartHistoryStartMillis) }
        if (h.isNullOrEmpty()) {
            error = if (h == null) "Could not load BTC price history. Try again later." else "No price data returned."
        } else {
            history = h
        }
        loading = false
    }

    val plotPoints = remember(history, constantStackSats, filterContext) {
        if (history.isNullOrEmpty()) emptyList()
        else buildChartPlotPoints(
            history!!,
            SummaryChartValueMode.HistoricalHoldings,
            constantStackSats,
            filterContext
        )
    }

    val visibleStartState = remember { mutableStateOf(0L) }
    LaunchedEffect(plotPoints) {
        if (plotPoints.size >= 2) {
            visibleStartState.value = plotPoints.first().timestampMillis
        }
    }

    var showChartInfo by remember { mutableStateOf(false) }
    val infoScroll = rememberScrollState()

    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = { showChartInfo = !showChartInfo }) {
                Icon(
                    Icons.Outlined.Info,
                    contentDescription = if (showChartInfo) "Hide chart details" else "Show chart details"
                )
            }
        }

        AnimatedVisibility(
            visible = showChartInfo,
            enter = fadeIn(),
            exit = fadeOut()
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 200.dp)
                    .verticalScroll(infoScroll)
            ) {
                Text(
                    text = filterSummary,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(Modifier.height(8.dp))
                Text(
                    text = "Replay: each UTXO in the current fund/wallet scope adds its sats on that output's " +
                        "acquisition time (date received, or earliest linked purchase date, or block-height estimate); " +
                        "spends remove sats when recorded. UTXOs removed after a spend may be missing — line is best-effort. " +
                        "Year filter on Summary does not change this replay.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = "Tap or drag on the chart line to inspect a date. Drag horizontally on the bottom " +
                        "date labels (or pinch / two-finger swipe on the chart) to zoom the time range: left narrows " +
                        "toward recent dates (down to ~3 months), right widens toward the full loaded range.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.primary.copy(alpha = 0.9f)
                )
                Spacer(Modifier.height(8.dp))
            }
        }

        Spacer(Modifier.height(4.dp))

        when {
            loading -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(220.dp),
                    contentAlignment = Alignment.Center
                ) {
                    CircularProgressIndicator(
                        color = MaterialTheme.colorScheme.primary,
                        trackColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)
                    )
                }
            }
            error != null -> {
                Text(
                    text = error!!,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error
                )
            }
            plotPoints.size >= 2 -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(MaterialTheme.shapes.medium)
                        .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))
                        .padding(horizontal = 12.dp, vertical = 10.dp)
                ) {
                    ValueOverTimeChart(
                        fullPlotPoints = plotPoints,
                        visibleStartState = visibleStartState,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            }
            else -> {
                Text(
                    text = "Not enough data to draw the chart.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ValueOverTimeChart(
    fullPlotPoints: List<ChartPlotPoint>,
    visibleStartState: MutableState<Long>,
    modifier: Modifier = Modifier
) {
    val scheme = MaterialTheme.colorScheme
    val lineColor = scheme.primary
    val fillColor = scheme.primary.copy(alpha = 0.14f)
    val axisColor = scheme.outline.copy(alpha = 0.5f)
    val gridColor = scheme.outline.copy(alpha = 0.18f)
    val accentGrid = scheme.primary.copy(alpha = 0.12f)

    val rangeStartMs = fullPlotPoints.first().timestampMillis
    val rangeEndMs = fullPlotPoints.last().timestampMillis
    val minViewSpanMs = 90L * 86_400_000L
    val maxSpanMs = (rangeEndMs - rangeStartMs).coerceAtLeast(minViewSpanMs)

    var visibleStartMs by visibleStartState

    val plotPoints = remember(fullPlotPoints, visibleStartMs, rangeEndMs) {
        val filtered = fullPlotPoints.filter {
            it.timestampMillis >= visibleStartMs && it.timestampMillis <= rangeEndMs
        }
        if (filtered.size >= 2) filtered else fullPlotPoints
    }

    val values = remember(plotPoints) {
        plotPoints.map { it.timestampMillis to it.usdValue }
    }
    val minV = values.minOf { it.second }
    val maxV = values.maxOf { it.second }
    val minT = values.minOf { it.first }.toFloat()
    val maxT = values.maxOf { it.first }.toFloat()
    val yAxis = remember(minV, maxV) { computeUsdAxis(minV, maxV) }
    val yMin = yAxis.yMin.toFloat()
    val yMax = yAxis.yMax.toFloat()

    val dateFmt = remember { SimpleDateFormat("MMM yyyy", Locale.getDefault()) }
    val dateDetailFmt = remember { SimpleDateFormat("MMM d, yyyy", Locale.getDefault()) }
    val usdDetailFmt = remember { DecimalFormat("#,##0.00", DecimalFormatSymbols.getInstance(Locale.US)) }
    val mono = LocalMonoTypography.current
    val labelStyle = mono.bodySmall
    val muted = scheme.onSurfaceVariant

    var selectedIndex by remember { mutableStateOf(0) }
    LaunchedEffect(plotPoints) {
        selectedIndex = plotPoints.lastIndex.coerceAtLeast(0)
    }

    fun indexFromCanvasX(x: Float, widthPx: Float): Int {
        if (values.isEmpty()) return 0
        if (values.size == 1) return 0
        val w = widthPx.coerceAtLeast(1f)
        val xClamped = x.coerceIn(0f, w)
        val targetT = minT + (xClamped / w) * (maxT - minT)
        return values.indices.minBy { idx -> abs(values[idx].first.toFloat() - targetT) }
    }

    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(200.dp)
                .chartTimeZoomGestures(
                    visibleStartState = visibleStartState,
                    rangeStartMs = rangeStartMs,
                    rangeEndMs = rangeEndMs,
                    minViewSpanMs = minViewSpanMs,
                    maxSpanMs = maxSpanMs,
                ),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier
                    .width(52.dp)
                    .fillMaxHeight()
                    .padding(end = 2.dp),
                verticalArrangement = Arrangement.SpaceBetween
            ) {
                yAxis.ticks.asReversed().forEach { tick ->
                    Text(
                        text = formatUsdAxisThousand(tick),
                        style = labelStyle,
                        color = muted
                    )
                }
            }
            Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                Canvas(
                    modifier = Modifier
                        .fillMaxSize()
                        .then(
                            if (values.size >= 2) {
                                Modifier.pointerInput(minT, maxT, values) {
                                    awaitEachGesture {
                                        val down = awaitFirstDown()
                                        selectedIndex = indexFromCanvasX(
                                            down.position.x,
                                            size.width.toFloat()
                                        )
                                        drag(down.id) { change ->
                                            change.consume()
                                            selectedIndex = indexFromCanvasX(
                                                change.position.x,
                                                size.width.toFloat()
                                            )
                                        }
                                    }
                                }
                            } else {
                                Modifier
                            }
                        )
                ) {
                    val chartLeft = 0f
                    val chartRight = size.width
                    val chartTop = 4.dp.toPx()
                    val chartBottom = size.height - 4.dp.toPx()
                    val w = chartRight - chartLeft
                    val h = chartBottom - chartTop

                    fun xOf(t: Long): Float =
                        chartLeft + (t.toFloat() - minT) / (maxT - minT).coerceAtLeast(1f) * w

                    fun yOf(usd: Double): Float =
                        chartBottom - (usd.toFloat() - yMin) / (yMax - yMin).coerceAtLeast(1e-6f) * h

                    for (tick in yAxis.ticks) {
                        val gy = yOf(tick)
                        drawLine(
                            gridColor,
                            Offset(chartLeft, gy),
                            Offset(chartRight, gy),
                            strokeWidth = 1.dp.toPx()
                        )
                    }

                    drawLine(
                        axisColor,
                        Offset(chartLeft, chartBottom),
                        Offset(chartRight, chartBottom),
                        strokeWidth = 1.5.dp.toPx()
                    )
                    drawLine(
                        accentGrid,
                        Offset(chartLeft, chartTop),
                        Offset(chartLeft, chartBottom),
                        strokeWidth = 1.5.dp.toPx()
                    )

                    if (values.size >= 2) {
                        val first = values.first()
                        val last = values.last()
                        val linePath = Path().apply {
                            moveTo(xOf(first.first), yOf(first.second))
                            for (i in 1 until values.size) {
                                val (t, v) = values[i]
                                lineTo(xOf(t), yOf(v))
                            }
                        }
                        val areaPath = Path().apply {
                            moveTo(xOf(first.first), chartBottom)
                            lineTo(xOf(first.first), yOf(first.second))
                            for (i in 1 until values.size) {
                                val (t, v) = values[i]
                                lineTo(xOf(t), yOf(v))
                            }
                            lineTo(xOf(last.first), chartBottom)
                            close()
                        }
                        drawPath(areaPath, color = fillColor)
                        drawPath(
                            path = linePath,
                            color = lineColor,
                            style = Stroke(width = 3.dp.toPx(), cap = StrokeCap.Round)
                        )

                        val selPoint = plotPoints.getOrNull(selectedIndex)
                        if (selPoint != null) {
                            val cx = xOf(selPoint.timestampMillis)
                            val cy = yOf(selPoint.usdValue)
                            drawLine(
                                color = lineColor.copy(alpha = 0.35f),
                                start = Offset(cx, chartTop),
                                end = Offset(cx, chartBottom),
                                strokeWidth = 1.5.dp.toPx()
                            )
                            drawCircle(
                                color = scheme.onSurface.copy(alpha = 0.15f),
                                radius = 8.dp.toPx(),
                                center = Offset(cx, cy)
                            )
                            drawCircle(
                                color = lineColor,
                                radius = 6.dp.toPx(),
                                center = Offset(cx, cy)
                            )
                            drawCircle(
                                color = scheme.surface,
                                radius = 3.dp.toPx(),
                                center = Offset(cx, cy)
                            )
                        }
                    }
                }
            }
        }

        val selPoint = plotPoints.getOrNull(selectedIndex)
        if (selPoint != null) {
            Spacer(Modifier.height(8.dp))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 52.dp)
            ) {
                Text(
                    text = dateDetailFmt.format(Date(selPoint.timestampMillis)),
                    style = mono.labelLarge,
                    color = scheme.primary
                )
                Spacer(Modifier.height(2.dp))
                Text(
                    text = "Value ${formatUsdDetail(selPoint.usdValue, usdDetailFmt)}",
                    style = mono.bodyMedium,
                    color = scheme.onSurface
                )
                Text(
                    text = "≈ ${formatSatsShort(selPoint.stackSatsAtTime)} sats",
                    style = labelStyle,
                    color = muted
                )
                if (selPoint.stackSatsAtTime > 0) {
                    val btcUsdAtT = (selPoint.usdValue * 100_000_000.0) / selPoint.stackSatsAtTime
                    Text(
                        text = "BTC ≈ ${formatUsdAxisThousand(btcUsdAtT)}",
                        style = labelStyle,
                        color = muted
                    )
                }
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 40.dp)
                .padding(start = 52.dp, top = 8.dp, bottom = 4.dp)
                .then(
                    if (values.size >= 2) {
                        Modifier.chartDateAxisTimeZoomGestures(
                            visibleStartState = visibleStartState,
                            rangeStartMs = rangeStartMs,
                            rangeEndMs = rangeEndMs,
                            minViewSpanMs = minViewSpanMs,
                            maxSpanMs = maxSpanMs,
                        )
                    } else {
                        Modifier
                    }
                ),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = dateFmt.format(Date(values.first().first.toLong())),
                style = labelStyle,
                color = muted
            )
            Text(
                text = dateFmt.format(Date(values.last().first.toLong())),
                style = labelStyle,
                color = muted
            )
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
private fun Modifier.chartTimeZoomGestures(
    visibleStartState: MutableState<Long>,
    rangeStartMs: Long,
    rangeEndMs: Long,
    minViewSpanMs: Long,
    maxSpanMs: Long,
): Modifier = pointerInput(rangeStartMs, rangeEndMs, minViewSpanMs, maxSpanMs) {
    val widthPx = size.width.toFloat().coerceAtLeast(1f)
    detectTransformGestures { _, pan, zoom, rotation ->
        var start = visibleStartState.value
        val end = rangeEndMs
        when {
            abs(zoom - 1f) > 0.02f && !zoom.isNaN() -> {
                var span = (end - start).toFloat()
                span = (span / zoom).coerceIn(
                    minViewSpanMs.toFloat(),
                    maxSpanMs.toFloat()
                )
                start = (end - span.toLong()).coerceIn(
                    rangeStartMs,
                    end - minViewSpanMs
                )
                visibleStartState.value = start
            }
            abs(pan.x) > abs(pan.y) * 1.25f &&
                hypot(pan.x, pan.y) > 2f &&
                abs(rotation) <= 0.04f -> {
                applyTimeWindowHorizontalNudge(
                    visibleStartState = visibleStartState,
                    rangeStartMs = rangeStartMs,
                    rangeEndMs = rangeEndMs,
                    minViewSpanMs = minViewSpanMs,
                    maxSpanMs = maxSpanMs,
                    widthPx = widthPx,
                    deltaPx = pan.x,
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
private fun Modifier.chartDateAxisTimeZoomGestures(
    visibleStartState: MutableState<Long>,
    rangeStartMs: Long,
    rangeEndMs: Long,
    minViewSpanMs: Long,
    maxSpanMs: Long,
): Modifier = pointerInput(rangeStartMs, rangeEndMs, minViewSpanMs, maxSpanMs) {
    val widthPx = size.width.toFloat().coerceAtLeast(1f)
    detectHorizontalDragGestures { change, dragAmount ->
        change.consume()
        applyTimeWindowHorizontalNudge(
            visibleStartState = visibleStartState,
            rangeStartMs = rangeStartMs,
            rangeEndMs = rangeEndMs,
            minViewSpanMs = minViewSpanMs,
            maxSpanMs = maxSpanMs,
            widthPx = widthPx,
            deltaPx = dragAmount,
        )
    }
}

/** Drag right → wider window (more history); drag left → narrower (toward latest). */
private fun applyTimeWindowHorizontalNudge(
    visibleStartState: MutableState<Long>,
    rangeStartMs: Long,
    rangeEndMs: Long,
    minViewSpanMs: Long,
    maxSpanMs: Long,
    widthPx: Float,
    deltaPx: Float,
) {
    if (deltaPx == 0f) return
    val end = rangeEndMs
    var start = visibleStartState.value
    var span = end - start
    val w = widthPx.coerceAtLeast(1f)
    val delta = ((deltaPx / w) * span * 1.15f).toLong()
    span = (span + delta).coerceIn(minViewSpanMs, maxSpanMs)
    start = (end - span).coerceIn(rangeStartMs, end - minViewSpanMs)
    visibleStartState.value = start
}

private data class UsdAxis(val yMin: Double, val yMax: Double, val ticks: List<Double>)

private val niceThousandSteps = listOf(
    1_000.0, 2_000.0, 5_000.0, 10_000.0, 20_000.0, 25_000.0, 50_000.0, 100_000.0,
    200_000.0, 250_000.0, 500_000.0, 1_000_000.0, 2_000_000.0, 5_000_000.0,
)

private fun computeUsdAxis(minV: Double, maxV: Double): UsdAxis {
    val yMin = minOf(0.0, minV)
    val pad = maxOf((maxV - yMin) * 0.08, 1000.0)
    val rawMax = maxV + pad
    val roughStep = (rawMax - yMin) / 4.0
    val step = niceThousandSteps.firstOrNull { it >= roughStep }
        ?: kotlin.math.ceil(roughStep / 1000.0) * 1000.0
    val yMax = kotlin.math.ceil(rawMax / step) * step
    val ticks = buildList {
        var v = yMin
        while (v <= yMax + step * 0.001) {
            add(v)
            v += step
        }
        if (size < 2) add(yMax)
    }
    return UsdAxis(yMin, ticks.last(), ticks)
}

/** Round to the nearest $1,000 for axis labels (e.g. $250,125 → $250k). */
private fun formatUsdAxisThousand(value: Double): String {
    val sign = if (value < 0) "-" else ""
    val rounded = kotlin.math.round(kotlin.math.abs(value) / 1000.0) * 1000.0
    return when {
        rounded >= 1_000_000.0 -> {
            val millions = rounded / 1_000_000.0
            if (millions % 1.0 == 0.0) {
                "${sign}$${millions.toLong()}M"
            } else {
                "${sign}$${String.format(Locale.US, "%.1f", millions)}M"
            }
        }
        rounded >= 1000.0 -> "${sign}$${(rounded / 1000.0).toLong()}k"
        else -> "${sign}$${rounded.toLong()}"
    }
}

private fun formatUsdDetail(value: Double, fmt: DecimalFormat): String {
    val formatted = fmt.format(kotlin.math.abs(value))
    return if (value < 0) "-$$formatted" else "$$formatted"
}

private fun formatSatsShort(sats: Long): String {
    return when {
        sats >= 100_000_000 -> String.format(Locale.US, "%.4f BTC", sats / 100_000_000.0)
        sats >= 1_000_000 -> String.format(Locale.US, "%.2fM", sats / 1_000_000.0)
        sats >= 10_000 -> String.format(Locale.US, "%.1fk", sats / 1_000.0)
        else -> sats.toString()
    }
}

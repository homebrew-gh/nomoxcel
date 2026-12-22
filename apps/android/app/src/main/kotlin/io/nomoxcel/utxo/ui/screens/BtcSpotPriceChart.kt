package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.BtcUsdHistoryPoint
import io.nomoxcel.utxo.ui.theme.LocalMonoTypography
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.floor

/**
 * Interactive BTC/USD spot price over time (same visual language as the Summary value chart).
 */
@Composable
fun BtcSpotPriceChart(
    points: List<BtcUsdHistoryPoint>,
    modifier: Modifier = Modifier,
) {
    if (points.size < 2) {
        Box(modifier) {}
        return
    }

    val scheme = MaterialTheme.colorScheme
    val lineColor = scheme.primary
    val fillColor = scheme.primary.copy(alpha = 0.14f)
    val axisColor = scheme.outline.copy(alpha = 0.5f)
    val gridColor = scheme.outline.copy(alpha = 0.18f)
    val accentGrid = scheme.primary.copy(alpha = 0.12f)

    val values = remember(points) {
        points.sortedBy { it.timestampMillis }.map { it.timestampMillis to it.priceUsdPerBtc }
    }
    val minV = values.minOf { it.second }
    val maxV = values.maxOf { it.second }
    val minT = values.minOf { it.first }.toFloat()
    val maxT = values.maxOf { it.first }.toFloat()
    val padUsd = ((maxV - minV) * 0.08).coerceAtLeast(1.0)
    val yMin = (minV - padUsd).toFloat()
    val yMax = (maxV + padUsd).toFloat()

    val dateFmt = remember { SimpleDateFormat("MMM yyyy", Locale.getDefault()) }
    val dateDetailFmt = remember { SimpleDateFormat("MMM d, yyyy", Locale.getDefault()) }
    val usdDetailFmt = remember { DecimalFormat("#,##0.00", DecimalFormatSymbols.getInstance(Locale.US)) }
    val mono = LocalMonoTypography.current
    val labelStyle = mono.bodySmall
    val muted = scheme.onSurfaceVariant

    var selectedIndex by remember(points) {
        mutableStateOf(values.lastIndex.coerceAtLeast(0))
    }
    LaunchedEffect(points) {
        selectedIndex = values.lastIndex.coerceAtLeast(0)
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
                .height(200.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier
                    .width(52.dp)
                    .fillMaxHeight()
                    .padding(end = 2.dp),
                verticalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = formatUsdAxisCompact(maxV),
                    style = labelStyle,
                    color = muted
                )
                Text(
                    text = formatUsdAxisCompact(minV),
                    style = labelStyle,
                    color = muted
                )
            }
            Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                Canvas(
                    modifier = Modifier
                        .fillMaxSize()
                        .pointerInput(minT, maxT, values) {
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

                    for (i in 1..3) {
                        val gy = chartTop + h * i / 4f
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

                    val sel = values.getOrNull(selectedIndex)
                    if (sel != null) {
                        val cx = xOf(sel.first)
                        val cy = yOf(sel.second)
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

        val sel = values.getOrNull(selectedIndex)
        if (sel != null) {
            Spacer(Modifier.height(8.dp))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 52.dp)
            ) {
                Text(
                    text = dateDetailFmt.format(Date(sel.first)),
                    style = mono.labelLarge,
                    color = scheme.primary
                )
                Spacer(Modifier.height(2.dp))
                Text(
                    text = "BTC ${formatUsdDetail(sel.second, usdDetailFmt)}",
                    style = mono.bodyMedium,
                    color = scheme.onSurface
                )
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 52.dp, top = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = dateFmt.format(Date(values.first().first)),
                style = labelStyle,
                color = muted
            )
            Text(
                text = dateFmt.format(Date(values.last().first)),
                style = labelStyle,
                color = muted
            )
        }
    }
}

private fun formatUsdAxisCompact(value: Double): String {
    val sign = if (value < 0) "-" else ""
    val v = kotlin.math.abs(value)
    return when {
        v >= 1_000_000.0 -> {
            val m = floor(v / 100_000.0) / 10.0
            "${sign}$${String.format(Locale.US, "%.1f", m)}M"
        }
        v >= 1000.0 -> {
            val k = floor(v / 100.0) / 10.0
            "${sign}$${String.format(Locale.US, "%.1f", k)}k"
        }
        else -> "${sign}$${String.format(Locale.US, "%.0f", v)}"
    }
}

private fun formatUsdDetail(value: Double, fmt: DecimalFormat): String {
    val formatted = fmt.format(kotlin.math.abs(value))
    return if (value < 0) "-$$formatted" else "$$formatted"
}

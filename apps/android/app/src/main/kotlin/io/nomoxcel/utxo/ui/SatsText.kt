package io.nomoxcel.utxo.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.R
import io.nomoxcel.utxo.ui.theme.JetBrainsMono
import java.text.NumberFormat
import java.util.Locale

private val satsIntegerFormat = NumberFormat.getIntegerInstance(Locale.US)

/** Formats a satoshi amount with the same grouping as [formatSatsString]. */
fun formatSatsString(value: Long): String = satsIntegerFormat.format(value)

/**
 * Displays a satoshi amount with the sats symbol (three bars + top/bottom ticks) followed by the formatted number,
 * like a currency display (e.g. $1,234.56 → [sats icon] 1,234).
 */
@Composable
fun SatsText(
    value: Long,
    modifier: Modifier = Modifier,
    style: TextStyle = MaterialTheme.typography.bodyMedium,
    color: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.onSurface
) {
    val iconSizeDp = with(LocalDensity.current) { style.fontSize.toDp() }
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            painter = painterResource(R.drawable.ic_sats_symbol),
            contentDescription = null,
            modifier = Modifier.size(iconSizeDp),
            tint = color
        )
        Spacer(Modifier.width(4.dp))
        Text(
            text = formatSatsString(value),
            style = style.copy(fontFamily = JetBrainsMono),
            color = color
        )
    }
}

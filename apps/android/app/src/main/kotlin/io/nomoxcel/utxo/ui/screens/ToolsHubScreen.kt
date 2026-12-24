package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.SavingsGoal
import io.nomoxcel.utxo.data.TaxProfile
import io.nomoxcel.utxo.data.isTaxProfileComplete

enum class InsightTool {
    SavingsGoals,
    TaxImpactCalculator,
    WealthProjector,
    TaxProfile,
}

@Composable
fun ToolsHubScreen(
    taxProfile: TaxProfile?,
    savingsGoals: List<SavingsGoal>,
    onSelectTool: (InsightTool) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val scrollState = rememberScrollState()
    val profileComplete = isTaxProfileComplete(taxProfile)

    Column(modifier = modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                Text("Insights", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                Text("Tools", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            }
            TextButton(onClick = onDismiss) { Text("Close") }
        }

        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(scrollState)
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                "Plan, project, and estimate — worked out from your own records.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            ToolCard(
                title = "Tax Profile",
                description = "Filing status, income, and state — required for tax tools.",
                complete = profileComplete,
                onClick = { onSelectTool(InsightTool.TaxProfile) },
            )
            ToolCard(
                title = "Savings Goals",
                description = "Track BTC or USD targets across your unspent stack.",
                complete = savingsGoals.isNotEmpty(),
                onClick = { onSelectTool(InsightTool.SavingsGoals) },
            )
            ToolCard(
                title = "Tax Impact Calculator",
                description = "Estimate capital gains tax with tax-advantageous lot selection.",
                complete = false,
                onClick = { onSelectTool(InsightTool.TaxImpactCalculator) },
            )
            ToolCard(
                title = "Wealth Projector",
                description = "Project your stack with optional DCA and power-law models.",
                complete = false,
                onClick = { onSelectTool(InsightTool.WealthProjector) },
            )
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun ToolCard(
    title: String,
    description: String,
    complete: Boolean,
    onClick: () -> Unit,
) {
    OutlinedCard(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        colors = CardDefaults.outlinedCardColors(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.Top,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(4.dp))
                Text(description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (complete) {
                Icon(
                    Icons.Default.CheckCircle,
                    contentDescription = "Complete",
                    tint = MaterialTheme.colorScheme.primary,
                )
            }
        }
    }
}

@Composable
fun ToolScreenHeader(
    title: String,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .statusBarsPadding()
            .padding(horizontal = 8.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TextButton(onClick = onBack) { Text("← All tools") }
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Spacer(Modifier.weight(0.001f))
    }
}

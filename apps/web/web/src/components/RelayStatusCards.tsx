import { MetricCard } from "../components/DataPage";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";
import { relayHostLabel, relayUrlsFromStatus } from "../lib/relayUrl";
import { useRelayData } from "../lib/useRelayData";

/** Relay sync status cards (Settings tab). */
export function RelayStatusCards() {
  const { status } = useAuth();
  const {
    recordCount,
    decryptedCount,
    purchases,
    utxos,
    loading,
    error,
    loadedAt,
  } = useRelayData();

  const relayUrls = relayUrlsFromStatus(status);
  const primaryLabel = relayHostLabel(relayUrls[0]);
  const relayDetail =
    error ??
    (relayUrls.length > 1
      ? `${primaryLabel ?? "Primary"} + ${relayUrls.length - 1} more`
      : primaryLabel ?? "Relay not configured");

  const relayTone = error ? "warn" : loading ? "default" : "success";
  const relayValue = error ? "Error" : loading && !loadedAt ? "Syncing…" : "Connected";

  const recordsValue =
    loading && !loadedAt ? "Loading…" : String(decryptedCount);
  const recordsDetail =
    recordCount === decryptedCount
      ? `${recordCount} kind-30078 events · ${purchases.length} purchases · ${utxos.length} UTXOs`
      : `${decryptedCount} of ${recordCount} events decrypted · ${purchases.length} purchases · ${utxos.length} UTXOs`;

  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <MetricCard
        label="Relay status"
        value={relayValue}
        detail={relayDetail}
        tone={relayTone}
      />
      <MetricCard
        label="Encrypted records"
        value={recordsValue}
        detail={recordsDetail}
      />
      <MetricCard
        label="Last refresh"
        value={loadedAt ? formatDateTime(loadedAt) : loading ? "Loading…" : "—"}
        detail={
          relayUrls.length > 1
            ? `Merged from ${relayUrls.length} relays`
            : "Relay fetch from this browser session"
        }
      />
    </div>
  );
}

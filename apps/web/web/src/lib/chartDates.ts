import type { Utxo } from "./appData";
import type { PurchasesByGroupId } from "./costBasis";

const DAY_MS = 86_400_000;
const FIVE_YEARS_MS = 5 * 365 * DAY_MS;

/** Parse date string to UTC ms at start of day, or null. */
export function parseDateToMs(value: string | null | undefined): number | null {
  const raw = value?.trim();
  if (!raw) return null;
  const direct = Date.parse(raw);
  if (!Number.isNaN(direct)) return direct;
  if (raw.length >= 10) {
    const parsed = Date.parse(`${raw.slice(0, 10)}T00:00:00Z`);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

function approximateMainnetBlockMs(height: number | null | undefined): number | null {
  if (height == null || height < 0 || height > 2_000_000) return null;
  const genesisUnixSec = 1_231_006_505;
  const avgSecPerBlock = 555;
  return (genesisUnixSec + height * avgSecPerBlock) * 1000;
}

export function acquisitionMs(
  utxo: Utxo,
  byGroup: PurchasesByGroupId,
): number | null {
  const fromReceived = parseDateToMs(utxo.received_at);
  const groupId = utxo.group_id;
  let fromGroup: number | null = null;
  if (groupId) {
    const groupPurchases = byGroup.get(groupId) ?? [];
    for (const slice of groupPurchases) {
      const t = parseDateToMs(slice.purchase.purchase_date);
      if (t != null && (fromGroup == null || t < fromGroup)) fromGroup = t;
    }
  }
  if (fromReceived != null && fromGroup != null) {
    return Math.min(fromReceived, fromGroup);
  }
  return fromReceived ?? fromGroup;
}

export function chartHistoryAcquisitionMs(
  utxo: Utxo,
  byGroup: PurchasesByGroupId,
): number | null {
  return acquisitionMs(utxo, byGroup) ?? approximateMainnetBlockMs(utxo.block_height);
}

export function chartHistoryFloorMs(nowMs = Date.now()): number {
  return nowMs - FIVE_YEARS_MS;
}

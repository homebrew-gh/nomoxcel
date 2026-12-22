import { api } from "./api";
import type { Purchase, Spend, Utxo } from "./appData";
import {
  D_TAG_PURCHASES_LEGACY,
  D_TAG_SPENDS_LEGACY,
  D_TAG_UTXOS_LEGACY,
  listsEqual,
  purchasesShardDTag,
  SHARD_COUNT,
  spendsShardDTag,
  type PurchasesShardedState,
  type SpendsShardedState,
  type UtxosShardedState,
  utxosShardDTag,
} from "./sharding";

const PAYLOAD_VERSION = 2;

type PurchaseListPayload = {
  v: number;
  updated_at: string;
  purchases: Purchase[];
};

type UtxoListPayload = {
  v: number;
  updated_at: string;
  utxos: Utxo[];
};

type SpendListPayload = {
  v: number;
  updated_at: string;
  spends: Spend[];
};

function nowIso(): string {
  return new Date().toISOString();
}

async function publishEncryptedPayload(dTag: string, payload: unknown): Promise<void> {
  await api.publishAppData({
    d_tag: dTag,
    plaintext: JSON.stringify(payload),
  });
}

/** Publish only changed purchase shards (legacy last — matches Android). */
export async function publishPurchasesDiff(
  before: PurchasesShardedState,
  after: PurchasesShardedState,
): Promise<void> {
  const updatedAt = nowIso();
  for (let index = 0; index < SHARD_COUNT; index += 1) {
    if (!listsEqual(before.shards[index], after.shards[index])) {
      const payload: PurchaseListPayload = {
        v: PAYLOAD_VERSION,
        updated_at: updatedAt,
        purchases: after.shards[index],
      };
      await publishEncryptedPayload(purchasesShardDTag(index), payload);
    }
  }
  if (!listsEqual(before.legacy, after.legacy)) {
    const payload: PurchaseListPayload = {
      v: PAYLOAD_VERSION,
      updated_at: updatedAt,
      purchases: after.legacy,
    };
    await publishEncryptedPayload(D_TAG_PURCHASES_LEGACY, payload);
  }
}

/** Publish only changed UTXO shards (legacy last — matches Android). */
export async function publishUtxosDiff(
  before: UtxosShardedState,
  after: UtxosShardedState,
): Promise<void> {
  const updatedAt = nowIso();
  for (let index = 0; index < SHARD_COUNT; index += 1) {
    if (!listsEqual(before.shards[index], after.shards[index])) {
      const payload: UtxoListPayload = {
        v: PAYLOAD_VERSION,
        updated_at: updatedAt,
        utxos: after.shards[index],
      };
      await publishEncryptedPayload(utxosShardDTag(index), payload);
    }
  }
  if (!listsEqual(before.legacy, after.legacy)) {
    const payload: UtxoListPayload = {
      v: PAYLOAD_VERSION,
      updated_at: updatedAt,
      utxos: after.legacy,
    };
    await publishEncryptedPayload(D_TAG_UTXOS_LEGACY, payload);
  }
}

/** Publish only changed spend shards (legacy last — matches Android). */
export async function publishSpendsDiff(
  before: SpendsShardedState,
  after: SpendsShardedState,
): Promise<void> {
  const updatedAt = nowIso();
  for (let index = 0; index < SHARD_COUNT; index += 1) {
    if (!listsEqual(before.shards[index], after.shards[index])) {
      const payload: SpendListPayload = {
        v: PAYLOAD_VERSION,
        updated_at: updatedAt,
        spends: after.shards[index],
      };
      await publishEncryptedPayload(spendsShardDTag(index), payload);
    }
  }
  if (!listsEqual(before.legacy, after.legacy)) {
    const payload: SpendListPayload = {
      v: PAYLOAD_VERSION,
      updated_at: updatedAt,
      spends: after.legacy,
    };
    await publishEncryptedPayload(D_TAG_SPENDS_LEGACY, payload);
  }
}

export async function publishReplaceable(dTag: string, payload: unknown): Promise<void> {
  await publishEncryptedPayload(dTag, payload);
}

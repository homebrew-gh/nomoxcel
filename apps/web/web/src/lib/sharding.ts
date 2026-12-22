import type { Purchase, Spend, Utxo } from "./appData";

export const SHARD_COUNT = 4;

export const D_TAG_PURCHASES_LEGACY = "io.nomoxcel.utxo.purchases";
export const D_TAG_UTXOS_LEGACY = "io.nomoxcel.utxo.utxos";
export const D_TAG_SPENDS_LEGACY = "io.nomoxcel.utxo.spends";

export function purchasesShardDTag(index: number): string {
  return `${D_TAG_PURCHASES_LEGACY}.s.${index}`;
}

export function utxosShardDTag(index: number): string {
  return `${D_TAG_UTXOS_LEGACY}.s.${index}`;
}

export function spendsShardDTag(index: number): string {
  return `${D_TAG_SPENDS_LEGACY}.s.${index}`;
}

const shardCache = new Map<string, number>();

/** Stable SHA-256 shard index — matches Android [shardOf]. */
export async function shardOf(id: string): Promise<number> {
  const cached = shardCache.get(id);
  if (cached !== undefined) return cached;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(id),
  );
  const index = new Uint8Array(digest)[0] % SHARD_COUNT;
  shardCache.set(id, index);
  return index;
}

export type PurchasesShardedState = {
  legacy: Purchase[];
  shards: Purchase[][];
};

export type UtxosShardedState = {
  legacy: Utxo[];
  shards: Utxo[][];
};

export type SpendsShardedState = {
  legacy: Spend[];
  shards: Spend[][];
};

export function purchasesAll(state: PurchasesShardedState): Purchase[] {
  return [...state.legacy, ...state.shards.flat()];
}

export function utxosAll(state: UtxosShardedState): Utxo[] {
  return [...state.legacy, ...state.shards.flat()];
}

async function migrateLegacyPurchases(
  state: PurchasesShardedState,
): Promise<PurchasesShardedState> {
  if (state.legacy.length === 0) return state;
  const shards = state.shards.map((list) => [...list]);
  for (const purchase of state.legacy) {
    const index = await shardOf(purchase.id);
    shards[index] = [...shards[index], purchase];
  }
  return { legacy: [], shards };
}

async function migrateLegacyUtxos(state: UtxosShardedState): Promise<UtxosShardedState> {
  if (state.legacy.length === 0) return state;
  const shards = state.shards.map((list) => [...list]);
  for (const utxo of state.legacy) {
    const index = await shardOf(utxo.id);
    shards[index] = [...shards[index], utxo];
  }
  return { legacy: [], shards };
}

export async function applyPurchaseAdd(
  state: PurchasesShardedState,
  purchase: Purchase,
): Promise<PurchasesShardedState> {
  const migrated = await migrateLegacyPurchases(state);
  const index = await shardOf(purchase.id);
  const shards = migrated.shards.map((list, i) =>
    i === index ? [...list, purchase] : list,
  );
  return { ...migrated, shards };
}

export async function applyPurchaseUpdate(
  state: PurchasesShardedState,
  purchase: Purchase,
): Promise<PurchasesShardedState> {
  const migrated = await migrateLegacyPurchases(state);
  const index = await shardOf(purchase.id);
  const shards = migrated.shards.map((list, i) =>
    i === index ? list.map((item) => (item.id === purchase.id ? purchase : item)) : list,
  );
  return { ...migrated, shards };
}

export async function applyPurchaseDelete(
  state: PurchasesShardedState,
  purchaseId: string,
): Promise<PurchasesShardedState> {
  const migrated = await migrateLegacyPurchases(state);
  const index = await shardOf(purchaseId);
  const shards = migrated.shards.map((list, i) =>
    i === index ? list.filter((item) => item.id !== purchaseId) : list,
  );
  return { ...migrated, shards };
}

export async function redistributePurchases(
  purchases: Purchase[],
): Promise<PurchasesShardedState> {
  const shards: Purchase[][] = Array.from({ length: SHARD_COUNT }, () => []);
  for (const purchase of purchases) {
    const index = await shardOf(purchase.id);
    shards[index] = [...shards[index], purchase];
  }
  return { legacy: [], shards };
}

export async function applyUtxoAdd(
  state: UtxosShardedState,
  utxo: Utxo,
): Promise<UtxosShardedState> {
  const migrated = await migrateLegacyUtxos(state);
  const index = await shardOf(utxo.id);
  const shards = migrated.shards.map((list, i) =>
    i === index ? [...list, utxo] : list,
  );
  return { ...migrated, shards };
}

export async function applyUtxoUpdate(
  state: UtxosShardedState,
  utxo: Utxo,
): Promise<UtxosShardedState> {
  const migrated = await migrateLegacyUtxos(state);
  const index = await shardOf(utxo.id);
  const shards = migrated.shards.map((list, i) =>
    i === index ? list.map((item) => (item.id === utxo.id ? utxo : item)) : list,
  );
  return { ...migrated, shards };
}

export async function applyUtxoDelete(
  state: UtxosShardedState,
  utxoId: string,
): Promise<UtxosShardedState> {
  const migrated = await migrateLegacyUtxos(state);
  const index = await shardOf(utxoId);
  const shards = migrated.shards.map((list, i) =>
    i === index ? list.filter((item) => item.id !== utxoId) : list,
  );
  return { ...migrated, shards };
}

export async function redistributeUtxos(utxos: Utxo[]): Promise<UtxosShardedState> {
  const shards: Utxo[][] = Array.from({ length: SHARD_COUNT }, () => []);
  for (const utxo of utxos) {
    const index = await shardOf(utxo.id);
    shards[index] = [...shards[index], utxo];
  }
  return { legacy: [], shards };
}

export function emptyPurchasesState(): PurchasesShardedState {
  return { legacy: [], shards: Array.from({ length: SHARD_COUNT }, () => []) };
}

export function emptyUtxosState(): UtxosShardedState {
  return { legacy: [], shards: Array.from({ length: SHARD_COUNT }, () => []) };
}

async function migrateLegacySpends(state: SpendsShardedState): Promise<SpendsShardedState> {
  if (state.legacy.length === 0) return state;
  const shards = state.shards.map((list) => [...list]);
  for (const spend of state.legacy) {
    const index = await shardOf(spend.id);
    shards[index] = [...shards[index], spend];
  }
  return { legacy: [], shards };
}

export function spendsAll(state: SpendsShardedState): Spend[] {
  return [...state.legacy, ...state.shards.flat()];
}

export async function redistributeSpends(spends: Spend[]): Promise<SpendsShardedState> {
  const shards: Spend[][] = Array.from({ length: SHARD_COUNT }, () => []);
  for (const spend of spends) {
    const index = await shardOf(spend.id);
    shards[index] = [...shards[index], spend];
  }
  return { legacy: [], shards };
}

export async function applySpendUpdate(
  state: SpendsShardedState,
  spend: Spend,
): Promise<SpendsShardedState> {
  const migrated = await migrateLegacySpends(state);
  const index = await shardOf(spend.id);
  const shards = migrated.shards.map((list, i) =>
    i === index ? list.map((item) => (item.id === spend.id ? spend : item)) : list,
  );
  return { ...migrated, shards };
}

export async function applySpendDelete(
  state: SpendsShardedState,
  spendId: string,
): Promise<SpendsShardedState> {
  const migrated = await migrateLegacySpends(state);
  const index = await shardOf(spendId);
  const shards = migrated.shards.map((list, i) =>
    i === index ? list.filter((item) => item.id !== spendId) : list,
  );
  return { ...migrated, shards };
}

export function emptySpendsState(): SpendsShardedState {
  return { legacy: [], shards: Array.from({ length: SHARD_COUNT }, () => []) };
}

export function listsEqual<T>(left: T[], right: T[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

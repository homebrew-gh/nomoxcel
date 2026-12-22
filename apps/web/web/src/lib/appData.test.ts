import { describe, expect, it } from "vitest";
import type { AppDataRecord } from "./api";
import {
  D_TAG_PURCHASE_GROUPS,
  D_TAG_TRANSFERS,
  D_TAG_UTXOS,
  D_TAG_WALLETS,
  activeWallets,
  parseRelayData,
  transferWalletDisplayName,
  walletDisplayName,
} from "./appData";

function record(dTag: string, payload: unknown): AppDataRecord {
  return {
    event_id: dTag,
    d_tag: dTag,
    ciphertext: "",
    plaintext: JSON.stringify(payload),
  };
}

describe("relay parsing validation", () => {
  it("rejects malformed transfer arithmetic, unsafe sats, and duplicate sources", () => {
    const parsed = parseRelayData([
      record(D_TAG_TRANSFERS, {
        v: 2,
        updated_at: "2026-01-01T00:00:00Z",
        transfers: [
          {
            id: "t",
            operation_id: "op",
            status: "committed",
            revision: 1,
            transfer_date: "2026-01-01T00:00:00Z",
            network_fees_sats: 1,
            sources: [
              {
                utxo_id: "a#0",
                txid: "a",
                vout: 0,
                amount_sats: Number.MAX_SAFE_INTEGER + 1,
                allocations: [],
              },
              {
                utxo_id: "a#0",
                txid: "a",
                vout: 0,
                amount_sats: 1,
                allocations: [],
              },
            ],
            destination: {
              utxo_id: "b#0",
              txid: "b",
              vout: 0,
              amount_sats: 1,
              group_id: "g",
              allocations: [],
            },
          },
        ],
      }),
    ]);
    expect(parsed.transfers).toEqual([]);
    expect(parsed.errors).toContain(`${D_TAG_TRANSFERS}[0]: invalid record`);
  });

  it("accepts v2 fallback allocations as first-class group ownership", () => {
    const parsed = parseRelayData([
      record(D_TAG_PURCHASE_GROUPS, {
        v: 2,
        updated_at: "2026-01-01T00:00:00Z",
        groups: [
          {
            id: "g",
            name: "Manual",
            purchase_ids: [],
            allocations: [
              {
                purchase_id: null,
                sats: 10,
                fees_sats: 0,
                acquired_at: "2020-01-01T00:00:00Z",
                basis_usd_total: 5,
                is_fallback: true,
              },
            ],
          },
        ],
      }),
    ]);
    expect(parsed.purchaseGroups).toHaveLength(1);
    expect(parsed.errors).toEqual([]);
  });

  it("rejects every UTXO that duplicates active group ownership", () => {
    const parsed = parseRelayData([
      record(D_TAG_PURCHASE_GROUPS, {
        v: 2,
        updated_at: "2026-01-01T00:00:00Z",
        groups: [{ id: "g", name: "Group", purchase_ids: [], allocations: [] }],
      }),
      record(D_TAG_UTXOS, {
        v: 2,
        updated_at: "2026-01-01T00:00:00Z",
        utxos: [
          { id: "a#0", txid: "a", vout: 0, amount_sats: 10, group_id: "g" },
          { id: "b#0", txid: "b", vout: 0, amount_sats: 10, group_id: "g" },
        ],
      }),
    ]);
    expect(parsed.utxos).toEqual([]);
    expect(parsed.errors).toContain(
      `${D_TAG_UTXOS}: duplicate active ownership for purchase group g`,
    );
  });

  it.each([
    ["missing snapshot fields", { id: "g", name: "Group" }],
    [
      "snapshot allocation mismatch",
      {
        id: "g",
        name: "Group",
        purchase_ids: ["p1"],
        allocations: [],
        created_at: "2024-01-01T00:00:00Z",
      },
    ],
  ])("rejects malformed group_snapshot: %s", (_label, snapshot) => {
    const parsed = parseRelayData([
      record(D_TAG_TRANSFERS, {
        v: 2,
        updated_at: "2026-01-01T00:00:00Z",
        transfers: [validTransfer(snapshot)],
      }),
    ]);
    expect(parsed.transfers).toEqual([]);
    expect(parsed.errors).toContain(`${D_TAG_TRANSFERS}[0]: invalid record`);
  });

  it("validates destination sats and fees independently", () => {
    const badSats = validTransfer(null);
    badSats.destination.allocations[0].sats = 98;
    const badFees = validTransfer(null);
    badFees.destination.allocations[0].fees_sats = 0;
    for (const transfer of [badSats, badFees]) {
      const parsed = parseRelayData([
        record(D_TAG_TRANSFERS, {
          v: 2,
          updated_at: "2026-01-01T00:00:00Z",
          transfers: [transfer],
        }),
      ]);
      expect(parsed.transfers).toEqual([]);
    }
  });

  it("rejects unknown transfer, source, destination, allocation, and snapshot keys", () => {
    const snapshot = validSnapshot();
    const mutate = [
      (transfer: ReturnType<typeof validTransfer>) =>
        Object.assign(transfer, { unexpected: true }),
      (transfer: ReturnType<typeof validTransfer>) =>
        Object.assign(transfer.sources[0], { unexpected: true }),
      (transfer: ReturnType<typeof validTransfer>) =>
        Object.assign(transfer.destination, { unexpected: true }),
      (transfer: ReturnType<typeof validTransfer>) =>
        Object.assign(transfer.sources[0].allocations[0], { unexpected: true }),
      (transfer: ReturnType<typeof validTransfer>) =>
        Object.assign(transfer.sources[0].group_snapshot as object, {
          unexpected: true,
        }),
    ];
    for (const addUnknownKey of mutate) {
      const transfer = validTransfer(structuredClone(snapshot));
      addUnknownKey(transfer);
      const parsed = parseRelayData([
        record(D_TAG_TRANSFERS, {
          v: 2,
          updated_at: "2026-01-01T00:00:00Z",
          transfers: [transfer],
        }),
      ]);
      expect(parsed.transfers).toEqual([]);
    }
  });

  it("requires source allocations to exactly match the normalized group snapshot", () => {
    const transfer = validTransfer(validSnapshot());
    transfer.sources[0].allocations[0].acquired_at =
      "2025-01-01T00:00:00Z";
    const parsed = parseRelayData([
      record(D_TAG_TRANSFERS, {
        v: 2,
        updated_at: "2026-01-01T00:00:00Z",
        transfers: [transfer],
      }),
    ]);
    expect(parsed.transfers).toEqual([]);
    expect(parsed.errors).toContain(`${D_TAG_TRANSFERS}[0]: invalid record`);
  });

  it("accepts wallet_name snapshots and old transfers without them", () => {
    const withNames = validTransfer(null);
    Object.assign(withNames.sources[0], {
      wallet_id: "cold",
      wallet_name: "Cold at transfer",
    });
    Object.assign(withNames.destination, {
      wallet_id: "hot",
      wallet_name: "Hot at transfer",
    });
    for (const transfer of [withNames, validTransfer(null)]) {
      const parsed = parseRelayData([
        record(D_TAG_TRANSFERS, {
          v: 2,
          updated_at: "2026-01-01T00:00:00Z",
          transfers: [transfer],
        }),
      ]);
      expect(parsed.transfers).toHaveLength(1);
      expect(parsed.errors).toEqual([]);
    }
  });

  it("rejects malformed wallet_name while preserving strict extra-key rejection", () => {
    const malformed = validTransfer(null);
    Object.assign(malformed.sources[0], { wallet_name: 42 });
    const parsed = parseRelayData([
      record(D_TAG_TRANSFERS, {
        v: 2,
        updated_at: "2026-01-01T00:00:00Z",
        transfers: [malformed],
      }),
    ]);
    expect(parsed.transfers).toEqual([]);
    expect(parsed.errors).toContain(`${D_TAG_TRANSFERS}[0]: invalid record`);
  });

  it("keeps archived wallets resolvable but excludes them from active selectors", () => {
    const parsed = parseRelayData([
      record(D_TAG_WALLETS, {
        v: 2,
        updated_at: "2026-01-01T00:00:00Z",
        wallets: [
          { id: "active", name: "Active" },
          {
            id: "archived",
            name: "Historical",
            archived_at: "2026-01-01T00:00:00Z",
          },
        ],
      }),
    ]);
    expect(activeWallets(parsed.wallets).map((wallet) => wallet.id)).toEqual([
      "active",
    ]);
    expect(
      transferWalletDisplayName("archived", undefined, parsed.wallets),
    ).toBe("Historical");
    expect(walletDisplayName("archived", parsed.wallets)).toBe("Historical");
  });
});

function validSnapshot() {
  return {
    id: "g",
    name: "Group",
    purchase_ids: ["p1"],
    allocations: [{
      purchase_id: "p1",
      sats: 100,
      fees_sats: 0,
      acquired_at: "2024-01-01T00:00:00Z",
      basis_usd_total: null,
      is_fallback: false,
    }],
    created_at: "2024-01-01T00:00:00Z",
  };
}

function validTransfer(groupSnapshot: unknown) {
  return {
    id: "t",
    operation_id: "op",
    status: "committed",
    revision: 1,
    transfer_date: "2026-01-01T00:00:00Z",
    network_fees_sats: 1,
    sources: [{
      utxo_id: "a#0",
      txid: "a",
      vout: 0,
      amount_sats: 100,
      group_id: groupSnapshot ? "g" : null,
      allocations: [{
        purchase_id: "p1",
        sats: 100,
        fees_sats: 0,
        acquired_at: "2024-01-01T00:00:00Z",
        basis_usd_total: null,
        is_fallback: false,
      }],
      group_snapshot: groupSnapshot,
    }],
    destination: {
      utxo_id: "b#0",
      txid: "b",
      vout: 0,
      amount_sats: 99,
      group_id: "dest",
      allocations: [{
        purchase_id: "p1",
        sats: 99,
        fees_sats: 1,
        acquired_at: "2024-01-01T00:00:00Z",
        basis_usd_total: null,
        is_fallback: false,
      }],
    },
  };
}

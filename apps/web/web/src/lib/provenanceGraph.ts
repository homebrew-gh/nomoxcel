import type {
  Purchase,
  PurchaseGroup,
  Spend,
  Transfer,
  Utxo,
  Wallet,
} from "./appData";
import {
  transferWalletDisplayName,
  walletDisplayName,
} from "./appData";
import { resolveSourceLots, transferCreatingUtxo } from "./transferMath";

export type ProvenanceNodeKind =
  | "purchase"
  | "utxo"
  | "transfer"
  | "fee"
  | "spend";

export type ProvenanceNode = {
  id: string;
  kind: ProvenanceNodeKind;
  column: number;
  label: string;
  subtitle: string;
  walletName?: string | null;
  amountSats?: number | null;
  transferId?: string | null;
  purchaseId?: string | null;
  utxoId?: string | null;
  spendId?: string | null;
  isFallback?: boolean;
  isActive?: boolean;
};

export type ProvenanceEdge = {
  id: string;
  from: string;
  to: string;
  kind: "assign" | "transfer" | "fee" | "spend";
};

export type ProvenanceGraph = {
  nodes: ProvenanceNode[];
  edges: ProvenanceEdge[];
  columns: string[];
};

function truncateAddr(value: string | null | undefined, n = 10): string {
  if (!value) return "—";
  if (value.length <= n + 3) return value;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

/**
 * Build a left-to-right provenance graph for a tip UTXO (or its lineage).
 * Columns: Acquire → hops (UTXOs / transfers) → optional Spend.
 */
export function buildProvenanceGraph(input: {
  focusUtxoId: string;
  purchases: Purchase[];
  groups: PurchaseGroup[];
  utxos: Utxo[];
  transfers: Transfer[];
  spends: Spend[];
  wallets: Wallet[];
}): ProvenanceGraph {
  const { focusUtxoId, purchases, groups, utxos, transfers, spends, wallets } =
    input;

  /** The transaction and output of each coin known by an id of its own. */
  const outpoints = new Map<string, string>();
  const known = (id: string, coin: { txid: string; vout: number }) => {
    if (coin.txid !== "pending") outpoints.set(id, `${coin.txid}#${coin.vout}`);
  };
  for (const utxo of utxos) known(utxo.id, utxo);
  for (const { sources, destination, change } of transfers) {
    for (const coin of [...sources, destination, ...(change ? [change] : [])]) known(coin.utxo_id, coin);
  }
  for (const spend of spends) {
    for (const { utxo } of spend.source_snapshots ?? []) known(utxo.id, utxo);
  }

  const nodes: ProvenanceNode[] = [];
  const edges: ProvenanceEdge[] = [];
  const nodeIds = new Set<string>();

  const addNode = (node: ProvenanceNode) => {
    if (nodeIds.has(node.id)) {
      if (node.kind === "purchase" && node.amountSats != null) {
        const existing = nodes.find((candidate) => candidate.id === node.id);
        if (existing) {
          existing.amountSats = (existing.amountSats ?? 0) + node.amountSats;
        }
      }
      return;
    }
    nodeIds.add(node.id);
    nodes.push(node);
  };

  // Walk backward from focus through transfer destinations → sources.
  type Hop = {
    utxoId: string;
    address: string | null;
    walletId: string | null;
    walletName: string | null;
    amountSats: number;
    groupId: string | null;
    transferInto: Transfer | null;
    isActive: boolean;
  };

  const hops: Hop[] = [];
  const visited = new Set<string>();
  let frontier: string[] = [focusUtxoId];

  while (frontier.length > 0) {
    const nextFrontier: string[] = [];
    for (const utxoId of frontier) {
      if (visited.has(utxoId)) continue;
      visited.add(utxoId);

      const active = utxos.find((u) => u.id === utxoId);
      const createdBy = transferCreatingUtxo(transfers, utxoId);
      const createdOutput =
        createdBy?.destination.utxo_id === utxoId
          ? createdBy.destination
          : createdBy?.change?.utxo_id === utxoId
            ? createdBy.change
            : null;

      if (active) {
        hops.push({
          utxoId,
          address: active.address ?? null,
          walletId: active.wallet_id ?? null,
          walletName: null,
          amountSats: active.amount_sats,
          groupId: active.group_id ?? null,
          transferInto: createdBy ?? null,
          isActive: true,
        });
      } else if (createdBy && createdOutput) {
        hops.push({
          utxoId,
          address: createdOutput.address ?? null,
          walletId: createdOutput.wallet_id ?? null,
          walletName: createdOutput.wallet_name ?? null,
          amountSats: createdOutput.amount_sats,
          groupId: createdOutput.group_id,
          transferInto: createdBy,
          isActive: false,
        });
      } else {
        // Might be a source snapshot only.
        const asSource = transfers
          .flatMap((t) => t.sources.map((s) => ({ t, s })))
          .find(({ s }) => s.utxo_id === utxoId);
        if (asSource) {
          hops.push({
            utxoId,
            address: asSource.s.address ?? null,
            walletId: asSource.s.wallet_id ?? null,
            walletName: asSource.s.wallet_name ?? null,
            amountSats: asSource.s.amount_sats,
            groupId: asSource.s.group_id ?? null,
            transferInto: null,
            isActive: false,
          });
        }
      }

      if (createdBy) {
        for (const source of createdBy.sources) {
          nextFrontier.push(source.utxo_id);
        }
      }
    }
    frontier = nextFrontier;
  }

  // Also include source-only hops that feed transfers into the lineage.
  for (const hop of [...hops]) {
    if (!hop.transferInto) continue;
    for (const source of hop.transferInto.sources) {
      if (visited.has(source.utxo_id)) continue;
      visited.add(source.utxo_id);
      hops.push({
        utxoId: source.utxo_id,
        address: source.address ?? null,
        walletId: source.wallet_id ?? null,
        walletName: source.wallet_name ?? null,
        amountSats: source.amount_sats,
        groupId: source.group_id ?? null,
        transferInto: transferCreatingUtxo(transfers, source.utxo_id) ?? null,
        isActive: utxos.some((u) => u.id === source.utxo_id),
      });
    }
  }

  // Column layout: purchases(0), then for each transfer hop: sources, transfer+fee, dest...
  // Simpler: assign depth by walking from roots (no transferInto) = column 1, purchases = 0.
  const depth = new Map<string, number>();
  const roots = hops.filter((h) => !h.transferInto);
  for (const root of roots) depth.set(root.utxoId, 1);

  let changed = true;
  while (changed) {
    changed = false;
    for (const hop of hops) {
      if (!hop.transferInto) continue;
      const sourceDepths = hop.transferInto.sources.map(
        (s) => depth.get(s.utxo_id) ?? 1,
      );
      const next = Math.max(...sourceDepths, 1) + 2; // +1 transfer column, +1 dest
      const prev = depth.get(hop.utxoId);
      if (prev == null || next > prev) {
        depth.set(hop.utxoId, next);
        changed = true;
      }
    }
  }

  const maxDepth = Math.max(1, ...depth.values());

  // Purchases for root hops
  for (const hop of roots) {
    const active = utxos.find((u) => u.id === hop.utxoId);
    const sourceSnap = transfers
      .flatMap((t) => t.sources)
      .find((s) => s.utxo_id === hop.utxoId);

    if (active) {
      const lots = resolveSourceLots(active, groups, purchases);
      for (const lot of lots) {
        if (!lot.purchaseId) {
          const pid = `purchase:fallback:${hop.utxoId}`;
          addNode({
            id: pid,
            kind: "purchase",
            column: 0,
            label: lot.isFallback ? "Unsubstantiated" : "Purchase",
            subtitle: lot.acquiredAt?.slice(0, 10) ?? "—",
            amountSats: lot.sats,
            isFallback: true,
          });
          edges.push({
            id: `${pid}->utxo:${hop.utxoId}`,
            from: pid,
            to: `utxo:${hop.utxoId}`,
            kind: "assign",
          });
          continue;
        }
        const purchase = purchases.find((p) => p.id === lot.purchaseId);
        const pid = `purchase:${lot.purchaseId}`;
        addNode({
          id: pid,
          kind: "purchase",
          column: 0,
          label: purchase?.exchange ?? lot.purchaseId,
          subtitle: (purchase?.purchase_date ?? lot.acquiredAt ?? "").slice(0, 10),
          amountSats: lot.sats,
          purchaseId: lot.purchaseId,
        });
        edges.push({
          id: `${pid}->utxo:${hop.utxoId}`,
          from: pid,
          to: `utxo:${hop.utxoId}`,
          kind: "assign",
        });
      }
    } else if (sourceSnap) {
      for (const alloc of sourceSnap.allocations) {
        if (alloc.purchase_id) {
          const purchase = purchases.find((p) => p.id === alloc.purchase_id);
          const pid = `purchase:${alloc.purchase_id}`;
          addNode({
            id: pid,
            kind: "purchase",
            column: 0,
            label: purchase?.exchange ?? alloc.purchase_id,
            subtitle: (purchase?.purchase_date ?? alloc.acquired_at ?? "").slice(
              0,
              10,
            ),
            amountSats: alloc.sats,
            purchaseId: alloc.purchase_id,
            isFallback: Boolean(alloc.is_fallback),
          });
          edges.push({
            id: `${pid}->utxo:${hop.utxoId}`,
            from: pid,
            to: `utxo:${hop.utxoId}`,
            kind: "assign",
          });
        } else {
          const pid = `purchase:fallback:${hop.utxoId}`;
          addNode({
            id: pid,
            kind: "purchase",
            column: 0,
            label: "Unsubstantiated",
            subtitle: (alloc.acquired_at ?? "").slice(0, 10) || "—",
            amountSats: alloc.sats,
            isFallback: true,
          });
          edges.push({
            id: `${pid}->utxo:${hop.utxoId}`,
            from: pid,
            to: `utxo:${hop.utxoId}`,
            kind: "assign",
          });
        }
      }
    }
  }

  for (const hop of hops) {
    const col = depth.get(hop.utxoId) ?? 1;
    addNode({
      id: `utxo:${hop.utxoId}`,
      kind: "utxo",
      column: col,
      label: truncateAddr(hop.address) || "Coin",
      subtitle: outpoints.get(hop.utxoId) ?? "No transaction id",
      walletName: hop.isActive
        ? walletDisplayName(hop.walletId, wallets)
        : transferWalletDisplayName(hop.walletId, hop.walletName, wallets),
      amountSats: hop.amountSats,
      utxoId: hop.utxoId,
      isActive: hop.isActive,
      isFallback: !hop.groupId,
    });

    if (hop.transferInto) {
      const t = hop.transferInto;
      const transferCol = col - 1;
      const tid = `transfer:${t.id}`;
      addNode({
        id: tid,
        kind: "transfer",
        column: Math.max(1, transferCol),
        label: t.label?.trim() || "Transfer",
        subtitle: `${t.network_fees_sats.toLocaleString()} sat fee · non-taxable`,
        transferId: t.id,
        amountSats: t.destination.amount_sats,
      });
      for (const source of t.sources) {
        edges.push({
          id: `utxo:${source.utxo_id}->${tid}`,
          from: `utxo:${source.utxo_id}`,
          to: tid,
          kind: "transfer",
        });
      }
      edges.push({
        id: `${tid}->utxo:${hop.utxoId}`,
        from: tid,
        to: `utxo:${hop.utxoId}`,
        kind: "transfer",
      });
      if (t.network_fees_sats > 0) {
        const feeId = `fee:${t.id}`;
        addNode({
          id: feeId,
          kind: "fee",
          column: Math.max(1, transferCol),
          label: "Fee sink",
          subtitle: `${t.network_fees_sats.toLocaleString()} sats (not a sale)`,
          amountSats: t.network_fees_sats,
          transferId: t.id,
        });
        edges.push({
          id: `${tid}->${feeId}`,
          from: tid,
          to: feeId,
          kind: "fee",
        });
      }
    }
  }

  // Spends that dispose the focus (or any hop tip)
  for (const spend of spends) {
    const disposals =
      spend.utxo_disposals?.map((d) => d.utxo_id) ?? spend.utxo_ids;
    for (const utxoId of disposals) {
      if (!visited.has(utxoId) && utxoId !== focusUtxoId) continue;
      const sid = `spend:${spend.id}`;
      addNode({
        id: sid,
        kind: "spend",
        column: maxDepth + 1,
        label: spend.exchange_vendor || "Spend",
        subtitle: (spend.spend_date ?? "").slice(0, 10) || "Disposal",
        spendId: spend.id,
        amountSats: spend.total_sats,
      });
      edges.push({
        id: `utxo:${utxoId}->${sid}`,
        from: `utxo:${utxoId}`,
        to: sid,
        kind: "spend",
      });
    }
  }

  const maxCol = Math.max(0, ...nodes.map((n) => n.column));
  const columns: string[] = [];
  for (let c = 0; c <= maxCol; c += 1) {
    if (c === 0) columns.push("Acquire");
    else if (nodes.some((n) => n.column === c && n.kind === "spend"))
      columns.push("Sale");
    else if (nodes.some((n) => n.column === c && n.kind === "transfer"))
      columns.push("Transfer");
    else columns.push(`Hop ${c}`);
  }

  nodes.sort((a, b) => a.column - b.column || a.id.localeCompare(b.id));

  return { nodes, edges, columns };
}

export function lineageNodeIds(
  graph: ProvenanceGraph,
  selectedId: string,
): Set<string> {
  const result = new Set<string>([selectedId]);
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  for (const edge of graph.edges) {
    incoming.set(edge.to, [...(incoming.get(edge.to) ?? []), edge.from]);
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge.to]);
  }

  const walk = (start: string, map: Map<string, string[]>) => {
    const stack = [start];
    while (stack.length) {
      const id = stack.pop()!;
      for (const next of map.get(id) ?? []) {
        if (!result.has(next)) {
          result.add(next);
          stack.push(next);
        }
      }
    }
  };
  walk(selectedId, incoming);
  walk(selectedId, outgoing);
  return result;
}

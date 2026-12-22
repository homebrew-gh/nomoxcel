import type { AuthStatus } from "../lib/api";

/** Shown on setup when StartOS has wired the local nostr-rs-relay package. */
export function DetectedRelayNotice({ status }: { status: AuthStatus }) {
  const url = status.detected_relay_url?.trim();
  if (!url) return null;
  const label = status.detected_relay_label?.trim() || "Nostr RS Relay";

  return (
    <div
      className="rounded-card bg-surfaceVariant/40 border border-outline p-3 text-sm space-y-1"
      role="status"
    >
      <p className="text-onSurface">
        This Start9 server has <span className="font-medium">{label}</span> installed.
        NoMoXcel will sync through it automatically — no relay URL to enter.
      </p>
      <p className="text-onSurfaceVariant text-xs font-mono break-all">{url}</p>
    </div>
  );
}

export function hasDetectedRelay(status: AuthStatus | null | undefined): boolean {
  return Boolean(status?.detected_relay_url?.trim());
}

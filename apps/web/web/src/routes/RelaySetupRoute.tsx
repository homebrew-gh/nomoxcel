import { useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { AuthCard } from "../components/AuthCard";
import { DetectedRelayNotice, hasDetectedRelay } from "../components/DetectedRelayNotice";
import { ApiError, api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { isAllowedRelayUrl, hasRelayConfigured, RELAY_URL_POLICY } from "../lib/relayUrl";

export function RelaySetupRoute() {
  const { status, loading, refresh } = useAuth();
  const navigate = useNavigate();
  const autoRelay = hasDetectedRelay(status);
  const [relayUrl, setRelayUrl] = useState(status?.relay_url ?? "wss://");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (loading || !status?.unlocked || !autoRelay || hasRelayConfigured(status)) return;
    let cancelled = false;
    (async () => {
      setSubmitting(true);
      setError(null);
      try {
        await api.setRelay({ relay_urls: [], relay_url: "" });
        if (cancelled) return;
        await refresh();
        navigate("/app/home", { replace: true });
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof ApiError ? e.message : "Could not save relay.");
          setSubmitting(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [autoRelay, loading, navigate, refresh, status]);

  if (loading) return null;
  if (!status?.has_state) return <Navigate to="/setup" replace />;
  if (!status.unlocked) return <Navigate to="/unlock" replace />;
  if (hasRelayConfigured(status)) return <Navigate to="/app/home" replace />;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!autoRelay && !isAllowedRelayUrl(relayUrl)) {
      setError(RELAY_URL_POLICY);
      return;
    }
    setSubmitting(true);
    try {
      await api.setRelay(
        autoRelay
          ? { relay_urls: [], relay_url: "" }
          : { relay_urls: [relayUrl], relay_url: relayUrl },
      );
      await refresh();
      navigate("/app/home", { replace: true });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save relay.");
    } finally {
      setSubmitting(false);
    }
  };

  if (autoRelay && submitting && !error) {
    return (
      <AuthCard
        title="Set up your Nostr relay"
        subtitle="Connecting to the relay installed on this Start9 server…"
      >
        {status ? <DetectedRelayNotice status={status} /> : null}
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Set your Nostr relay"
      subtitle="Enter a wss:// relay URL for syncing your encrypted UTXO data."
    >
      <form className="space-y-4" onSubmit={onSubmit}>
        {status && autoRelay ? <DetectedRelayNotice status={status} /> : null}
        {!autoRelay ? (
          <div>
            <label className="label" htmlFor="relay">
              Relay URL
            </label>
            <input
              id="relay"
              className="input"
              type="url"
              autoComplete="off"
              placeholder="wss://relay.example.com"
              value={relayUrl}
              onChange={(e) => setRelayUrl(e.target.value.trim())}
            />
            <p className="text-xs text-onSurfaceVariant mt-1">{RELAY_URL_POLICY}</p>
          </div>
        ) : null}
        {error ? (
          <p className="text-sm text-error" role="alert">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          className="btn-primary w-full"
          disabled={submitting}
        >
          {submitting ? "Saving…" : autoRelay ? "Use detected relay" : "Save relay"}
        </button>
      </form>
    </AuthCard>
  );
}

import { useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { AuthCard } from "../components/AuthCard";
import { DetectedRelayNotice, hasDetectedRelay } from "../components/DetectedRelayNotice";
import { NewIdentityReview } from "../components/NewIdentityReview";
import { SecretInput } from "../components/SecretInput";
import { ApiError, api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { generateIdentity } from "../lib/generateIdentity";
import { isAllowedRelayUrl, RELAY_URL_POLICY } from "../lib/relayUrl";

type SetupStep = "enter" | "generated" | "finish";

// First-run setup: paste or generate an nsec, set a passphrase, and pick a wss:// relay.
// Backend stores nsec encrypted at rest with the passphrase-derived key and
// opens an unlocked session in the same call. After this we land on /app.
export function SetupRoute() {
  const { status, loading, refresh } = useAuth();
  const navigate = useNavigate();
  const autoRelay = hasDetectedRelay(status);

  const [step, setStep] = useState<SetupStep>("enter");
  const [nsec, setNsec] = useState("");
  const [npub, setNpub] = useState("");
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [relayUrl, setRelayUrl] = useState("wss://");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setError(null);
  }, [nsec, passphrase, confirm, relayUrl, step, savedConfirmed]);

  if (loading) return null;
  if (status?.has_state) {
    return <Navigate to={status.unlocked ? "/app/home" : "/unlock"} replace />;
  }

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!nsec.startsWith("nsec1")) {
      setError("Secret key must be an nsec1… string.");
      return;
    }
    if (passphrase.length < 8) {
      setError("Passphrase must be at least 8 characters.");
      return;
    }
    if (passphrase !== confirm) {
      setError("Passphrases do not match.");
      return;
    }
    if (!autoRelay && !isAllowedRelayUrl(relayUrl)) {
      setError(RELAY_URL_POLICY);
      return;
    }

    setSubmitting(true);
    try {
      await api.authSetup({
        nsec,
        passphrase,
        ...(autoRelay ? {} : { relay_url: relayUrl }),
      });
      await refresh();
      navigate("/app/home", { replace: true });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Setup failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const onCreateIdentity = () => {
    setError(null);
    try {
      const identity = generateIdentity();
      setNsec(identity.nsec);
      setNpub(identity.npub);
      setSavedConfirmed(false);
      setStep("generated");
    } catch {
      setError("Could not generate key.");
    }
  };

  if (step === "generated") {
    return (
      <AuthCard
        title="Your new identity"
        subtitle="Save your secret key before continuing setup."
      >
        <NewIdentityReview
          npub={npub}
          nsec={nsec}
          savedConfirmed={savedConfirmed}
          onSavedConfirmedChange={setSavedConfirmed}
          onBack={() => {
            setStep("enter");
            setNsec("");
            setNpub("");
            setSavedConfirmed(false);
          }}
          onContinue={() => setStep("finish")}
          continueLabel="Continue setup"
        />
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Set up NoMoXcel"
      subtitle={
        step === "finish" && npub
          ? "Choose a passphrase to encrypt your nsec on this server."
          : "Your nsec is encrypted on this server with a passphrase only you know."
      }
    >
      <form className="space-y-4" onSubmit={onSubmit}>
        {status && autoRelay ? <DetectedRelayNotice status={status} /> : null}
        {step === "finish" && npub ? (
          <div className="card-quiet p-3 space-y-1">
            <p className="text-xs text-onSurfaceVariant">Using generated identity</p>
            <p className="text-xs font-mono text-onSurface break-all">{npub}</p>
          </div>
        ) : (
          <div>
            <label className="label" htmlFor="nsec">
              Nostr secret key (nsec)
            </label>
            <SecretInput
              id="nsec"
              autoComplete="off"
              placeholder="nsec1…"
              value={nsec}
              onChange={(e) => setNsec(e.target.value.trim())}
            />
          </div>
        )}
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
            <p className="text-xs text-onSurfaceVariant mt-1">
              {RELAY_URL_POLICY}
            </p>
          </div>
        ) : null}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="pass">
              Passphrase
            </label>
            <SecretInput
              id="pass"
              autoComplete="new-password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="confirm">
              Confirm passphrase
            </label>
            <SecretInput
              id="confirm"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
        </div>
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
          {submitting ? "Saving…" : "Save and unlock"}
        </button>
        {step === "enter" ? (
          <>
            <div className="relative py-2">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-outline" />
              </div>
            </div>
            <p className="text-xs text-onSurfaceVariant text-center">
              Don&apos;t have a Nostr key? Create a private identity used only for NoMoXcel.
            </p>
            <button
              type="button"
              className="btn-ghost w-full"
              onClick={onCreateIdentity}
            >
              Create new identity
            </button>
          </>
        ) : null}
      </form>
    </AuthCard>
  );
}

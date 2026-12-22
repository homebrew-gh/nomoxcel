import { CopyableText } from "./CopyableText";

export function NewIdentityReview({
  npub,
  nsec,
  savedConfirmed,
  onSavedConfirmedChange,
  onBack,
  onContinue,
  continueLabel = "Continue",
}: {
  npub: string;
  nsec: string;
  savedConfirmed: boolean;
  onSavedConfirmedChange: (checked: boolean) => void;
  onBack: () => void;
  onContinue: () => void;
  continueLabel?: string;
}) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-warnDot">
        Save your secret key now. If you lose it, your encrypted data cannot be recovered.
      </p>
      <p className="text-xs text-onSurfaceVariant">
        This key is generated in your browser and never sent anywhere until you complete setup.
      </p>
      <div>
        <span className="label">Public key (npub)</span>
        <CopyableText
          value={npub}
          className="block w-full font-mono text-xs break-all"
        />
      </div>
      <div>
        <span className="label">Secret key (nsec)</span>
        <CopyableText
          value={nsec}
          className="block w-full font-mono text-xs break-all"
        />
      </div>
      <label className="flex items-start gap-2 text-sm text-onSurface cursor-pointer">
        <input
          type="checkbox"
          className="mt-1"
          checked={savedConfirmed}
          onChange={(e) => onSavedConfirmedChange(e.target.checked)}
        />
        <span>I have saved my secret key in a secure place</span>
      </label>
      <div className="flex flex-col sm:flex-row gap-2">
        <button type="button" className="btn-ghost flex-1" onClick={onBack}>
          Back
        </button>
        <button
          type="button"
          className="btn-primary flex-1"
          disabled={!savedConfirmed}
          onClick={onContinue}
        >
          {continueLabel}
        </button>
      </div>
    </div>
  );
}

import type { ReactNode } from "react";
import { Logo } from "./Logo";

// Shared shell for the Setup, Unlock, and Relay-setup screens. Keeps the
// branding and centered card layout consistent across the pre-app flows.
export function AuthCard({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-h-full w-full flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="flex items-center justify-center mb-6">
          <Logo className="text-2xl" />
        </div>
        <div className="card p-6">
          <h1 className="text-onSurface text-xl font-semibold">{title}</h1>
          {subtitle ? (
            <p className="text-onSurfaceVariant text-sm mt-1">{subtitle}</p>
          ) : null}
          <div className="mt-5">{children}</div>
        </div>
        <p className="text-onSurfaceVariant text-xs text-center mt-6">
          Self-custodial UTXO &amp; cost-basis tracker over your own Nostr relay.
        </p>
      </div>
    </div>
  );
}

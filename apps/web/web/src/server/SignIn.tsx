import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { AuthCard } from "../components/AuthCard";
import { SecretInput } from "../components/SecretInput";
import * as session from "../lib/server/session";
import { MIN_PASSWORD } from "../lib/server/session";
import { extension, withBunker, type Signer } from "../lib/server/signers";
import { ActionForm, Field } from "./forms";
import { useSession } from "./SessionContext";

export function SignIn() {
  const { refresh } = useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [link, setLink] = useState("");
  const [approve, setApprove] = useState<string | null>(null);
  const [ticket, setTicket] = useState<string | null>(null);

  if (ticket) return <Join ticket={ticket} />;

  const nostr = async (signer: Signer) => {
    const answer = await session.signInWithNostr(signer);
    if (answer.ticket) setTicket(answer.ticket);
    else await refresh();
  };

  return (
    <AuthCard title="Sign in" subtitle="With the username and password you saved.">
      <div className="space-y-6">
        <ActionForm
          label="Sign in"
          busyLabel="Signing in…"
          disabled={!username.trim() || !password}
          run={async () => {
            await session.signInWithPassword(username, password);
            await refresh();
          }}
        >
          <Field id="username" label="Username">
            <input
              id="username"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoCapitalize="none"
            />
          </Field>
          <Field id="password" label="Password">
            <SecretInput id="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </Field>
        </ActionForm>

        <div className="divide-y divide-outline border-y border-outline">
          <Closed title="Use a Nostr key instead">
            <ActionForm
              label="Sign in with browser extension"
              busyLabel="Waiting for the extension…"
              run={async () => {
                const signer = extension();
                if (!signer) throw new Error("This browser has no Nostr extension. Use a signer link or a password.");
                await nostr(signer);
              }}
            />
            <ActionForm
              label="Sign in with signer app"
              busyLabel="Waiting for the signer…"
              disabled={!link.trim()}
              run={() => withBunker(link, setApprove, nostr).finally(() => setApprove(null))}
            >
              <Field id="signer-link" label="Signer link" hint="From Amber or another remote signer. It starts with bunker://">
                <input
                  id="signer-link"
                  className="input font-mono text-sm"
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  placeholder="bunker://"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              {approve && /^https:/.test(approve) ? (
                <p className="card-quiet p-3 text-sm">
                  The signer wants you to approve this first:{" "}
                  <a href={approve} target="_blank" rel="noreferrer" className="text-primary underline">
                    open its page
                  </a>
                  .
                </p>
              ) : null}
            </ActionForm>
          </Closed>
          <Closed title="Can't sign in?">
            <p className="text-sm text-onSurface">On your server, stop NoMoXcel, run Reset an Account, start it again and open the link it gives you.</p>
          </Closed>
        </div>
      </div>
    </AuthCard>
  );
}

/** Something few people need, behind its title until it is opened. */
function Closed({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center justify-between py-3 text-sm text-onSurfaceVariant hover:text-onSurface [&::-webkit-details-marker]:hidden">
        {title}
        <span aria-hidden className="transition-transform group-open:rotate-90">
          ›
        </span>
      </summary>
      <div className="space-y-5 pb-4 pt-1">{children}</div>
    </details>
  );
}

const linkToken = () => new URLSearchParams(location.hash.slice(1)).get("token") ?? "";

/** What the server says of a used, old or taken-back link, in words. */
const spent = (e: unknown) => {
  if (e instanceof Error && e.message === "invalid token") throw new Error("This link has already been used or has expired. Ask for a new one.");
  throw e;
};

/** An invitation's last step: `/invite#token=…`, or an invited Nostr key's first sign-in. */
export function Join({ ticket }: { ticket?: string }) {
  const { refresh } = useSession();
  const navigate = useNavigate();
  const [token] = useState(linkToken);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");

  if (!ticket && !token) {
    return (
      <AuthCard title="Invitation" subtitle="This link is incomplete. Open the whole link you were sent.">
        {null}
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Join the household" subtitle="Choose how you'll sign in and appear.">
      <ActionForm
        label="Join"
        busyLabel="Joining…"
        disabled={!username.trim() || (!ticket && password.length < MIN_PASSWORD)}
        run={async () => {
          await session.acceptInvitation({ ticket, token, username, displayName, password: ticket ? undefined : password }).catch(spent);
          navigate("/", { replace: true });
          await refresh();
        }}
      >
        <Field id="join-username" label="Username" hint="Lower-case letters, numbers, dots, - and _">
          <input id="join-username" className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" />
        </Field>
        <Field id="join-name" label="Name">
          <input id="join-name" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoComplete="name" />
        </Field>
        {ticket ? null : (
          <Field id="join-password" label="Password" hint={`At least ${MIN_PASSWORD} characters`}>
            <SecretInput id="join-password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </Field>
        )}
      </ActionForm>
    </AuthCard>
  );
}

/** `/reset-password#token=…`, the one-time link the server's `reclaim` command prints. */
export function ResetPassword() {
  const { refresh } = useSession();
  const navigate = useNavigate();
  const [token] = useState(linkToken);
  const [password, setPassword] = useState("");
  return (
    <AuthCard title="Set a new password" subtitle={token ? undefined : "This link is incomplete. Open the whole link you were given."}>
      <ActionForm
        label="Save password"
        busyLabel="Saving…"
        disabled={!token || password.length < MIN_PASSWORD}
        run={async () => {
          await session.resetPassword(token, password).catch(spent);
          navigate("/", { replace: true });
          await refresh();
        }}
      >
        <Field id="new-password" label="New password" hint={`At least ${MIN_PASSWORD} characters`}>
          <SecretInput id="new-password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </Field>
      </ActionForm>
    </AuthCard>
  );
}

export function FirstHousehold() {
  const { refresh } = useSession();
  const [title, setTitle] = useState("");
  return (
    <AuthCard title="Start a household" subtitle="You aren't in one yet. Name it, or ask someone to invite you to theirs.">
      <ActionForm
        label="Create household"
        busyLabel="Creating…"
        disabled={!title.trim()}
        run={async () => {
          const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "home";
          await session.createHousehold(slug, title.trim());
          await refresh();
        }}
      >
        <Field id="household-title" label="Household name">
          <input id="household-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
      </ActionForm>
    </AuthCard>
  );
}

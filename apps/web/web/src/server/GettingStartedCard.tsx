/** What to do next on a new server. It goes away when everything is ticked, or when the person closes it. */
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AddFirstPurchase } from "../components/AddFirstPurchase";
import type { GettingStarted } from "../lib/gettingStarted";
import { useHousehold } from "./SessionContext";

const GUIDE = "https://scrappletown.com/start9/";

export function GettingStartedCard({ state, purchased, save, error }: { state: GettingStarted; purchased: boolean; save: (s: GettingStarted) => Promise<void>; error: string | null }) {
  const { household } = useHousehold();
  return (
    <section className="card space-y-4 p-5 sm:p-6" aria-labelledby="getting-started">
      <div className="flex items-start justify-between gap-3">
        <h2 id="getting-started" className="text-lg font-semibold text-onSurface">
          Getting started
        </h2>
        <button type="button" className="btn-ghost shrink-0 px-3 py-1 text-xs" onClick={() => void save({ ...state, closed: true })}>
          Close
        </button>
      </div>
      <ul className="divide-y divide-outline rounded-card border border-outline text-sm text-onSurface">
        <Item title="Add your first purchase" done={purchased} action={<AddFirstPurchase />}>
          {purchased ? null : (
            <p className="mt-1 text-onSurfaceVariant">
              Have a file from an exchange?{" "}
              <Link className="text-primary underline" to="/app/buy-sell">
                Import it under Buy/Spend
              </Link>
              .
            </p>
          )}
        </Item>
        <Item title="Connect your phone" done={state.phone} onDone={(phone) => void save({ ...state, phone })} steps={<PhoneSteps />} />
        <Item
          title="Make a backup"
          done={state.backup}
          onDone={(backup) => void save({ ...state, backup })}
          steps={<p>In StartOS, open System, then Backups, and choose Create.</p>}
        />
      </ul>
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
      {household.role === "owner" ? <p className="text-sm text-onSurfaceVariant">You can also invite someone in Settings.</p> : null}
    </section>
  );
}

function PhoneSteps() {
  return (
    <div className="space-y-2">
      <ol className="list-decimal space-y-1 pl-5">
        <li>Install the NoMoXcel app.</li>
        <li>In StartOS, open NoMoXcel and choose Interfaces.</li>
        <li>Find the https:// address marked Private under your StartTunnel gateway. If you don&apos;t use StartTunnel, find the .local one.</li>
        <li>Click QR next to it and scan the code in the app.</li>
      </ol>
      <p>
        New to this?{" "}
        <a className="text-primary underline" href={GUIDE} target="_blank" rel="noreferrer">
          Get your phone ready first
        </a>
        .
      </p>
    </div>
  );
}

/** One line of the list. `onDone` makes it one that the person ticks. */
function Item({ title, done, onDone, action, steps, children }: { title: string; done: boolean; onDone?: (done: boolean) => void; action?: ReactNode; steps?: ReactNode; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex min-w-0 items-center gap-3">
          <input type="checkbox" className="h-4 w-4 accent-primary" checked={done} disabled={!onDone} onChange={(e) => onDone?.(e.target.checked)} />
          <span className={done ? "text-onSurfaceVariant line-through" : "font-medium"}>{title}</span>
        </label>
        {done ? null : (action ?? (
          <button type="button" className="btn-ghost shrink-0 text-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Show me how"}
          </button>
        ))}
      </div>
      {open && !done ? <div className="mt-3 text-onSurfaceVariant">{steps}</div> : null}
      {children}
    </li>
  );
}

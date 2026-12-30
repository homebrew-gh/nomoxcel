import { useState } from "react";
import { useHouseholdData } from "../lib/householdData";
import { AddPurchasePanel } from "./AddPurchasePanel";
import { OverlayPanel } from "./OverlayPanel";

/** The button on screens that have nothing to show before there is a purchase. */
export function AddFirstPurchase() {
  const { addPurchase, syncing } = useHouseholdData();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn-primary text-sm" onClick={() => setOpen(true)} disabled={syncing}>
        Add a purchase
      </button>
      {open ? (
        <OverlayPanel title="Add purchase" onClose={() => setOpen(false)}>
          <div className="text-left">
            <AddPurchasePanel busy={syncing} onClose={() => setOpen(false)} onSubmit={addPurchase} />
          </div>
        </OverlayPanel>
      ) : null}
    </>
  );
}

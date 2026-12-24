import { DataPage } from "../../components/DataPage";
import { CatchUp } from "../../server/CatchUp";
import { TransactionIds } from "../../server/TransactionIds";

/** For putting older records right; not needed from day to day. */
export function CoinToolsTab() {
  return (
    <DataPage eyebrow="Tools" title="Bring your records up to date" description="Record moves you made before, and find the transaction id that proves each coin.">
      <CatchUp />
      <TransactionIds />
    </DataPage>
  );
}

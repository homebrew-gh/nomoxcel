/** Bringing in the old app's "Export everything" zip: check it, read the report, then import. */
import { useState } from "react";
import type { ImportReport } from "../lib/server/session";
import { importZip } from "../lib/server/session";
import { useHouseholdData } from "../lib/householdData";
import { ActionForm, Field } from "./forms";
import { importRows, looks, missingParts, partName } from "./importReport";

export function ImportSection() {
  const { reload } = useHouseholdData();
  const [zip, setZip] = useState<File | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [without, setWithout] = useState(false);
  const missing = report ? missingParts(report) : [];
  const [accepted, setAccepted] = useState<string[]>([]);
  const ready = report?.dry_run === true && report.status === "ok";

  return (
    <section className="card space-y-3 p-6">
      <div>
        <h2 className="text-lg font-semibold text-onSurface">Import from the old app</h2>
        <p className="mt-1 text-sm text-onSurfaceVariant">
          Bring in the zip that &quot;Export everything&quot; made. Check it first: that changes nothing, and shows what would happen. Importing the same zip twice adds nothing.
        </p>
      </div>
      <Field id="import-zip" label="Export zip">
        <input
          id="import-zip"
          type="file"
          accept=".zip,application/zip"
          className="block w-full text-sm text-onSurface"
          onChange={(e) => {
            setZip(e.target.files?.[0] ?? null);
            setReport(null);
            setAccepted([]);
            setWithout(false);
          }}
        />
      </Field>
      <ActionForm
        key={ready ? "import" : "check"}
        label={ready ? "Import now" : without ? "Check again without them" : "Check the zip"}
        busyLabel={ready ? "Importing…" : "Checking…"}
        disabled={!zip}
        run={async () => {
          if (!zip) return;
          const go = without ? [...new Set([...accepted, ...missing])] : accepted;
          const next = await importZip(zip, !ready, go);
          setAccepted(go);
          setWithout(false);
          setReport(next);
          if (!next.dry_run && next.status === "ok") await reload();
        }}
      >
        {report ? <Report report={report} /> : null}
        {missing.length ? (
          <label className="flex items-start gap-2 text-sm text-onSurface">
            <input type="checkbox" className="mt-1" checked={without} onChange={(e) => setWithout(e.target.checked)} />
            <span>
              Go on without {missing.map(partName).join(", ")}. What was in {missing.length === 1 ? "it" : "them"} won&apos;t be here. A new export is the better way, if the old app can still read everything.
            </span>
          </label>
        ) : null}
      </ActionForm>
    </section>
  );
}

const show = (v: unknown, dollars: boolean) =>
  v == null ? "none" : dollars ? `$${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2 })}` : Number(v).toLocaleString("en-US");

function Report({ report }: { report: ImportReport }) {
  const failed = report.status !== "ok";
  const problems = looks(report);
  return (
    <div className="card-quiet space-y-4 p-4 text-sm text-onSurface">
      <p role="status" className={failed ? "text-error" : "font-medium"}>
        {report.status === "totals_differ"
          ? "Nothing was imported: the totals don't match. The figures that differ are marked below."
          : failed
            ? "Nothing was imported. The problems are listed below."
            : report.dry_run
              ? "This is what an import would do. Nothing has changed yet."
              : "Imported. Your records are on the other tabs now."}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead className="text-onSurfaceVariant">
            <tr>
              <th className="font-normal">Records</th>
              <th className="text-right font-normal">In the zip</th>
              <th className="text-right font-normal">{report.dry_run || failed ? "To add" : "Added"}</th>
              <th className="text-right font-normal">Already here</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(report.types).map(([type, t]) => (
              <tr key={type} className="border-t border-outline">
                <td className="py-1">{type.replace(/_/g, " ")}</td>
                <td className="py-1 text-right">{t.in_export}</td>
                <td className="py-1 text-right">{t.outcomes.written ?? 0}</td>
                <td className="py-1 text-right">{t.outcomes.already_present ?? 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {report.totals ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <caption className="pb-1 text-left text-onSurfaceVariant">
              The same totals, worked out twice: from the zip as the old app shows it, and from the records here.
            </caption>
            <thead className="text-onSurfaceVariant">
              <tr>
                <th className="font-normal">Total</th>
                <th className="text-right font-normal">Old app</th>
                <th className="text-right font-normal">Here</th>
              </tr>
            </thead>
            <tbody>
              {importRows(report.totals).map(({ key, label, heading, dollars, zip, rows, same }) =>
                heading ? (
                  <tr key={key} className="border-t border-outline">
                    <th colSpan={3} className="pt-3 font-semibold">
                      {label}
                    </th>
                  </tr>
                ) : (
                  <tr key={key} className={same ? "border-t border-outline" : "border-t border-outline text-error"}>
                    <td className="py-1 pr-2">
                      {label}
                      {same ? "" : " (differs)"}
                    </td>
                    <td className="py-1 text-right">{show(zip, dollars)}</td>
                    <td className="py-1 text-right">{show(rows, dollars)}</td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      ) : null}
      {problems.map(({ kind, title, lines, blocks }) => (
        <details key={kind} open={blocks}>
          <summary className={blocks ? "cursor-pointer font-medium text-error" : "cursor-pointer font-medium"}>
            {title} ({lines.length})
          </summary>
          <ul className="mt-1 break-words text-xs text-onSurfaceVariant">
            {lines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  );
}

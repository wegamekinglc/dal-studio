import { useEffect, useRef, useState } from "react";
import {
  api,
  type CurveLabDraft,
  type DraftChecks,
  type QuoteEdit,
  type QuotePreview,
} from "../api/client";
import { curveLabErrorMessage } from "../curves/curveLabUtils";
import { downloadBlob } from "../download";
import { css } from "../format";

interface Props {
  draft: CurveLabDraft | null;
  dirty: boolean;
  checks: DraftChecks | null;
  target: number | null;
  onReview: React.Dispatch<boolean>;
  onChoose: React.Dispatch<number | null>;
  onApply: React.Dispatch<Record<string, unknown>>;
  onReload: () => void;
  onCheck: () => void;
}

function Checks({ result }: { result: DraftChecks }) {
  return (
    <div {...css("draft-checks")}>
      <div {...css("draft-summary")}>
        <strong {...css(result.can_build ? "ok" : "warn")}>
          {result.can_build ? "Static checks passed" : "Build blocked"}
        </strong>
        <span>{result.dependencies} dependencies</span>
        <span {...css("muted")}>Calibration has not been tested by this check.</span>
      </div>
      {result.components.map((c) => (
        <div key={c.component_key} {...css("draft-summary", "mono")}>
          <span>{c.component_key}</span>
          <span>{c.included} included</span>
          <span>{c.excluded} excluded</span>
          <span>{c.distinct_maturities} maturities</span>
        </div>
      ))}
      {result.issues.map((issue) => (
        <div
          key={[issue.code, ...issue.instrument_indexes].join("/")}
          {...css(issue.severity === "ERROR" ? "error" : "warn")}
        >
          {issue.severity} · {issue.field} · {issue.message}{" "}
          {issue.instrument_indexes.map((i) => (
            <button
              type="button"
              key={i}
              {...css("ghost")}
              onClick={() => document.getElementById(`curve-maturity-${i}`)?.focus()}
            >
              Row {i + 1}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function inclusionLabel(value?: boolean) {
  return value === undefined ? "—" : value ? "Yes" : "No";
}

function PreviewTable({
  preview,
  onCancel,
  onApply,
}: {
  preview: QuotePreview;
  onCancel: () => void;
  onApply: Props["onApply"];
}) {
  const candidate = preview.document;
  const allowed = Boolean(
    candidate && preview.checks?.can_build && !preview.error_count && preview.changed_count,
  );
  return (
    <div {...css("quote-preview")}>
      <div {...css("draft-summary")} role="status">
        <strong>Preview · r{preview.revision}</strong>
        <span>{preview.changed_count} changed</span>
        <span>{preview.unchanged_count} unchanged</span>
        <span {...css(preview.error_count > 0 && "warn")}>{preview.error_count} invalid</span>
      </div>
      <div {...css("table-container")}>
        <table aria-label="Quote changes">
          <thead>
            <tr>
              <th>Line</th>
              <th>Instrument</th>
              <th>Maturity</th>
              <th>Input</th>
              <th>Unit</th>
              <th {...css("num")}>Old raw</th>
              <th {...css("num")}>New raw</th>
              <th>Raw unit</th>
              <th>Included</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row) => (
              <tr key={row.line} {...css(row.status === "CHANGED" && "changed")}>
                <td {...css("mono")}>{row.line}</td>
                <td>
                  {row.instrument_type}
                  <br />
                  <small title={row.instrument_id} {...css("mono", "muted")}>
                    {row.instrument_id.slice(0, 10)}
                  </small>
                </td>
                <td {...css("mono")}>{row.maturity_date}</td>
                <td {...css("num")}>{row.input_lexeme}</td>
                <td>{row.input_convention}</td>
                <td {...css("num")}>{row.old_quote ?? "—"}</td>
                <td {...css("num")}>{row.raw_quote ?? "—"}</td>
                <td>{row.canonical_raw_unit ?? "—"}</td>
                <td>
                  {inclusionLabel(row.old_included)} → {inclusionLabel(row.included)}
                </td>
                <td {...css(row.status === "ERROR" && "warn")} title={row.error}>
                  {row.message ?? row.status}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {preview.checks && <Checks result={preview.checks} />}
      <div {...css("draft-summary")}>
        <button
          type="button"
          disabled={!allowed}
          onClick={() => {
            if (candidate && allowed) onApply(candidate);
          }}
        >
          Apply to editor
        </button>
        <button type="button" {...css("ghost")} onClick={onCancel}>
          Cancel preview
        </button>
        <span {...css("muted")}>
          {preview.error_count || preview.checks?.can_build === false
            ? "Correct all issues before applying this batch."
            : "Save or build to persist edits. Omitted rows stay unchanged."}
        </span>
      </div>
    </div>
  );
}

async function csvEdit(file: File): Promise<QuoteEdit> {
  if (file.size > 2 * 1024 * 1024) throw new Error("CSV exceeds 2 MiB.");
  return decodeCSV(await file.arrayBuffer());
}

function decodeCSV(bytes: ArrayBuffer): QuoteEdit {
  try {
    return { operation: "CSV", csv_text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    throw new Error("Save the file as UTF-8 CSV.");
  }
}

async function quotePreview(snapshot: CurveLabDraft, edit: QuoteEdit | File) {
  const next = await api.previewCurveLabQuotes(
    snapshot,
    edit instanceof File ? await csvEdit(edit) : edit,
  );
  if (
    next.draft_id !== snapshot.id ||
    next.revision !== snapshot.revision ||
    next.fingerprint !== snapshot.fingerprint
  ) {
    throw new Error("Preview does not match this draft revision.");
  }
  return next;
}

function useQuotePreview({ draft, dirty, onReview }: Pick<Props, "draft" | "dirty" | "onReview">) {
  const [preview, setPreview] = useState<QuotePreview | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    onReview(pending || preview !== null);
    return () => {
      onReview(false);
    };
  }, [onReview, pending, preview]);
  const ready = dirty ? null : draft;
  async function run(action: "download" | QuoteEdit | File) {
    if (!ready || pending) return;
    setPending(true);
    setError(null);
    try {
      if (action === "download") {
        downloadBlob(
          await api.downloadCurveLabQuotes(ready),
          `quotes-${ready.id}-r${ready.revision}.csv`,
        );
      } else {
        setPreview(null);
        setPreview(await quotePreview(ready, action));
      }
    } catch (reason) {
      setError(curveLabErrorMessage(reason));
    } finally {
      setPending(false);
    }
  }
  function show(edit: QuoteEdit | File) {
    void run(edit);
  }
  const reviewing = pending || preview !== null;
  const disabled = !ready || pending;
  return { preview, setPreview, ready, pending, error, run, show, reviewing, disabled };
}

export default function CurveDraftTools({
  draft,
  dirty,
  checks,
  target,
  onReview,
  onChoose,
  onApply,
  onCheck,
  onReload,
}: Props) {
  const file = useRef<HTMLInputElement>(null);
  const { preview, setPreview, ready, pending, error, run, show, reviewing, disabled } =
    useQuotePreview({
      draft,
      dirty,
      onReview,
    });
  return (
    <section aria-label="Draft tools" {...css("draft-tools")}>
      <div {...css("draft-summary")}>
        <button type="button" {...css("ghost")} onClick={onCheck} disabled={reviewing}>
          Check inputs
        </button>
        {draft && (
          <button type="button" {...css("ghost")} onClick={onReload} disabled={reviewing}>
            Reload saved
          </button>
        )}
        <button
          type="button"
          {...css("ghost")}
          disabled={disabled}
          onClick={() => void run("download")}
        >
          Download CSV
        </button>
        <input
          type="file"
          ref={file}
          hidden
          aria-label="Quote CSV"
          accept=".csv,text/csv"
          onChange={(e) => {
            const selected = e.target.files?.[0];
            e.target.value = "";
            if (selected) show(selected);
          }}
        />
        <button
          type="button"
          {...css("ghost")}
          onClick={() => file.current?.click()}
          disabled={disabled}
        >
          Preview CSV
        </button>
        {ready ? (
          <>
            <BumpTools draft={ready} {...{ target, onChoose, pending, show }} />
            <span {...css("muted")}>r{ready.revision} · UTF-8 · 500 rows · 2 MiB</span>
          </>
        ) : (
          <span {...css("muted")}>Save the draft to preview CSV or ±1 bp edits.</span>
        )}
      </div>
      {pending && <p role="status">Reading saved quotes…</p>}
      {error && <div {...css("error")}>{error}</div>}
      {preview ? (
        <PreviewTable
          preview={preview}
          onCancel={() => {
            setPreview(null);
          }}
          onApply={onApply}
        />
      ) : (
        checks && <Checks result={checks} />
      )}
    </section>
  );
}

function BumpTools({
  draft,
  target,
  onChoose,
  pending,
  show,
}: Pick<Props, "target" | "onChoose"> & {
  draft: CurveLabDraft;
  pending: boolean;
  show: React.Dispatch<QuoteEdit>;
}) {
  const items: Record<string, unknown>[] = Array.isArray(draft.document.instruments)
    ? draft.document.instruments
    : [];
  const targetId = items.find((_, i) => i === target)?.instrument_id;

  return (
    <>
      <select
        aria-label="Bump target"
        disabled={pending}
        value={target ?? ""}
        onChange={(e) => {
          onChoose(e.target.value === "" ? null : Number(e.target.value));
        }}
      >
        <option value="">Choose a quote</option>
        {items.map((item, i) => (
          <option key={String(item.instrument_id)} value={i}>
            #{i + 1} · {String(item.instrument_type)} · {String(item.maturity_date)}
            {item.included === false ? " · excluded" : ""}
          </option>
        ))}
      </select>
      {(["DOWN", "UP"] as const).map((direction) => (
        <button
          type="button"
          key={direction}
          {...css("ghost")}
          disabled={pending || typeof targetId !== "string"}
          onClick={() => {
            if (typeof targetId === "string")
              show({ operation: "BUMP", direction, instrument_id: targetId });
          }}
        >
          {direction === "UP" ? "+1 bp" : "−1 bp"}
        </button>
      ))}
    </>
  );
}

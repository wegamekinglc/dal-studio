import { useEffect, useState } from "react";
import { api, type CurveFitResponse, type CurveLabBuildRun } from "../api/client";
import { curveLabErrorMessage } from "../curves/curveLabUtils";
import { css } from "../format";
import BuildDownload from "./BuildDownload";

const reasons: Record<string, string> = {
  NOT_RECORDED: "This run predates saved repricing. Its original archive is unchanged.",
  UNSUPPORTED_TOPOLOGY: "This run has no saved component diagnostics.",
  UNSUPPORTED_INSTRUMENTS: "No verified repricing for this instrument set.",
  NO_NATIVE_DIAGNOSTICS: "The solver returned no instrument diagnostics.",
  INVALID_NATIVE_DIAGNOSTICS: "Incomplete or invalid solver diagnostics.",
  NATIVE_MAPPING_MISMATCH: "Solver rows could not be matched reliably to the input.",
  AMBIGUOUS_MATURITY: "Multiple instruments share a maturity. No assignment was inferred.",
};

interface Props {
  build: CurveLabBuildRun;
  baseline?: CurveLabBuildRun | null;
  component?: string;
  quoteId?: string;
}

function quoteChange(rate: string, previous?: string) {
  if (previous === undefined) return "—";
  const delta = (Number(rate) - Number(previous)) * 10_000;
  if (delta === 0) return "0";
  return (delta > 0 ? "+" : "") + delta.toFixed(6);
}

export function CurveRepricing(props: Props) {
  const [retry, setRetry] = useState(0);
  return <FitPanel key={retry} {...props} onRetry={() => setRetry((n) => n + 1)} />;
}

function FitPanel({
  build,
  baseline,
  component,
  quoteId,
  onRetry,
}: Props & { onRetry: () => void }) {
  const [result, setResult] = useState<CurveFitResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exceptions, setExceptions] = useState(false);
  const { id, draft_fingerprint, quote_axis } = build;
  useEffect(() => {
    let active = true;
    setError(null);
    setResult(null);
    void api
      .getCurveLabFit(id)
      .then((data) => {
        if (!active) return;
        const rows = data.fit.rows;
        if (
          data.schema_version !== 1 ||
          data.run_id !== id ||
          data.draft_fingerprint !== draft_fingerprint ||
          data.quote_count !== quote_axis.length ||
          (data.fit.status !== "UNAVAILABLE" &&
            (rows.length !== quote_axis.length ||
              rows.some(
                (row, i) =>
                  row.instrument_id !== quote_axis[i].instrument_id ||
                  row.component_key !== quote_axis[i].component_key ||
                  row.market_rate !== quote_axis[i].normalized_quote,
              )))
        ) {
          throw new Error("The response does not match this build's quote axis.");
        }
        setResult(data);
      })
      .catch((reason: unknown) => {
        if (active) setError(curveLabErrorMessage(reason));
      });
    return () => {
      active = false;
    };
  }, [id, draft_fingerprint, quote_axis]);

  const fit = result?.run_id === id ? result.fit : null;
  const previousQuotes =
    baseline && new Map(baseline.quote_axis.map((q) => [q.instrument_id, q.normalized_quote]));
  const available = fit && fit.status !== "UNAVAILABLE";
  const multiple = new Set(quote_axis.map((q) => q.component_key)).size > 1;
  const rows =
    fit?.rows.filter(
      (row) => (!component || component === row.component_key) && (!exceptions || !row.passed),
    ) ?? [];
  return (
    <section {...css("panel", "curve-fit")} aria-label="Instrument repricing">
      <div {...css("curve-lab-section-heading")}>
        <h3>Instrument repricing</h3>
        {available && result && (
          <div {...css("curve-lab-row-actions")}>
            <button
              type="button"
              {...css(exceptions ? "active" : "ghost")}
              aria-pressed={exceptions}
              onClick={() => setExceptions(!exceptions)}
            >
              Exceptions only
            </button>
            <BuildDownload runId={result.run_id} kind="fit" />
          </div>
        )}
      </div>
      {error ? (
        <div {...css("error")}>
          {error}{" "}
          <button type="button" onClick={onRetry}>
            Retry repricing
          </button>
        </div>
      ) : !fit ? (
        <p role="status">Loading saved diagnostics…</p>
      ) : !available ? (
        <p {...css("muted")}>
          Unavailable · {reasons[fit.reason ?? ""] ?? "No verified mapping was recorded."}
        </p>
      ) : (
        <>
          <div {...css("fit-summary", "mono")}>
            <strong {...css(fit.status === "PASS" ? "pos" : "warn")}>
              {fit.passed_count} / {quote_axis.length} within tolerance
            </strong>
            {multiple && (
              <span>Whole run · showing {rows.length} rows · export includes all components</span>
            )}
            <span>Max |error| {fit.max_abs_error_bp?.toPrecision(5)} bp</span>
            <span>Limit ±{fit.tolerance_bp} bp</span>
            <span>{fit.used_approximate_fit ? "Approximate" : "Exact"} fit</span>
          </div>
          <div {...css("table-container")}>
            <table aria-label="Repricing by instrument">
              <thead>
                <tr>
                  <th>Instrument</th>
                  {multiple && <th>Component</th>}
                  <th>Maturity</th>
                  <th>Input ID</th>
                  <th {...css("num")}>Market %</th>
                  {previousQuotes && <th {...css("num")}>Market change (bp)</th>}
                  <th {...css("num")}>Model %</th>
                  <th {...css("num")}>Model − market (bp)</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.instrument_id}
                    {...css(quoteId === row.instrument_id && "risk-quote")}
                    aria-current={quoteId === row.instrument_id ? "true" : undefined}
                  >
                    <td>
                      {row.instrument_type}
                      {quoteId === row.instrument_id && <strong> · Selected</strong>}
                    </td>
                    {multiple && <td {...css("mono")}>{row.component_key}</td>}
                    <td {...css("mono")}>{row.maturity_date}</td>
                    <td {...css("mono")} title={row.instrument_id}>
                      {row.instrument_id.slice(0, 10)}
                    </td>
                    <td {...css("num")} title={row.market_rate}>
                      {(Number(row.market_rate) * 100).toFixed(8)}
                    </td>
                    {previousQuotes && (
                      <td {...css("num")}>
                        {quoteChange(row.market_rate, previousQuotes.get(row.instrument_id))}
                      </td>
                    )}
                    <td {...css("num")}>{(row.model_rate * 100).toFixed(8)}</td>
                    <td {...css("num")} title={String(row.error_bp)}>
                      {row.error_bp > 0 ? "+" : ""}
                      {row.error_bp.toFixed(8)}
                    </td>
                    <td {...css(row.passed ? "pos" : "warn")}>
                      {row.passed ? "Pass" : "Outside limit"}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={7 + Number(Boolean(previousQuotes)) + Number(multiple)}>
                      No exceptions.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

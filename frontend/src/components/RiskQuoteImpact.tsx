import { useState } from "react";
import type { CurveLabMatrix, CurveLabRiskRun } from "../api/client";
import { css } from "../format";

export function riskValue(values: Record<string, unknown>[] | null | undefined, tradeId: unknown) {
  return String(values?.find((row) => row.trade_id === tradeId)?.value ?? "—");
}

interface Props {
  run: CurveLabRiskRun;
  matrix?: CurveLabMatrix;
}

type QuoteAxis = NonNullable<CurveLabRiskRun["quote_axis"]>;

function matchesRun(run: CurveLabRiskRun, matrix: CurveLabMatrix) {
  return (
    matrix.matrix_id === "key-rate-dv01" &&
    matrix.orientation === "TRADE_X_QUOTE" &&
    matrix.row_axis_ref === "request.target.trades" &&
    matrix.column_axis_ref === "quote_axis" &&
    matrix.curve_version_id === run.curve_version_id &&
    matrix.fixing_snapshot_hash === run.fixing_snapshot_hash
  );
}

function validAxis(axis: QuoteAxis) {
  return (
    new Set(axis.map((q) => q.quote_id)).size === axis.length &&
    axis.every(
      (q, i) =>
        Boolean(q.quote_id) &&
        q.global_quote_index === i &&
        (q.instrument_id === undefined || q.instrument_id === q.quote_id),
    )
  );
}

function alignedValues(
  run: CurveLabRiskRun,
  matrix: CurveLabMatrix,
  tradeCount: number,
  axis: QuoteAxis,
) {
  if (!matchesRun(run, matrix) || !validAxis(axis)) return null;
  const { values, rows, columns } = matrix;
  if (
    rows !== tradeCount ||
    columns !== axis.length ||
    !values ||
    values.length !== rows ||
    values.some((row) => row.length !== columns)
  )
    return null;
  return values;
}

export default function RiskQuoteImpact({ run, matrix }: Props) {
  const [index, setIndex] = useState(0);
  const trades = run.request?.target.trades;
  const axis = run.quote_axis;
  if (matrix?.availability !== "AVAILABLE" || !trades?.length || !axis?.length) return null;
  const values = alignedValues(run, matrix, trades.length, axis);
  if (!values) {
    return <p {...css("error")}>Cannot link this matrix to the saved trade and quote axes.</p>;
  }
  const selected = index >= 0 && index < trades.length ? index : 0;
  const [trade] = trades.slice(selected, selected + 1);
  const [contributions] = values.slice(selected, selected + 1);
  const byColumn = new Map(contributions.entries());
  const bumps = new Map(
    run.result?.quote_bumps?.filter((b) => b.kind === "KEY_RATE").map((b) => [b.quote_id, b]),
  );
  return (
    <section {...css("panel", "curve-lab-risk-results")} aria-label="Quote risk breakdown">
      <div {...css("curve-lab-section-heading")}>
        <h3>Key-rate DV01 by quote</h3>
        <select
          aria-label="Risk trade"
          value={selected}
          onChange={(event) => {
            setIndex(Number(event.target.value));
          }}
        >
          {trades.map((t, i) => (
            <option key={t.trade_id} value={i}>
              #{i + 1} · {t.instrument_type} · {t.trade_id}
            </option>
          ))}
        </select>
      </div>
      <div {...css("evidence-actions", "mono")}>
        <span>
          {matrix.method} · {matrix.output_unit} · normalized +1 bp
        </span>
        <span>Parallel {riskValue(run.result?.dv01, trade.trade_id)}</span>
        <span>Sum {riskValue(run.result?.key_rate_sum, trade.trade_id)}</span>
        <span>
          Parallel − sum {riskValue(run.result?.nonlinear_reconciliation, trade.trade_id)}
        </span>
      </div>
      <div {...css("table-container")}>
        <table aria-label="Quote contributions">
          <thead>
            <tr>
              <th>Quote</th>
              <th>Component</th>
              <th {...css("num")}>Raw</th>
              <th {...css("num")}>Raw bump</th>
              <th>Unit</th>
              <th {...css("num")}>Δ PV ({matrix.output_unit})</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            {axis.map((q, i) => {
              const bump = q.quote_id ? bumps.get(q.quote_id) : null;
              return (
                <tr key={q.quote_id}>
                  <td>{q.display_label}</td>
                  <td {...css("mono")}>{q.component_key}</td>
                  <td {...css("num")}>{q.raw_quote ?? "—"}</td>
                  <td {...css("num")}>{bump?.raw_bump ?? "—"}</td>
                  <td>{q.canonical_raw_unit ?? "—"}</td>
                  <td {...css("num")}>{byColumn.get(i)}</td>
                  <td>
                    {run.calibration_run_id && q.quote_id ? (
                      <a
                        {...css("quote-link")}
                        href={`/curves/build-runs/${run.calibration_run_id}?quote=${q.quote_id}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        View quote ↗
                      </a>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

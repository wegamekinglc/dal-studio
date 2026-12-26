import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, type CurveLabMatrix, type CurveLabRiskRun } from "../api/client";
import { curveLabErrorMessage } from "../curves/curveLabUtils";
import { css } from "../format";
import PageHeader from "./PageHeader";
import RiskQuoteImpact, { riskValue } from "./RiskQuoteImpact";

export async function loadRiskMatrices(terminal: CurveLabRiskRun) {
  const matrixIds = [
    "trade-to-node",
    "calibration-jacobian",
    "composed-quote-diagnostic",
    "key-rate-dv01",
  ];
  const fetched = await Promise.all(
    matrixIds.map(async (matrixId) => {
      try {
        const matrix = await api.getCurveLabMatrix(terminal.id, matrixId);
        return matrix.matrix_id === matrixId ? matrix : null;
      } catch {
        return null;
      }
    }),
  );
  return fetched.filter((item): item is CurveLabMatrix => item !== null);
}

function MatrixTable({ matrix }: { matrix: CurveLabMatrix }) {
  const rows = matrix.values?.map((values, rowIndex) => ({
    id: `${matrix.matrix_id}:row:${rowIndex}`,
    cells: values.map((value, columnIndex) => ({
      id: `${matrix.matrix_id}:row:${rowIndex}:column:${columnIndex}`,
      value,
    })),
  }));
  return (
    <section {...css("panel", "curve-lab-matrix")}>
      <div {...css("curve-lab-section-heading")}>
        <div>
          <span {...css("eyebrow")}>{matrix.orientation}</span>
          <h3>{matrix.mathematical_name}</h3>
        </div>
        <span {...css("run-status", matrix.availability === "AVAILABLE" ? "completed" : "failed")}>
          {matrix.availability}
        </span>
      </div>
      <p {...css("muted", "mono")}>
        {matrix.method} · {matrix.rows} × {matrix.columns}
      </p>
      {rows && (
        <div {...css("table-container")}>
          <table>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  {row.cells.map((cell) => (
                    <td key={cell.id} {...css("mono", "num")}>
                      {cell.value}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {matrix.availability_reason && <p {...css("error")}>{matrix.availability_reason}</p>}
    </section>
  );
}

function aggregateSucceededPv(risk: CurveLabRiskRun | null): number {
  const pricing = risk?.result?.pricing;
  if (!pricing) return 0;
  return pricing.reduce((total, row) => {
    if (row.status !== "SUCCEEDED") return total;
    return total + Number(row.pv ?? 0);
  }, 0);
}

interface Props {
  risk: CurveLabRiskRun;
  matrices: CurveLabMatrix[];
  selectedVersionId?: string;
  loadingMatrices?: boolean;
}

function missingMatrices(risk: CurveLabRiskRun, matrices: CurveLabMatrix[]) {
  const expected = new Set(
    risk.result?.sensitivity_matrices
      ?.filter((m) => m.availability === "AVAILABLE")
      .map((m) => m.matrix_id),
  );
  if (risk.result?.key_rate_sum?.length) expected.add("key-rate-dv01");
  return [...expected].filter(
    (id) => !matrices.some((m) => m.matrix_id === id && m.availability === "AVAILABLE"),
  );
}

function RiskLinks({ risk, selectedVersionId }: Pick<Props, "risk" | "selectedVersionId">) {
  return (
    <div {...css("evidence-actions", "mono")}>
      <span>
        Risk {risk.id.slice(0, 10)} · Version {risk.curve_version_id.slice(0, 10)}
      </span>
      {selectedVersionId !== undefined && (
        <a
          target="_blank"
          rel="noreferrer"
          href={`/curves?tab=risk&version=${risk.curve_version_id}&riskRun=${risk.id}`}
        >
          Open saved risk ↗
        </a>
      )}
      {risk.calibration_run_id && (
        <a href={`/curves/build-runs/${risk.calibration_run_id}`} target="_blank" rel="noreferrer">
          Open source build ↗
        </a>
      )}
      {selectedVersionId !== undefined && selectedVersionId !== risk.curve_version_id && (
        <strong>Saved results belong to a different version.</strong>
      )}
    </div>
  );
}

export function RiskResults({ risk, matrices, selectedVersionId, loadingMatrices }: Props) {
  const aggregatePv = aggregateSucceededPv(risk);
  const missing = missingMatrices(risk, matrices);
  return (
    <>
      {risk.error && <p {...css("error")}>{risk.error.message}</p>}
      {risk.result?.pricing && (
        <section {...css("panel", "curve-lab-risk-results")}>
          <RiskLinks risk={risk} selectedVersionId={selectedVersionId} />
          <div {...css("curve-lab-section-heading")}>
            <h3>Trade results</h3>
            <span {...css("tag")}>Aggregate PV {aggregatePv.toLocaleString()}</span>
          </div>
          <div {...css("table-container")}>
            <table>
              <thead>
                <tr>
                  <th>Trade</th>
                  <th>Status</th>
                  <th>PV</th>
                  <th>DV01</th>
                  <th>KRD sum</th>
                  <th>Failure</th>
                </tr>
              </thead>
              <tbody>
                {risk.result.pricing.map((row) => (
                  <tr key={String(row.trade_id)}>
                    <td {...css("mono")}>{String(row.trade_id).slice(0, 8)}</td>
                    <td>{String(row.status)}</td>
                    <td {...css("mono", "num")}>{String(row.pv ?? "—")}</td>
                    <td {...css("mono", "num")}>{riskValue(risk.result?.dv01, row.trade_id)}</td>
                    <td {...css("mono", "num")}>
                      {riskValue(risk.result?.key_rate_sum, row.trade_id)}
                    </td>
                    <td {...css("error")}>
                      {String((row.error as { code?: string } | undefined)?.code ?? "—")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {!loadingMatrices && missing.length > 0 && (
        <p role="alert" {...css("error")}>
          Could not load saved matrices · {missing.join(", ")}. Reopen the saved risk run to retry.
        </p>
      )}
      {risk.state === "SUCCEEDED" && (
        <RiskQuoteImpact
          key={risk.id}
          run={risk}
          matrix={matrices.find((m) => m.matrix_id === "key-rate-dv01")}
        />
      )}
      {matrices.length > 0 && (
        <div {...css("matrix-grid", "curve-lab-matrices")}>
          {matrices.map((matrix) => (
            <MatrixTable key={matrix.matrix_id} matrix={matrix} />
          ))}
        </div>
      )}
    </>
  );
}

async function savedRisk(id: string, version: string | null) {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("Invalid risk run ID.");
  const risk = await api.getCurveLabRiskRun(id);
  if (risk.id !== id || (version !== null && risk.curve_version_id !== version))
    throw new Error("Risk run and curve version do not match.");
  return risk;
}

export function SavedRisk({ id, version }: { id: string; version: string | null }) {
  const [data, setData] = useState<Props | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setData(null);
    setError(null);
    function read() {
      void savedRisk(id, version)
        .then(async (risk) => {
          if (!active) return null;
          if (risk.state === "QUEUED" || risk.state === "RUNNING") {
            timer = setTimeout(read, 500);
            return null;
          }
          return { risk, matrices: await loadRiskMatrices(risk) };
        })
        .then((result) => {
          if (active && result) setData(result);
        })
        .catch((reason: unknown) => {
          if (active) setError(curveLabErrorMessage(reason));
        });
    }
    read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, version]);
  return (
    <>
      <Link to="/curves" {...css("back-link")}>
        ← Curve Lab
      </Link>
      <PageHeader eyebrow="Curve Lab / Saved risk" title="Pricing & Risk" subtitle={id} />
      {error ? (
        <p {...css("error")}>{error}</p>
      ) : !data ? (
        <p role="status">Loading risk run…</p>
      ) : (
        <div {...css("saved-risk")}>
          <p {...css("mono", "muted")}>
            {data.risk.state} · {data.risk.request?.evaluation_time} ·{" "}
            {data.risk.request?.base_currency} · Fixing snapshot{" "}
            {data.risk.request?.fixing_snapshot_id}
          </p>
          <RiskResults {...data} />
        </div>
      )}
    </>
  );
}

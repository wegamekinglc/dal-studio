import type { ExposurePoint, XvaRequest, XvaResult } from "../api/client";
import { downloadBlob } from "../download";
import { css } from "../format";

const measures = [
  ["cva", "CVA"],
  ["dva", "DVA"],
  ["funding_cost", "Funding cost"],
  ["total", "Net adjustment"],
] as const;
const colors = { positive: "#69c6ae", negative: "#ff8b7f", pfe95: "#edbc41" };
const money = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
function amount(value: number) {
  if (value === 0) return "0.00";
  return Math.abs(value) < 0.005 ? value.toPrecision(3) : money.format(value);
}
const axisFormat = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 2,
});

function ProfileChart({ points }: { points: ExposurePoint[] }) {
  const first = Date.parse(points[0].horizon);
  const last = Date.parse(points[points.length - 1].horizon);
  const top = Math.max(0, ...points.map((p) => p.pfe95), ...points.map((p) => p.positive));
  const bottom = Math.min(0, ...points.map((p) => p.negative));
  const high = top === bottom ? 1 : top;
  const x = (p: ExposurePoint) =>
    first === last ? 395 : 70 + (646 * (Date.parse(p.horizon) - first)) / (last - first);
  const y = (n: number) => 14 + (162 * (high - n)) / (high - bottom);
  return (
    <figure {...css("exposure-chart")}>
      <figcaption>
        <span className="exp-positive">● Positive EE</span>
        <span className="exp-negative">● Signed negative EE</span>
        <span className="exp-peak">◆ PFE 95%</span>
      </figcaption>
      <svg viewBox="0 0 764 212" role="img" aria-label="Exposure by observation date">
        <title>Equal-weight scenarios after netting and margin</title>
        {[...new Set([high, 0, bottom])].map((value) => (
          <g key={value}>
            <line
              x1={70}
              y1={y(value)}
              x2={716}
              y2={y(value)}
              stroke={value === 0 ? "var(--text-dim)" : "var(--border)"}
            />
            <text x={62} y={y(value) + 4} textAnchor="end">
              {axisFormat.format(value)}
            </text>
          </g>
        ))}
        {points
          .filter((_, i) => i === 0 || i === points.length - 1)
          .map((p) => (
            <text key={p.horizon} x={x(p)} y={200} textAnchor="middle">
              {p.horizon}
            </text>
          ))}
        {(["positive", "negative", "pfe95"] as const).map((key) => (
          <g key={key}>
            <polyline
              stroke={colors[key]}
              fill="none"
              strokeWidth={2}
              strokeDasharray={key === "pfe95" ? "5 4" : undefined}
              points={points.map((p) => [x(p), y(p[key])].join(",")).join(" ")}
            />
            {points.map((p) => (
              <circle
                key={p.horizon}
                fill={colors[key]}
                r={points.length > 70 ? 1.5 : 3.5}
                cx={x(p)}
                cy={y(p[key])}
              >
                <title>
                  {p.horizon} · {key} · {amount(p[key])}
                </title>
              </circle>
            ))}
          </g>
        ))}
      </svg>
    </figure>
  );
}

export default function ExposureProfile({
  input,
  result,
}: {
  input: XvaRequest;
  result: XvaResult;
}) {
  const { profile, totals, snapshot } = result;
  function exportPreview() {
    const blob = new Blob([JSON.stringify({ input, result }, null, 2)], {
      type: "application/json",
    });
    downloadBlob(blob, `xva-${result.request_hash.slice(0, 12)}.json`);
  }
  return (
    <section aria-label="xVA results" {...css("panel", "xva-results")}>
      <div {...css("curve-lab-section-heading")}>
        <div>
          <span {...css("eyebrow")}>
            {snapshot ? snapshot.counterparty : "Synthetic example"} · {input.currency}
          </span>
          <h3>
            {input.netting_set} · {result.scenario_count} paths · {profile.length} dates
          </h3>
        </div>
        <button type="button" {...css("ghost")} onClick={exportPreview}>
          Export inputs &amp; results
        </button>
      </div>
      <div {...css("xva-totals")}>
        {measures.map(([key, label]) => (
          <div key={key}>
            <span>{label}</span>
            <strong {...css("mono")} title={String(totals[key])}>
              {amount(totals[key])}
            </strong>
          </div>
        ))}
      </div>
      <ProfileChart points={profile} />
      <h3>Exposure after netting and margin</h3>
      <div {...css("table-container")}>
        <table aria-label="Exposure by date">
          <thead>
            <tr>
              <th>Horizon</th>
              {["Gross EE+", "Net EE+", "EE+", "EE−", "PFE 95%"].map((label) => (
                <th key={label} {...css("num")}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {profile.map((p) => (
              <tr key={p.horizon}>
                <td {...css("mono")}>{p.horizon}</td>
                {(["gross_positive", "net_positive", "positive", "negative", "pfe95"] as const).map(
                  (k) => (
                    <td key={k} {...css("num")} title={String(p[k])}>
                      {amount(p[k])}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Signed adjustments by interval</h3>
      <div {...css("table-container")}>
        <table aria-label="Adjustments by date">
          <thead>
            <tr>
              <th>End date</th>
              {["DF", "Cpty PD", "Own PD", ...measures.map((m) => m[1])].map((label) => (
                <th key={label} {...css("num")}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {profile.map((p) => (
              <tr key={p.horizon}>
                <td {...css("mono")}>{p.horizon}</td>
                <td {...css("num")}>{p.discount_factor.toFixed(6)}</td>
                <td {...css("num")}>{(p.counterparty_pd * 100).toFixed(4)}%</td>
                <td {...css("num")}>{(p.own_pd * 100).toFixed(4)}%</td>
                {measures.map(([key]) => (
                  <td key={key} {...css("num")} title={String(p[key])}>
                    {amount(p[key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {snapshot && (
        <details>
          <summary>Frozen trades, products and models</summary>
          {snapshot.trades.map((t) => (
            <details key={t.id}>
              <summary>
                {t.name} · {t.id}
              </summary>
              <pre>
                {JSON.stringify(
                  {
                    trade: t,
                    product: snapshot.products.find((p) => p.id === t.product_id),
                    model: snapshot.models.find((m) => m.id === t.model_id),
                  },
                  null,
                  2,
                )}
              </pre>
            </details>
          ))}
        </details>
      )}
      <details>
        <summary>Method and limitations</summary>
        <p>
          Each path has equal weight. Gross EE+ sums positive positions. Net EE+ offsets trades on
          each path. EE+ and signed EE− apply the symmetric cash threshold. PFE is the nearest-rank
          95th percentile of positive exposure, including zeros.
        </p>
        <p>
          ACT/365F with flat continuous rates. Interval default probabilities are changes in
          cumulative default probability. CVA charges discounted EE+ times counterparty loss and
          default probability. DVA credits the absolute value of discounted EE− times own loss and
          default probability.
        </p>
        <p>
          Funding cost uses discounted EE+ times spread times year fraction. This endpoint estimate
          adds two unilateral credit adjustments and a funding proxy. It excludes first-to-default
          effects, wrong-way risk, margin delays, initial margin and funding benefits.
        </p>
      </details>
      <p {...css("muted", "mono")}>
        Input {result.request_hash.slice(0, 16)} · {result.method}
      </p>
    </section>
  );
}

import type { CurveLabCurveViewPoint } from "../api/client";
import { type CurveView, metric } from "../curves/buildComparison";
import { css } from "../format";

interface Props {
  points: CurveLabCurveViewPoint[];
  base: Map<string, CurveLabCurveViewPoint> | null;
  view: CurveView;
}

function samples(points: CurveLabCurveViewPoint[], view: CurveView) {
  return points
    .flatMap((point) => {
      const value = metric(point, view);
      const date = point.node_date;
      return value === null
        ? []
        : [{ id: point.parameter_id, date, time: Date.parse(date), value }];
    })
    .sort((a, b) => a.time - b.time);
}

export default function CurveNodePlot({ points, base, view }: Props) {
  const current = samples(points, view);
  const reference = base
    ? samples(
        points.flatMap((p) => base.get(p.parameter_id) ?? []),
        view,
      )
    : [];
  if (current.length < 2) return null;
  const first = current[0],
    last = current[current.length - 1];
  if (first.time === last.time) return null;
  const all = [...current, ...reference].map((p) => p.value);
  const low = Math.min(...all),
    high = Math.max(...all);
  const padding = Math.max((high - low) * 0.1, 0.000001);
  const x = (time: number) => 100 + (708 * (time - first.time)) / (last.time - first.time);
  const y = (value: number) => 18 + (144 * (high + padding - value)) / (high - low + 2 * padding);
  const line = (data: typeof current) =>
    data.map((p) => [x(p.time), y(p.value)].join(",")).join(" ");
  const format = (value: number) =>
    view === "discount" ? value.toFixed(6) : `${(100 * value).toFixed(4)}%`;
  return (
    <figure {...css("curve-node-plot")}>
      <svg viewBox="0 0 840 196" role="img" aria-label="Curve nodes by maturity">
        <title>Persisted nodes by date. Exact values are listed below.</title>
        {[0, 1, 2, 3].map((i) => {
          const level = high + padding - (i * (high - low + 2 * padding)) / 3;
          return (
            <g key={i}>
              <line x1={100} x2={808} y1={y(level)} y2={y(level)} stroke="var(--border)" />
              <text x={90} y={y(level) + 4} textAnchor="end">
                {format(level)}
              </text>
            </g>
          );
        })}
        <text x={100} y={187}>
          {first.date}
        </text>
        <text x={808} y={187} textAnchor="end">
          {last.date}
        </text>
        {base && (
          <polyline
            points={line(reference)}
            fill="none"
            stroke="var(--text-dim)"
            strokeDasharray="5 4"
            strokeWidth={2}
          />
        )}
        <polyline points={line(current)} fill="none" stroke="var(--accent)" strokeWidth={2} />
        {current.map((p) => (
          <circle key={p.id} cx={x(p.time)} cy={y(p.value)} r={3.5} fill="var(--accent)">
            <title>
              {p.date} · {format(p.value)}
            </title>
          </circle>
        ))}
      </svg>
      <figcaption {...css("muted")}>
        Current nodes · solid{base ? " / Baseline · dashed" : ""} · Lines connect saved samples
        only.
      </figcaption>
    </figure>
  );
}

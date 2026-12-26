import type { CurveLabBuildRun, CurveLabCurveViewPoint } from "../api/client";

export type CurveView = "discount" | "zero" | "forward";

export function metric(point: CurveLabCurveViewPoint, view: CurveView): number | null {
  switch (view) {
    case "discount":
      return point.discount_factor;
    case "zero":
      return point.zero_rate;
    case "forward":
      return point.one_day_forward_rate;
  }
}

export function nodeDelta(
  current: CurveLabCurveViewPoint,
  base: CurveLabCurveViewPoint,
  view: CurveView,
): number | null {
  const a = metric(base, view),
    b = metric(current, view);
  return a === null || b === null ? null : (b - a) * (view === "discount" ? 1 : 10000);
}

function context(build: CurveLabBuildRun) {
  // Compare only repriced revisions of the same typed input. Keep instrument IDs,
  // conventions, solver, dependencies and market context in the equality check.
  const { instruments, ...rest } = build.request;
  if (!Array.isArray(instruments)) return null;
  return JSON.stringify([
    rest,
    build.dependency_manifest,
    instruments.map((item) => {
      const terms = { ...item };
      delete terms.raw_quote;
      delete terms.normalized_quote;
      return terms;
    }),
  ]);
}

function keyedNodes(run: CurveLabBuildRun) {
  const axis = new Map(run.parameter_axis.map((p) => [p.parameter_id, p.coordinate_kind]));
  if (axis.size !== run.parameter_axis.length || axis.size !== run.curve_views?.length) return null;
  const points = new Map<string, CurveLabCurveViewPoint>();
  for (const p of run.curve_views ?? []) {
    const coordinate = axis.get(p.parameter_id);
    if (!coordinate) return null;
    axis.delete(p.parameter_id);
    const key = JSON.stringify([p.component_key, coordinate, p.node_date, p.side]);
    if (points.has(key)) return null;
    points.set(key, p);
  }
  return points.size ? points : null;
}

function comparable(build: CurveLabBuildRun, baseline: CurveLabBuildRun) {
  const signature = context(build);
  return (
    build.state === "SUCCEEDED" &&
    baseline.state === "SUCCEEDED" &&
    build.draft_id === baseline.draft_id &&
    signature !== null &&
    signature === context(baseline)
  );
}

// Require a complete one-to-one match. Never compute differences by array position.
export function matchBaseline(build: CurveLabBuildRun, baseline: CurveLabBuildRun) {
  if (!comparable(build, baseline)) return null;
  const a = keyedNodes(baseline),
    b = keyedNodes(build);
  if (!a || !b || a.size !== b.size) return null;
  const byCurrentId = new Map<string, CurveLabCurveViewPoint>();
  for (const [key, point] of b) {
    const match = a.get(key);
    if (!match || byCurrentId.has(point.parameter_id)) return null;
    byCurrentId.set(point.parameter_id, match);
  }
  return byCurrentId;
}

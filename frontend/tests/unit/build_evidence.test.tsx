import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { api, type CurveFitResponse, type CurveLabBuildRun } from "../../src/api/client";
import { CurveRepricing } from "../../src/components/CurveRepricing";
import { matchBaseline, nodeDelta } from "../../src/curves/buildComparison";

function build(quote = "0.03"): CurveLabBuildRun {
  const dates = ["2026-01-15", "2027-01-16"];
  return {
    id: "run",
    draft_id: "draft",
    draft_revision: 1,
    draft_fingerprint: "hash",
    state: "SUCCEEDED",
    stale: false,
    request: {
      instruments: [{ instrument_id: "a", raw_quote: quote, normalized_quote: quote }],
      solver: { tolerance: 1e-8 },
    },
    resolved_plan: {},
    quote_axis: [
      { instrument_id: "a", component_key: "usd", normalized_quote: quote, display_label: "1Y" },
    ],
    parameter_axis: dates.map((node_date) => ({
      parameter_id: node_date,
      component_key: "usd",
      node_date,
      coordinate_kind: "ZERO_RATE",
      display_label: node_date,
    })),
    curve_views: dates.map((node_date, i) => ({
      parameter_id: node_date,
      component_key: "usd",
      node_date,
      side: null,
      discount_factor: i ? 0.97 : 1,
      zero_rate: i ? Number(quote) : null,
      one_day_forward_rate: 0.031,
    })),
    dependency_manifest: [],
    diagnostics: null,
    native_payload_hash: null,
    error: null,
    created_at: "2026-01-15",
    finished_at: null,
  };
}

it("matches by component, coordinate, date and side, independent of point order", () => {
  const a = build();
  const b = build("0.0301");
  b.curve_views?.reverse();
  const match = matchBaseline(b, a);
  const current = b.curve_views?.[0];
  if (!current || !match) throw new Error("expected matched nodes");
  const baseline = match.get(current.parameter_id);
  if (!baseline) throw new Error("no baseline");
  expect(nodeDelta(current, baseline, "zero")).toBeCloseTo(1, 10);
  expect(nodeDelta({ ...current, discount_factor: 0.99 }, baseline, "discount")).toBeCloseTo(0.02);
  expect(nodeDelta({ ...current, zero_rate: null }, baseline, "zero")).toBeNull();
});

it("refuses changed conventions, duplicate or incomplete axes and unrelated drafts", () => {
  const a = build(),
    b = build("0.0301");
  expect(matchBaseline(a, { ...b, draft_id: "other" })).toBeNull();
  expect(
    matchBaseline(a, { ...b, request: { ...b.request, solver: { tolerance: 1e-5 } } }),
  ).toBeNull();
  expect(matchBaseline(a, { ...b, parameter_axis: b.parameter_axis.slice(1) })).toBeNull();
  const [left, right] = b.curve_views ?? [];
  expect(matchBaseline(a, { ...b, curve_views: [{ ...left, side: "LEFT" }, right] })).toBeNull();
  expect(matchBaseline(a, { ...b, curve_views: [left, left] })).toBeNull();
});

it("rejects mismatched input IDs, supports retry and filters saved repricing", async () => {
  const response: CurveFitResponse = {
    schema_version: 1,
    run_id: "run",
    draft_fingerprint: "hash",
    quote_count: 1,
    fit: {
      status: "PASS",
      reason: null,
      tolerance_bp: 0.01,
      used_approximate_fit: false,
      max_abs_error_bp: 0,
      passed_count: 1,
      rows: [
        {
          instrument_id: "a",
          component_key: "usd",
          native_index: 0,
          instrument_type: "OIS",
          maturity_date: "2027-01-16",
          market_rate: "0.03",
          model_rate: 0.03,
          native_residual: 0,
          error_bp: 0,
          passed: true,
        },
      ],
    },
  };
  const invalid = structuredClone(response);
  invalid.fit.rows[0].instrument_id = "other";
  vi.spyOn(api, "getCurveLabFit").mockResolvedValueOnce(invalid).mockResolvedValue(response);
  render(<CurveRepricing build={build()} />);
  await screen.findByText(/response does not match/i);
  expect(screen.queryByText("Export fit CSV")).toBeNull();
  fireEvent.click(screen.getByText("Retry repricing"));
  await screen.findByText("1 / 1 within tolerance");
  fireEvent.click(screen.getByText("Exceptions only"));
  expect(screen.getByText("No exceptions.")).not.toBeNull();
});

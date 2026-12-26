import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { api, type CurveLabMatrix, type CurveLabRiskRun } from "../../src/api/client";
import RiskQuoteImpact from "../../src/components/RiskQuoteImpact";
import { RiskResults, SavedRisk } from "../../src/components/RiskResults";

const run: CurveLabRiskRun = {
  id: "risk",
  curve_version_id: "version",
  calibration_run_id: "build",
  source_kind: "BUILD_VERSION",
  fixing_snapshot_hash: "snapshot",
  state: "SUCCEEDED",
  request: {
    target: {
      trades: [
        { trade_id: "a", instrument_type: "OIS" },
        { trade_id: "b", instrument_type: "IRS" },
      ],
    },
  },
  quote_axis: [
    {
      global_quote_index: 0,
      quote_id: "q",
      instrument_id: "q",
      component_key: "USD",
      display_label: "FUTURE 2027-03-15",
      raw_quote: "96",
      canonical_raw_unit: "PRICE_POINTS",
    },
  ],
  parameter_axis: [],
  estimated_work: {},
  error: null,
  created_at: "",
  finished_at: null,
  result: {
    dv01: [
      { trade_id: "b", value: "-2.25" },
      { trade_id: "a", value: "1.50" },
    ],
    key_rate_sum: [
      { trade_id: "b", value: "-2.2" },
      { trade_id: "a", value: "1.5" },
    ],
    nonlinear_reconciliation: [{ trade_id: "b", value: "-0.05" }],
    quote_bumps: [{ kind: "KEY_RATE", quote_id: "q", raw_bump: "-0.01" }],
  },
};
const matrix: CurveLabMatrix = {
  matrix_id: "key-rate-dv01",
  mathematical_name: "KRD",
  orientation: "TRADE_X_QUOTE",
  curve_version_id: "version",
  fixing_snapshot_hash: "snapshot",
  row_axis_ref: "request.target.trades",
  column_axis_ref: "quote_axis",
  rows: 2,
  columns: 1,
  availability: "AVAILABLE",
  availability_reason: null,
  availability_reason_code: null,
  method: "FULL_RECALIBRATION",
  input_unit: "BP",
  output_unit: "USD",
  values: [["1.5"], ["-2.2"]],
};

it("uses the request order for matrix rows and IDs for signed trade totals", () => {
  render(<RiskQuoteImpact run={run} matrix={matrix} />);
  expect(screen.getByText("Parallel 1.50")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Risk trade"), { target: { value: "1" } });
  expect(screen.getByText("Parallel -2.25")).toBeTruthy();
  expect(screen.getByText("Parallel − sum -0.05")).toBeTruthy();
  expect(screen.getByText("-2.2")).toBeTruthy();
  expect(screen.getByText("-0.01")).toBeTruthy();
  expect(screen.getByRole("link", { name: /View quote/ }).getAttribute("href")).toBe(
    "/curves/build-runs/build?quote=q",
  );
});

it.each([
  { fixing_snapshot_hash: "other" },
  { curve_version_id: "other" },
  { values: [["0"]] },
  { row_axis_ref: "other" },
])("does not link incompatible matrix evidence %o", (change) => {
  render(<RiskQuoteImpact run={run} matrix={{ ...matrix, ...change }} />);
  expect(screen.getByText(/Cannot link this matrix/)).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});

it("surfaces missing data without inventing contributions or linking imported runs to a build", () => {
  const { rerender } = render(<RiskResults risk={run} matrices={[]} />);
  expect(screen.getByRole("alert").textContent).toContain("key-rate-dv01");
  expect(screen.queryByRole("table")).toBeNull();
  rerender(
    <RiskResults
      risk={{ ...run, source_kind: "IMPORT_VERSION", calibration_run_id: null }}
      matrices={[matrix]}
    />,
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("table", { name: "Quote contributions" })).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});

it("ignores a late matrix response after switching saved risk runs", async () => {
  const first = "a".repeat(32);
  const second = "b".repeat(32);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runs = vi.spyOn(api, "getCurveLabRiskRun").mockImplementation(async (id) => ({
    ...run,
    id,
    request: { target: { trades: [] }, fixing_snapshot_id: id },
  }));
  const matrices = vi.spyOn(api, "getCurveLabMatrix").mockImplementation(async (id, matrixId) => {
    if (id === first) await pending;
    return { ...matrix, matrix_id: matrixId };
  });
  const page = (id: string) => (
    <MemoryRouter>
      <SavedRisk id={id} version={run.curve_version_id} />
    </MemoryRouter>
  );
  try {
    const { rerender } = render(page(first));
    await waitFor(() => expect(matrices).toHaveBeenCalledWith(first, "key-rate-dv01"));
    rerender(page(second));
    const snapshot = await screen.findByText(/Fixing snapshot/);
    expect(snapshot.textContent).toContain(second);
    await act(async () => {
      release();
      await pending;
    });
    expect(screen.getByText(/Fixing snapshot/).textContent).toContain(second);
  } finally {
    runs.mockRestore();
    matrices.mockRestore();
  }
});

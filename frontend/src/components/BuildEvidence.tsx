import { useState } from "react";
import type { CurveLabBuildRun, CurveLabCurveViewPoint } from "../api/client";
import { type CurveView, matchBaseline, nodeDelta } from "../curves/buildComparison";
import { css } from "../format";
import BuildDownload from "./BuildDownload";
import CurveNodePlot from "./CurveNodePlot";
import { CurveRepricing } from "./CurveRepricing";
import SavedQuote from "./SavedQuote";

function curveViewLabel(view: CurveView): string {
  switch (view) {
    case "discount":
      return "Discount factors";
    case "zero":
      return "Zero rates";
    case "forward":
      return "Forwards";
  }
}

function curveViewValue(point: CurveLabCurveViewPoint, view: CurveView): string {
  if (view === "discount") return point.discount_factor.toFixed(10);
  const value = view === "zero" ? point.zero_rate : point.one_day_forward_rate;
  return value === null ? "—" : `${value.toFixed(10)} (${(value * 100).toFixed(6)}%)`;
}

function AxisTable({ title, rows }: { title: string; rows: CurveLabBuildRun["quote_axis"] }) {
  return (
    <section {...css("panel", "curve-lab-axis")}>
      <div {...css("curve-lab-section-heading")}>
        <h3>{title}</h3>
        <span {...css("tag")}>{rows.length} coordinates</span>
      </div>
      {rows.length === 0 ? (
        <p {...css("muted")}>No coordinates were persisted for this axis.</p>
      ) : (
        <div {...css("table-container")}>
          <table>
            <thead>
              <tr>
                <th {...css("num")}>#</th>
                <th>Label</th>
                <th>Component</th>
                <th>Coordinate</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.quote_id ?? row.parameter_id ?? index}>
                  <td {...css("mono", "num")}>
                    {row.global_quote_index ?? row.global_parameter_index}
                  </td>
                  <td>{row.display_label}</td>
                  <td {...css("mono")}>{row.component_key}</td>
                  <td {...css("mono")}>
                    {row.normalized_quote ?? `${row.coordinate_kind ?? ""} ${row.node_date ?? ""}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

interface Props {
  build: CurveLabBuildRun;
  baseline: CurveLabBuildRun | null;
  initialView?: CurveView;
  initialComponent?: string | null;
  quoteId?: string | null;
  onPin?: React.Dispatch<CurveLabBuildRun | null>;
}

function displayDelta(
  current: CurveLabCurveViewPoint,
  base: CurveLabCurveViewPoint,
  view: CurveView,
) {
  const delta = nodeDelta(current, base, view);
  if (delta === null) return "—";
  return (delta > 0 ? "+" : "") + delta.toFixed(view === "discount" ? 10 : 6);
}

function validComponent(components: string[], initial?: string | null) {
  return initial && components.includes(initial) ? initial : "";
}

function useSelection({
  build,
  baseline,
  initialComponent,
  quoteId,
  initialView = "discount",
}: Props) {
  const [curveView, setCurveView] = useState<CurveView>(initialView);
  const components = [...new Set(build.quote_axis.map((q) => q.component_key))];
  const [selectedId, setSelectedId] = useState(quoteId ?? "");
  const linked = selectedId ? build.quote_axis.find((q) => q.quote_id === selectedId) : undefined;
  const [component, setComponent] = useState(
    linked?.component_key ?? validComponent(components, initialComponent),
  );
  const included = (item: { component_key: string }) =>
    !component || component === item.component_key;
  const points = (build.curve_views ?? []).filter(included);
  const comparing = baseline && baseline.id !== build.id;
  const matched = comparing ? matchBaseline(build, baseline) : null;
  return {
    curveView,
    setCurveView,
    components,
    selectedId,
    setSelectedId,
    linked,
    component,
    setComponent,
    included,
    points,
    comparing,
    matched,
  };
}

type Selection = ReturnType<typeof useSelection>;

function savedLink(build: CurveLabBuildRun, baseline: Props["baseline"], selection: Selection) {
  const { component, components, linked, selectedId, matched, curveView } = selection;
  const params = new URLSearchParams();
  if (component && components.length > 1) params.set("component", component);
  if (linked) params.set("quote", selectedId);
  if (baseline && matched) params.set("base", baseline.id);
  if (curveView !== "discount") params.set("view", curveView);
  return `/curves/build-runs/${build.id}${params.size ? `?${params.toString()}` : ""}`;
}

export default function BuildEvidence(props: Props) {
  const { build, baseline } = props;
  const selection = useSelection(props);
  const { included, matched, comparing } = selection;
  return (
    <>
      <Summary build={build} />
      <div {...css("evidence-actions")}>
        <span {...css("mono")}>
          Run {build.id.slice(0, 10)} · r{build.draft_revision}
        </span>
        <Filters build={build} selection={selection} />
        <a href={`/curves?tab=build&draft=${build.draft_id}`} target="_blank" rel="noreferrer">
          Open latest draft ↗
        </a>
        <BaselineActions {...props} path={savedLink(build, baseline, selection)} />
      </div>
      {comparing && !matched && (
        <p {...css("warn")}>
          Comparison unavailable. Use two successful builds of the same draft with only quote values
          changed and identical node axes.
        </p>
      )}
      <QuoteDetails {...props} selection={selection} />
      <CurveViews selection={selection} />
      <Exports build={build} />
      <div {...css("matrix-grid")}>
        <AxisTable title="Quote axis" rows={build.quote_axis.filter(included)} />
        <AxisTable title="Parameter axis" rows={build.parameter_axis.filter(included)} />
      </div>
    </>
  );
}

function Summary({ build }: Pick<Props, "build">) {
  return (
    <>
      <div {...css("cards", "result-cards")}>
        <div {...css("card")}>
          <h3>State</h3>
          <div {...css("metric")}>{build.state}</div>
        </div>
        <div {...css("card")}>
          <h3>Draft revision</h3>
          <div {...css("metric")}>{build.draft_revision}</div>
        </div>
        <div {...css("card")}>
          <h3>Quotes</h3>
          <div {...css("metric")}>{build.quote_axis.length}</div>
        </div>
        <div {...css("card")}>
          <h3>Parameters</h3>
          <div {...css("metric")}>{build.parameter_axis.length}</div>
        </div>
      </div>
      <p {...css("muted", "mono")}>
        {String(build.diagnostics?.fit_state ?? "NO_DIAGNOSTICS")} ·{" "}
        {String(build.resolved_plan.mode ?? "UNKNOWN_MODE")} · {build.dependency_manifest.length}{" "}
        dependencies
      </p>
      {build.stale && (
        <div {...css("error")}>
          Stale build evidence: this run no longer matches the current draft revision.
        </div>
      )}
    </>
  );
}

function Filters({ build, selection }: { build: CurveLabBuildRun; selection: Selection }) {
  const { components, component, setComponent, setSelectedId, selectedId, included } = selection;
  return (
    <>
      {components.length > 1 && (
        <select
          aria-label="Result component"
          value={component}
          onChange={(e) => {
            setComponent(e.target.value);
            setSelectedId("");
          }}
        >
          <option value="">All components</option>
          {components.map((key) => (
            <option key={key} value={key}>
              {key}
            </option>
          ))}
        </select>
      )}
      {build.quote_axis.length > 0 && (
        <select
          aria-label="Inspect saved quote"
          value={selectedId}
          onChange={(e) => {
            setSelectedId(e.target.value);
          }}
        >
          <option value="">Inspect quote…</option>
          {build.quote_axis.filter(included).map((q) => (
            <option key={q.quote_id} value={q.quote_id}>
              #{(q.global_quote_index ?? 0) + 1} · {q.display_label}
              {components.length > 1 && !component ? ` · ${q.component_key}` : ""}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

function canCompare(build: CurveLabBuildRun) {
  return build.state === "SUCCEEDED" && Boolean(build.curve_views?.length);
}

function BaselineActions({ build, baseline, onPin, path }: Props & { path: string }) {
  const pin = canCompare(build) ? onPin : undefined;
  return (
    <>
      {pin && (
        <a href={path} target="_blank" rel="noreferrer">
          Open saved run ↗
        </a>
      )}
      {pin && baseline?.id !== build.id && (
        <button
          type="button"
          {...css("ghost")}
          onClick={() => {
            pin(build);
          }}
        >
          Pin as baseline
        </button>
      )}
      {baseline && (
        <span {...css("mono")}>
          Baseline {baseline.id.slice(0, 10)} · r{baseline.draft_revision}
        </span>
      )}
      {onPin && baseline && (
        <button
          type="button"
          {...css("ghost")}
          onClick={() => {
            onPin(null);
          }}
        >
          Clear baseline
        </button>
      )}
    </>
  );
}

function QuoteDetails({ build, baseline, selection }: Props & { selection: Selection }) {
  const { linked, selectedId, component, matched } = selection;
  return (
    <>
      {selectedId && !linked && (
        <p {...css("warn")}>The requested quote is absent from this snapshot.</p>
      )}
      {linked && <SavedQuote build={build} quote={linked} />}
      {build.state === "SUCCEEDED" && (
        <CurveRepricing
          key={build.id}
          component={component}
          quoteId={linked?.instrument_id}
          build={build}
          baseline={matched ? baseline : null}
        />
      )}
    </>
  );
}

function Nodes({ curveView, matched, points }: Selection) {
  return (
    <div {...css("table-container")}>
      <table aria-label={`${curveViewLabel(curveView)} curve values`}>
        <thead>
          <tr>
            <th>Node</th>
            <th>Component</th>
            <th>Side</th>
            <th {...css("num")}>Value</th>
            {matched && (
              <>
                <th {...css("num")}>Baseline</th>
                <th {...css("num")}>Change {curveView === "discount" ? "(absolute)" : "(bp)"}</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {points.map((point) => {
            const reference = matched?.get(point.parameter_id);
            return (
              <tr key={point.parameter_id}>
                <td {...css("mono")}>{point.node_date}</td>
                <td {...css("mono")}>{point.component_key}</td>
                <td>{point.side ?? "—"}</td>
                <td {...css("mono", "num")}>{curveViewValue(point, curveView)}</td>
                {reference && (
                  <>
                    <td {...css("num")}>{curveViewValue(reference, curveView)}</td>
                    <td {...css("num")}>{displayDelta(point, reference, curveView)}</td>
                  </>
                )}
              </tr>
            );
          })}
          {points.length === 0 && (
            <tr>
              <td colSpan={4} {...css("muted")}>
                Numeric curve views are unavailable for this run. Rebuild the curve to populate
                them.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function CurveViews({ selection }: { selection: Selection }) {
  const { curveView, setCurveView, component, components, points, matched } = selection;
  return (
    <section {...css("panel")}>
      <div {...css("curve-lab-section-heading")}>
        <h3>Curve views</h3>
        <div {...css("curve-lab-row-actions")}>
          {(
            [
              ["discount", "Discount factors"],
              ["zero", "Zero rates"],
              ["forward", "Forwards"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              aria-pressed={curveView === id}
              type="button"
              {...css(curveView === id ? "active" : "ghost")}
              onClick={() => {
                setCurveView(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <p {...css("muted")}>
        {curveView === "discount" &&
          "Native discount factors from valuation date to each persisted node."}
        {curveView === "zero" &&
          "Continuously compounded ACT/365F zero rates on the persisted node axis."}
        {curveView === "forward" &&
          "One-day continuously compounded ACT/365F forwards; LEFT samples the preceding interval."}
      </p>
      {components.length > 1 && !component ? (
        <p {...css("muted")}>Select one result component to plot its nodes.</p>
      ) : (
        <CurveNodePlot points={points} base={matched} view={curveView} />
      )}
      <Nodes {...selection} />
    </section>
  );
}

function Exports({ build }: Pick<Props, "build">) {
  return (
    <>
      {build.state === "SUCCEEDED" && (
        <div {...css("evidence-actions")}>
          <span {...css("muted")}>Export full run · all components</span>
          <BuildDownload runId={build.id} kind="quotes" disabled={!build.quote_axis.length} />
          <BuildDownload runId={build.id} kind="nodes" disabled={!build.curve_views?.length} />
          <BuildDownload runId={build.id} kind="bundle" />
          <span {...css("muted")}>
            Review ZIP includes inputs, axes, diagnostics and file hashes. Native archives and
            fixing data are excluded.
          </span>
        </div>
      )}
    </>
  );
}

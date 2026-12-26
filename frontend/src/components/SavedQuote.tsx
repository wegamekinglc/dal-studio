import type { CurveLabAxisEntry, CurveLabBuildRun } from "../api/client";
import { css } from "../format";

function savedInput(build: CurveLabBuildRun, quote: CurveLabAxisEntry) {
  const items: Record<string, unknown>[] = Array.isArray(build.request.instruments)
    ? build.request.instruments.filter((r) => r.instrument_id === quote.instrument_id)
    : [];
  const item = items[0];
  if (
    items.length !== 1 ||
    !item.included ||
    item.raw_quote !== quote.raw_quote ||
    item.normalized_quote !== quote.normalized_quote
  ) {
    return null;
  }
  return item;
}

export default function SavedQuote({
  build,
  quote,
}: {
  build: CurveLabBuildRun;
  quote: CurveLabAxisEntry;
}) {
  const item = savedInput(build, quote);
  if (!item) {
    return <p {...css("warn")}>Cannot match this quote to a unique saved input.</p>;
  }
  const nodes = build.curve_views?.filter(
    (point) =>
      point.component_key === quote.component_key && point.node_date === item.maturity_date,
  );
  return (
    <section aria-label="Saved quote details" {...css("panel", "saved-quote")}>
      <div {...css("curve-lab-section-heading")}>
        <h3>
          {quote.display_label} · {String(item.currency_or_pair)}
        </h3>
        <span {...css("muted", "mono")}>
          {quote.component_key} · {quote.stage_id}
        </span>
      </div>
      <div {...css("fit-summary", "mono")}>
        <span>
          Raw {quote.raw_quote} {quote.canonical_raw_unit}
        </span>
        <span>
          Normalized {quote.normalized_quote} {quote.normalized_unit}
        </span>
        <span>Raw bump per +1 bp {quote.exact_risk_raw_bump}</span>
      </div>
      <div {...css("fit-summary", "mono")}>
        <span>Trade {String(item.trade_date)}</span>
        <span>Start {String(item.start_date)}</span>
        <span>Maturity {String(item.maturity_date)}</span>
        <span>
          Source {String(item.source)} · {String(item.observed_at ?? "—")}
        </span>
      </div>
      <details>
        <summary>Terms and dependencies</summary>
        <p {...css("mono")}>
          Instrument {quote.instrument_id} · Snapshot{" "}
          {String(build.request.market_snapshot_id ?? "—")}
        </p>
        <pre>{JSON.stringify(item.terms, null, 2)}</pre>
        <p {...css("muted")}>Build dependencies · {build.dependency_manifest.length}</p>
        {build.dependency_manifest.map((d) => (
          <p {...css("mono")} key={d.version_id}>
            {d.root_kind} · {d.version_id} · {d.content_hash}
          </p>
        ))}
        <p {...css("muted")}>
          {nodes?.length ?? 0} nodes share this maturity and component. A date match alone does not
          establish a pricing dependency.
        </p>
      </details>
    </section>
  );
}

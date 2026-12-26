import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  api,
  type ExposureSnapshot,
  type Trade,
  type XvaRequest,
  type XvaResult,
} from "../api/client";
import ExposureProfile from "../components/ExposureProfile";
import PageHeader from "../components/PageHeader";
import { downloadBlob } from "../download";
import { css } from "../format";

const header = "snapshot,as_of,currency,date,scenario,trade_id,mtm";
const exampleDates = [
  ["2026-04-15", 3500],
  ["2026-07-15", 6200],
  ["2027-01-15", 8800],
  ["2027-07-15", 5200],
  ["2028-01-15", 2200],
] as const;
const sampleCsv = [
  header,
  ...exampleDates.flatMap(([day, scale]) =>
    [-2, -1, 0, 1, 2].flatMap((shock, path) => {
      const prefix = ["DEMO", "2026-01-15", "USD", day, `S${path + 1}`].join(",");
      return [
        `${prefix},LONG,${1800 + shock * scale}`,
        `${prefix},HEDGE,${-600 - shock * scale * 0.25}`,
      ];
    }),
  ),
].join("\n");
const fields = [
  ["counterparty_hazard", "Cpty hazard %", "2"],
  ["own_hazard", "Own hazard %", "1"],
  ["counterparty_recovery", "Cpty recovery %", "40"],
  ["own_recovery", "Own recovery %", "40"],
  ["discount_rate", "Discount rate %", "3"],
  ["funding_spread", "Funding spread %", "0.5"],
] as const;

function initial(book: string | null): XvaRequest {
  return {
    selection: null,
    as_of: book ? "" : "2026-01-15",
    currency: "USD",
    netting_set: book ? "" : "Demo · long + hedge",
    counterparty_hazard: 0.02,
    own_hazard: 0.01,
    counterparty_recovery: 0.4,
    own_recovery: 0.4,
    discount_rate: 0.03,
    funding_spread: 0.005,
    collateral_threshold: null,
    csv_text: book ? "" : sampleCsv,
  };
}

function scenarioInput(
  request: XvaRequest,
  rates: ReadonlyMap<string, string>,
  margin: string,
): XvaRequest {
  return {
    ...request,
    ...Object.fromEntries(fields.map(([key]) => [key, Number(rates.get(key)) / 100])),
    collateral_threshold: margin === "" ? null : Number(margin),
  };
}

function useScenarios(book: string | null) {
  const [members, setMembers] = useState<Trade[]>([]);
  const [ids, setIds] = useState<string[]>([]);
  const [snapshot, setSnapshot] = useState<ExposureSnapshot | null>(null);
  const [request, setRequest] = useState(() => initial(book));
  const [rates, setRates] = useState(
    () => new Map<string, string>(fields.map(([key, , value]) => [key, value])),
  );
  const [margin, setMargin] = useState("");
  const [preview, setPreview] = useState<{ input: XvaRequest; result: XvaResult } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    if (book) {
      if (!/^[0-9a-f]{32}$/.test(book)) {
        setError("Invalid portfolio ID.");
        return;
      }
      void api
        .portfolioTrades(book)
        .then((data) => {
          if (active) setMembers(data);
        })
        .catch((e: unknown) => {
          if (active) setError(String(e));
        });
    } else {
      const input = initial(null);
      setPending(true);
      void api
        .previewXva(input)
        .then((result) => {
          if (active) setPreview({ input, result });
        })
        .catch((e: unknown) => {
          if (active) setError(String(e));
        })
        .finally(() => {
          if (active) setPending(false);
        });
    }
    return () => {
      active = false;
    };
  }, [book]);
  function edit(change: Partial<XvaRequest>) {
    setRequest((old) => ({ ...old, ...change }));
    setError("");
    setPreview(null);
  }
  async function run(task: () => Promise<void>) {
    if (pending) return;
    setError("");
    setPending(true);
    setPreview(null);
    try {
      await task();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending(false);
    }
  }
  function freeze() {
    if (!book) return;
    const selection = { portfolio_id: book, trade_ids: ids };
    setSnapshot(null);
    edit({ selection, csv_text: "" });
    void run(async () => {
      setSnapshot(await api.previewExposureSnapshot(selection));
    });
  }
  function calculate() {
    void run(async () => {
      if (book && (!snapshot || !request.selection))
        throw new Error("Freeze the selected trades first.");
      const input = scenarioInput(request, rates, margin);
      const result = await api.previewXva(input);
      if ((result.snapshot?.fingerprint ?? null) !== (snapshot?.fingerprint ?? null))
        throw new Error("The response uses another trade snapshot.");
      setPreview({ input, result });
    });
  }
  function template() {
    const content = snapshot
      ? [
          header,
          ...snapshot.trades.map((t) =>
            [
              snapshot.fingerprint,
              request.as_of,
              request.currency,
              "YYYY-MM-DD",
              "S1",
              t.id,
              "",
            ].join(","),
          ),
        ].join("\r\n")
      : sampleCsv;
    downloadBlob(
      new Blob([content], { type: "text/csv;charset=utf-8" }),
      snapshot ? "scenario-template.csv" : "synthetic-scenarios.csv",
    );
  }
  function read(upload: File) {
    void run(async () => {
      if (upload.size > 2097152) throw new Error("File exceeds 2 MiB.");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await upload.arrayBuffer());
      edit({ csv_text: text });
    });
  }
  return {
    book,
    members,
    ids,
    setIds,
    snapshot,
    setSnapshot,
    request,
    rates,
    setRates,
    margin,
    setMargin,
    preview,
    pending,
    error,
    file,
    edit,
    freeze,
    calculate,
    template,
    read,
  };
}

type Scenarios = ReturnType<typeof useScenarios>;

export default function Xva({ book }: { book: string | null }) {
  const model = useScenarios(book);
  const { calculate, pending, error, request, snapshot } = model;
  return (
    <>
      <Link to="/portfolios" {...css("back-link")}>
        ← Portfolios
      </Link>
      <PageHeader
        eyebrow="Portfolios / Exposure analysis"
        title="xVA scenarios"
        subtitle={
          book
            ? "Preview one explicit netting set using externally revalued positions."
            : "Synthetic example · two positions, five equally weighted paths. No portfolio is changed."
        }
      >
        {book && (
          <Link {...css("quote-link")} to="/portfolios?tool=xva">
            Open synthetic example
          </Link>
        )}
      </PageHeader>
      <div {...css("xva-layout")}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            calculate();
          }}
        >
          <fieldset disabled={pending} {...css("panel", "xva-editor")}>
            <NettingSet {...model} />
            <Assumptions {...model} />
            <button type="submit" disabled={!request.csv_text.trim() || Boolean(book && !snapshot)}>
              {pending ? "Working…" : "Calculate xVA"}
            </button>
            <ScenarioFile {...model} />
            {error && (
              <div role="alert" {...css("error")}>
                {error}
              </div>
            )}
          </fieldset>
        </form>
        <Results {...model} />
      </div>
    </>
  );
}

function NettingSet({
  book,
  members,
  ids,
  setSnapshot,
  edit,
  setIds,
  freeze,
  snapshot,
}: Scenarios) {
  return (
    <>
      {book && (
        <>
          <h3>1 · Netting set</h3>
          <p {...css("muted")}>
            Select up to 50 trades with one counterparty under the same netting agreement.
          </p>
          <div {...css("xva-members")}>
            {members.map((t) => (
              <label key={t.id}>
                <input
                  type="checkbox"
                  checked={ids.includes(t.id)}
                  disabled={!t.counterparty.trim()}
                  onChange={(e) => {
                    setSnapshot(null);
                    edit({ selection: null, csv_text: "" });
                    setIds(e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id));
                  }}
                />
                <span>
                  {t.name} · {t.counterparty.trim() || "Missing counterparty"}
                  <small {...css("mono", "muted")}>{t.id}</small>
                </span>
              </label>
            ))}
          </div>
          {members.length === 0 && <p {...css("muted")}>No trades loaded.</p>}
          <button
            type="button"
            {...css("ghost")}
            disabled={!ids.length || ids.length > 50}
            onClick={freeze}
          >
            Freeze selected trades
          </button>
          {snapshot && (
            <p {...css("mono")}>
              {snapshot.portfolio_name} · {snapshot.counterparty} ·{" "}
              {snapshot.fingerprint.slice(0, 12)}
            </p>
          )}
        </>
      )}
    </>
  );
}

function Assumptions({ book, request, edit, rates, setRates, margin, setMargin }: Scenarios) {
  return (
    <>
      <h3>{book ? "2 · " : ""}Assumptions</h3>
      {book && (
        <p {...css("muted")}>
          Set a valuation date and reporting currency before downloading. Replace the illustrative
          rates with your own assumptions.
        </p>
      )}
      <label>
        Netting set name
        <input
          required
          maxLength={100}
          value={request.netting_set}
          onChange={(e) => {
            edit({ netting_set: e.target.value });
          }}
        />
      </label>
      <div {...css("xva-fields")}>
        <label>
          As of
          <input
            disabled={!book}
            type="date"
            required
            value={request.as_of}
            onChange={(e) => {
              edit({ as_of: e.target.value });
            }}
          />
        </label>
        <label>
          Reporting currency
          <input
            disabled={!book}
            required
            maxLength={3}
            pattern="[A-Z]{3}"
            value={request.currency}
            onChange={(e) => {
              edit({ currency: e.target.value.toUpperCase() });
            }}
          />
        </label>
        {fields.map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              type="number"
              step="any"
              required
              min={key === "discount_rate" ? -20 : 0}
              max={100}
              value={rates.get(key)}
              onChange={(e) => {
                setRates(new Map(rates).set(key, e.target.value));
                edit({});
              }}
            />
          </label>
        ))}
      </div>
      <label>
        Cash margin threshold ({request.currency})
        <input
          type="number"
          step="any"
          min={0}
          max={1e15}
          placeholder="Uncollateralized"
          value={margin}
          onChange={(e) => {
            setMargin(e.target.value);
            edit({});
          }}
        />
      </label>
      <p {...css("muted")}>
        Blank leaves trades uncollateralized. Zero assumes full, immediate two-way cash margin.
      </p>
    </>
  );
}

function ScenarioFile({ book, request, snapshot, template, file, read, edit }: Scenarios) {
  const needsSnapshot = Boolean(book && !snapshot);
  return (
    <>
      <h3>{book ? "3 · " : ""}Future position MTMs</h3>
      <div {...css("curve-lab-row-actions")}>
        <button
          type="button"
          {...css("ghost")}
          disabled={needsSnapshot || !request.as_of || !/^[A-Z]{3}$/.test(request.currency)}
          onClick={template}
        >
          {book ? "Download template" : "Download example"}
        </button>
        <button
          type="button"
          {...css("ghost")}
          disabled={needsSnapshot}
          onClick={() => file.current?.click()}
        >
          Load CSV
        </button>
        <input
          hidden
          type="file"
          ref={file}
          accept=".csv,text/csv"
          aria-label="Scenario CSV"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) read(f);
          }}
        />
      </div>
      <p {...css("muted")}>
        Supply signed MTMs after quantity and notional, in {request.currency}. Include each trade on
        every path and date. Use explicit zeros after expiry.
      </p>
      <textarea
        {...css("mono")}
        wrap="off"
        aria-label="Scenario data"
        placeholder={header}
        value={request.csv_text}
        disabled={needsSnapshot}
        onChange={(e) => {
          edit({ csv_text: e.target.value });
        }}
        required
      />
    </>
  );
}

function Results({ preview, pending, book }: Scenarios) {
  return (
    <>
      {preview ? (
        <ExposureProfile {...preview} />
      ) : (
        <section {...css("panel", "xva-results")}>
          <span {...css("eyebrow")}>{pending ? "Working" : "Inputs required"}</span>
          <h3>{book ? "External scenario preview" : "Recalculate the edited example"}</h3>
          <p>
            Use one consistent path grid and reporting currency. The preview calculates exposure and
            adjustments from supplied future values. It does not price trades along paths or update
            saved valuations.
          </p>
          <p {...css("muted")}>
            Flat independent default intensities · ACT/365F · unilateral CVA and DVA · funding cost
            estimate
          </p>
          {book && (
            <p>
              Complete each YYYY-MM-DD and MTM cell in the downloaded template. Repeat rows for
              further dates and scenario IDs. Files are limited to 2 MiB and 20,000 rows.
            </p>
          )}
        </section>
      )}
    </>
  );
}

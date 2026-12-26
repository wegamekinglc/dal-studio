import { useCallback, useEffect, useRef, useState } from "react";
import { api, type EventRow, type ProductDefinition, type ProductTemplate } from "../api/client";
import PageHeader from "../components/PageHeader";
import { downloadBlob } from "../download";
import { css, inlineStyle } from "../format";

const EMPTY_ROW: EventRow = { date_kind: "label", label: "", event: "" };

type EditorRow = EventRow & { row_id: number };

export default function ProductBuilder() {
  const rowSeq = useRef(0);
  const makeRow = (row: EventRow = EMPTY_ROW): EditorRow => {
    const id = rowSeq.current++;
    return { ...row, row_id: id };
  };

  const [templates, setTemplates] = useState<ProductTemplate[]>([]);
  const [products, setProducts] = useState<ProductDefinition[]>([]);
  const [name, setName] = useState("My Product");
  const [description, setDescription] = useState("");
  const [rows, setRows] = useState<EditorRow[]>([makeRow()]);
  const [debugDate, setDebugDate] = useState("");
  const [debugStale, setDebugStale] = useState(false);
  const [debugging, setDebugging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const debugGeneration = useRef(0);
  const [debug, setDebug] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  function apiRows(): EventRow[] {
    return rows.map((r) => ({
      date_kind: r.date_kind,
      date: r.date,
      label: r.label,
      event: r.event,
    }));
  }

  const refresh = useCallback(() => {
    return api.listProducts().then((p) => {
      setProducts(p);
    });
  }, []);

  useEffect(() => {
    void Promise.allSettled([
      api.listTemplates().then((t) => {
        setTemplates(t);
      }),
      refresh(),
    ]).then((results) => {
      const rejected = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      if (rejected) {
        setError(String(rejected.reason));
      }
      setLoading(false);
    });
  }, [refresh]);

  function invalidateDebug(edited = false) {
    setDebugStale(edited && Boolean(debug || debugging || debugStale));
    debugGeneration.current++;
    setDebugging(false);
    setDebug("");
    setError(null);
  }

  function changeRows() {
    invalidateDebug(true);
    setDirty(true);
  }

  function loadDefinition(
    product: Pick<ProductDefinition, "name" | "description" | "rows">,
    asOf = "",
  ) {
    if (dirty && !window.confirm("Replace unsaved changes to this product?")) return;
    setName(product.name);
    setDescription(product.description);
    setRows(product.rows.map((row) => makeRow(row)));
    setDirty(false);
    setDebugDate(asOf);
    invalidateDebug();
  }

  function definition() {
    return { name, description, template: null, rows: apiRows() };
  }

  function checkSchedule(): boolean {
    if (!rows.length) {
      setError("Add a schedule row before debugging or saving.");
      return false;
    }
    for (const [index, row] of rows.entries()) {
      if (row.date_kind === "label" ? row.label?.trim() : row.date) continue;
      setError(`Row ${index + 1} needs a ${row.date_kind}.`);
      document.getElementById(`product-event-${row.row_id}`)?.focus();
      return false;
    }
    return true;
  }

  function updateRow(rowId: number, patch: Partial<EventRow>) {
    changeRows();
    setRows((rs) => rs.map((r) => (r.row_id === rowId ? { ...r, ...patch } : r)));
  }

  function addRow() {
    changeRows();
    setRows((rs) => [...rs, makeRow()]);
  }

  function removeRow(rowId: number) {
    changeRows();
    setRows((rs) => rs.filter((r) => r.row_id !== rowId));
  }

  async function runDebug() {
    if (!checkSchedule()) return;
    invalidateDebug();
    const generation = debugGeneration.current;
    setDebugging(true);
    try {
      const res = await api.debugProduct(apiRows(), debugDate);
      if (generation === debugGeneration.current) setDebug(res.debug);
    } catch (e: unknown) {
      if (generation === debugGeneration.current) setError(String(e));
    } finally {
      if (generation === debugGeneration.current) setDebugging(false);
    }
  }

  async function save() {
    if (!checkSchedule()) return;
    setSaving(true);
    setError(null);
    try {
      const created = await api.createProduct(definition());
      setDirty(false);
      setProducts((current) => [created, ...current]);
    } catch (e: unknown) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function removeProduct(id: string) {
    const product = products.find((p) => p.id === id);
    if (!window.confirm(`Delete product "${product?.name ?? id}"? This cannot be undone.`)) {
      return;
    }
    try {
      await api.deleteProduct(id);
      await refresh();
    } catch (e: unknown) {
      setError(String(e));
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="BOOKS / SCRIPTED PRODUCTS"
        title="Product Builder"
        subtitle="Compose DAL scripted products as a schedule of (date, event) rows."
      />

      {error && <div {...css("error")}>{error}</div>}

      {loading ? (
        <div {...css("panel")}>
          <p {...css("muted")}>Loading products…</p>
        </div>
      ) : (
        <>
          <div {...css("toolbar")}>
            <button
              type="button"
              {...css("ghost")}
              disabled={saving}
              onClick={() => {
                loadDefinition({ name: "My Product", description: "", rows: [EMPTY_ROW] });
              }}
            >
              New blank
            </button>
            <span {...css("muted")}>Start from template:</span>
            {templates.map((t) => (
              <button
                type="button"
                key={t.key}
                disabled={saving}
                {...css("ghost")}
                onClick={() => {
                  // The original examples mature in 2025. Match the valuation panel's example date.
                  const historical = ["european_call", "up_and_out_call", "snowball"].includes(
                    t.key,
                  );
                  loadDefinition(t, historical ? "2022-09-15" : "");
                }}
              >
                {t.name}
              </button>
            ))}
          </div>

          <div {...css("grid-2", "product-layout")}>
            <fieldset disabled={saving} {...css("panel")}>
              <h3 {...css("panel-title")}>Definition</h3>
              <div {...css("field")}>
                <label htmlFor="product-name">Name</label>
                <input
                  id="product-name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setDirty(true);
                  }}
                />
              </div>
              <div {...css("field")}>
                <label htmlFor="product-description">Description</label>
                <input
                  id="product-description"
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    setDirty(true);
                  }}
                />
              </div>

              <h3 {...css("panel-title")}>Event schedule</h3>
              {rows.map((r, index) => (
                <div {...css("event-builder-row")} key={r.row_id}>
                  <select
                    aria-label={`Row ${index + 1} type`}
                    value={r.date_kind}
                    onChange={(e) => {
                      updateRow(r.row_id, { date_kind: e.target.value as "date" | "label" });
                    }}
                  >
                    <option value="date">date</option>
                    <option value="label">label</option>
                  </select>
                  {r.date_kind === "date" ? (
                    <input
                      aria-label={`Row ${index + 1} date`}
                      id={`product-event-${r.row_id}`}
                      type="date"
                      value={r.date ?? ""}
                      onChange={(e) => {
                        updateRow(r.row_id, { date: e.target.value });
                      }}
                    />
                  ) : (
                    <input
                      aria-label={`Row ${index + 1} label`}
                      id={`product-event-${r.row_id}`}
                      placeholder="STRIKE or START:… END:… FREQ:1W"
                      value={r.label ?? ""}
                      onChange={(e) => {
                        updateRow(r.row_id, { label: e.target.value });
                      }}
                    />
                  )}
                  <textarea
                    aria-label={`Row ${index + 1} script`}
                    placeholder="event script, e.g. call pays MAX(spot() - STRIKE, 0.0)"
                    value={r.event}
                    onChange={(e) => {
                      updateRow(r.row_id, { event: e.target.value });
                    }}
                  />
                  <button
                    type="button"
                    {...css("danger")}
                    onClick={() => {
                      removeRow(r.row_id);
                    }}
                    aria-label={`Remove row ${index + 1}`}
                  >
                    ×
                  </button>
                </div>
              ))}
              <div {...css("toolbar")} {...inlineStyle({ marginTop: 12 })}>
                <button type="button" {...css("ghost")} onClick={addRow}>
                  + Add row
                </button>
                <button
                  type="button"
                  {...css("ghost")}
                  disabled={debugging}
                  onClick={() => {
                    void runDebug();
                  }}
                >
                  {debugging ? "Debugging…" : "Debug (DAL)"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void save();
                  }}
                >
                  {saving ? "Saving…" : "Save product"}
                </button>
                <button
                  type="button"
                  {...css("ghost")}
                  onClick={() => {
                    downloadBlob(
                      new Blob([JSON.stringify(definition(), null, 2)], {
                        type: "application/json",
                      }),
                      "product.json",
                    );
                  }}
                >
                  Export JSON
                </button>
              </div>
              <p {...css("muted")}>
                Saving creates a new product. Existing trades keep their original product.
              </p>
            </fieldset>

            <div {...css("panel")}>
              <h3 {...css("panel-title")}>DAL product debug</h3>
              <div {...css("field")}>
                <label htmlFor="debug-date">Debug as of</label>
                <input
                  id="debug-date"
                  type="date"
                  value={debugDate}
                  onChange={(e) => {
                    invalidateDebug(true);
                    setDebugDate(e.target.value);
                  }}
                />
                <small {...css("muted")}>
                  For the bundled examples use 2022-09-15. Clear for the engine date. This date only
                  affects debug.
                </small>
              </div>
              {debugStale && (
                <p role="status" {...css("warn")}>
                  Inputs changed. Debug again to see the current product.
                </p>
              )}
              {debug ? (
                <pre {...css("debug")}>{debug}</pre>
              ) : (
                !debugStale &&
                !debugging && (
                  <p {...css("muted")}>
                    Click <b>Debug (DAL)</b> to render the product through Product_New /
                    Product_Debug.
                  </p>
                )
              )}
              <details {...css("product-inputs")}>
                <summary>Preview input · {rows.length} rows</summary>
                <pre {...css("mono")}>{JSON.stringify(definition(), null, 2)}</pre>
              </details>
            </div>
          </div>

          <div {...css("panel")}>
            <div {...css("curve-lab-section-heading")}>
              <h3 {...css("panel-title")}>Saved products</h3>
              <button
                type="button"
                {...css("ghost")}
                disabled={saving}
                onClick={() =>
                  void refresh().catch((e: unknown) => {
                    setError(String(e));
                  })
                }
              >
                Refresh list
              </button>
            </div>
            {products.length === 0 ? (
              <p {...css("muted")}>No saved products yet. Build one above and click Save.</p>
            ) : (
              <div {...css("table-container")}>
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Description</th>
                      <th {...css("num")}># rows</th>
                      <th>Product ID</th>
                      <th></th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {products.map((p) => (
                      <tr key={p.id}>
                        <td>{p.name}</td>
                        <td {...css("muted")}>{p.description}</td>
                        <td {...css("num")}>{p.rows.length}</td>
                        <td {...css("mono")} title={p.id}>
                          {p.id.slice(0, 10)}
                        </td>
                        <td>
                          <button
                            type="button"
                            disabled={saving}
                            {...css("ghost")}
                            onClick={() => {
                              loadDefinition(p);
                            }}
                          >
                            Load
                          </button>
                        </td>
                        <td>
                          <button
                            type="button"
                            disabled={saving}
                            {...css("danger")}
                            onClick={() => {
                              void removeProduct(p.id);
                            }}
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

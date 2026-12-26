import { useEffect, useState } from "react";
import { api, type CurveBuildPage, type CurveLabBuildRun } from "../api/client";
import { curveLabErrorMessage } from "../curves/curveLabUtils";
import { css } from "../format";

interface Props {
  draftId?: string;
  current: CurveLabBuildRun | null;
}

function HistoryPage({ draftId, current }: Props) {
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors[cursors.length - 1];
  const [page, setPage] = useState<CurveBuildPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setError(null);
    setPage(null);
    void api
      .listCurveLabBuildRuns(draftId, cursor)
      .then((data) => {
        if (active) setPage(data);
      })
      .catch((reason: unknown) => {
        if (active) setError(curveLabErrorMessage(reason));
      });
    return () => {
      active = false;
    };
  }, [draftId, cursor]);
  const next = page?.next_cursor;
  if (error) return <p {...css("error")}>{error}</p>;
  if (!page) return <p role="status">Loading history…</p>;
  if (!page.items.length) return <p {...css("muted")}>No saved builds.</p>;
  return (
    <>
      <div {...css("table-container")}>
        <table aria-label="Saved builds">
          <thead>
            <tr>
              <th>Created</th>
              <th>Draft</th>
              <th>Revision</th>
              <th>State</th>
              <th>Run</th>
              <th>Comparison</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((item) => (
              <tr key={item.id}>
                <td>{new Date(item.created_at).toLocaleString()}</td>
                <td title={item.draft_id} {...css("mono")}>
                  {item.draft_id.slice(0, 10)}
                </td>
                <td>{item.draft_revision}</td>
                <td>{item.state}</td>
                <td>
                  <a
                    target="_blank"
                    rel="noreferrer"
                    href={`/curves/build-runs/${item.id}`}
                    title={item.id}
                  >
                    {item.id.slice(0, 10)} ↗
                  </a>
                </td>
                <td>
                  {item.id === current?.id ? (
                    "Selected"
                  ) : item.state === "SUCCEEDED" &&
                    current?.state === "SUCCEEDED" &&
                    item.draft_id === current.draft_id ? (
                    <a
                      target="_blank"
                      rel="noreferrer"
                      href={`/curves/build-runs/${current.id}?base=${item.id}`}
                    >
                      Use as baseline ↗
                    </a>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div {...css("evidence-actions")}>
        <button
          type="button"
          {...css("ghost")}
          disabled={!cursor}
          onClick={() => {
            setCursors(cursors.slice(0, -1));
          }}
        >
          Newer
        </button>
        <span>Page {cursors.length + 1}</span>
        <button
          type="button"
          {...css("ghost")}
          disabled={!next}
          onClick={() => {
            if (next) setCursors([...cursors, next]);
          }}
        >
          Older
        </button>
      </div>
    </>
  );
}

export default function BuildHistory({ draftId, current }: Props) {
  const [open, setOpen] = useState(!current);
  const [all, setAll] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const filter = all ? undefined : draftId;
  return (
    <section {...css("build-history")}>
      <div {...css("evidence-actions")}>
        <button
          type="button"
          {...css("ghost")}
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {open ? "Hide build history" : "Show build history"}
        </button>
        {open && draftId && (
          <label>
            <input
              type="checkbox"
              checked={all}
              onChange={(e) => {
                setAll(e.target.checked);
              }}
            />{" "}
            All drafts
          </label>
        )}
        {open && (
          <button
            type="button"
            {...css("ghost")}
            onClick={() => {
              setRefresh((v) => v + 1);
            }}
          >
            Refresh history
          </button>
        )}
      </div>
      {open && (
        <HistoryPage
          key={[filter, current?.id, current?.state, refresh].join("/")}
          draftId={filter}
          current={current}
        />
      )}
    </section>
  );
}

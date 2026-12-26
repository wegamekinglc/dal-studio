import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, type CurveLabBuildRun } from "../api/client";
import BuildEvidence from "../components/BuildEvidence";
import BuildHistory from "../components/BuildHistory";
import PageHeader from "../components/PageHeader";
import { curveLabErrorMessage } from "../curves/curveLabUtils";
import { css } from "../format";

async function fetchRun(id: string) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid build run ID.");
  const result = await api.getCurveLabBuildRun(id);
  if (result.id !== id) throw new Error("Unexpected build run ID.");
  return result;
}

function useSavedRun(id: string | null) {
  const [run, setRun] = useState<CurveLabBuildRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setRun(null);
    setError(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    function refresh(runId: string) {
      void fetchRun(runId)
        .then((data) => {
          if (!active) return;
          setRun(data);
          if (!["SUCCEEDED", "FAILED", "TIMED_OUT"].includes(data.state)) {
            timer = setTimeout(() => {
              refresh(runId);
            }, 500);
          }
        })
        .catch((reason: unknown) => {
          if (active) setError(curveLabErrorMessage(reason));
        });
    }
    if (id !== null) refresh(id);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id]);
  return { run: run?.id === id ? run : null, error };
}

function initialView(view: string | null) {
  return view === "zero" || view === "forward" ? view : "discount";
}

export default function BuildRun() {
  const { runId } = useParams();
  const [params] = useSearchParams();
  const { run, error } = useSavedRun(runId ?? "");
  const view = params.get("view");
  const baseId = params.get("base");
  const baseline = useSavedRun(baseId);
  return (
    <>
      <Link to="/curves" {...css("back-link")}>
        ← Curve Lab
      </Link>
      <PageHeader eyebrow="Curve Lab / Saved build" title="Build results" subtitle={runId} />
      {error ? (
        <div {...css("error")}>{error}</div>
      ) : !run ? (
        <p role="status">Loading saved build…</p>
      ) : (
        <>
          {run.error && <p {...css("error")}>{run.error.message}</p>}
          {baseline.error ? (
            <p {...css("error")}>Baseline unavailable · {baseline.error}</p>
          ) : (
            baseId && !baseline.run && <p role="status">Loading baseline…</p>
          )}
          <BuildHistory draftId={run.draft_id} current={run} />
          <BuildEvidence
            key={[run.id, params.get("component"), params.get("quote"), view].join("|")}
            initialComponent={params.get("component")}
            quoteId={params.get("quote")}
            initialView={initialView(view)}
            build={run}
            baseline={baseline.run}
          />
        </>
      )}
    </>
  );
}

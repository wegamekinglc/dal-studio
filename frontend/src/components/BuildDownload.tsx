import { useState } from "react";
import { api } from "../api/client";
import { downloadBlob } from "../download";
import { css } from "../format";

export default function BuildDownload({
  runId,
  kind,
  disabled,
}: {
  runId: string;
  kind: "quotes" | "nodes" | "fit" | "bundle";
  disabled?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function download() {
    setPending(true);
    setError(false);
    try {
      const data = await api.buildExport(runId, kind);
      downloadBlob(data, runId + (kind === "bundle" ? "-review.zip" : `-${kind}.csv`));
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <button
        type="button"
        {...css(kind !== "bundle" && "ghost")}
        disabled={pending || disabled}
        onClick={() => void download()}
      >
        {pending ? "Preparing…" : kind === "bundle" ? "Download review ZIP" : `Export ${kind} CSV`}
      </button>
      {error && (
        <span role="alert" {...css("error")}>
          Could not export {kind}. Check the saved run and retry.
        </span>
      )}
    </>
  );
}

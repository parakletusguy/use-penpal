"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { requestJson } from "@/lib/api-client";
import { needsCrossrefRefresh, publicationNoticeLabels, summarizePublicationStatus, type PublicationStatus } from "@/lib/publication-status";
import { sourcePath, type SavedSource } from "@/lib/workflow";

const checkTime = (value: string) => new Date(value).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });

export function PublicationStatusPanel({ projectId, source, onChecked }: {
  projectId: string;
  source: SavedSource;
  onChecked: (sourceId: string, status: PublicationStatus) => void;
}) {
  const { publicationStatus: status } = source;
  const { warning, label } = summarizePublicationStatus(status);
  const pending = useRef(false);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function check() {
    // Keep the trigger in the tab order while a refresh is pending.
    if (pending.current) return;
    pending.current = true;
    setChecking(true);
    setMessage("");
    setError("");
    try {
      const result = await requestJson<{ status: PublicationStatus; incomplete: boolean }>(
        "/api/projects/" + projectId + "/sources/" + source.id + "/publication-status",
        { method: "POST", headers: { "Content-Type": "application/json" } },
      );
      onChecked(source.id, result.status);
      setMessage(result.incomplete ? "One provider could not be checked. Any earlier results from that provider are still shown." : "Publication status checked.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not check publication status.");
    } finally {
      pending.current = false;
      setChecking(false);
    }
  }

  return <div className="source-location">
    <h3>Publication status</h3>
    <p className={warning ? "notice warning" : undefined} role="status">{label}</p>
    {status?.crossref?.notices.map(({ kind, doi, date, origin }) => {
      const notice = publicationNoticeLabels[kind];
      return <p key={JSON.stringify([kind, doi, date, origin])}>
        {doi ? <a className="inline-link" href={"https://doi.org/" + doi.split("/").map(encodeURIComponent).join("/")}
          target="_blank" rel="noreferrer">{notice}</a> : notice}
        {" · Crossref" + (origin === "retraction-watch" ? " / Retraction Watch" : origin === "publisher" ? " / publisher" : "")}
        {date && <> · <time dateTime={date}>{date}</time></>}
      </p>;
    })}
    {status?.openAlex?.retracted && <p>OpenAlex reports a retraction for this work.</p>}
    {needsCrossrefRefresh(status)
      ? <p>The earlier check may have missed some notices. Select Check publication status and review any notices before relying on this source.</p>
      : warning && <p>Check these updates before relying on this source.</p>}
    {status?.crossref && <p>Crossref checked {checkTime(status.crossref.checkedAt)}.</p>}
    {status?.openAlex && <p>OpenAlex checked {checkTime(status.openAlex.checkedAt)}.</p>}
    {source.doi || source.workId ? <button className="button secondary" type="button" aria-disabled={checking} onClick={() => void check()}>
      {checking ? "Checking…" : "Check publication status"}
    </button> : <p>No DOI or OpenAlex record is available for this source.</p>}
    {message && <p role="status">{message}</p>}
    {error && <p className="notice warning" role="alert">{error}</p>}
  </div>;
}

export function ClaimPublicationStatus({ projectId, sourceId, status }: {
  projectId: string; sourceId: string; status?: PublicationStatus;
}) {
  const { warning, label } = summarizePublicationStatus(status);
  return <p className={warning ? "notice warning" : undefined}>
    {warning ? "Cited source · " + label + ". Check whether it affects this claim." : "Cited source · " + label + "."}
    {" "}<Link className="inline-link" href={sourcePath(projectId, sourceId)}>Review source status</Link>
  </p>;
}

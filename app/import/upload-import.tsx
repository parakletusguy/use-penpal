"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { createUploadedManuscripts } from "@/app/import/actions";
import { isSupportedSource, uploadPrivateSource } from "@/app/manuscripts/upload-private-source";

export function UploadImport() {
  const router = useRouter();
  const [files, setFiles] = useState<File[]>([]);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function importFiles(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!files.length) return;
    if (files.some((file) => !isSupportedSource(file))) {
      setMessage("Only .docx files can be imported. Convert PDFs or .doc files to .docx first.");
      return;
    }

    setIsRunning(true);
    setMessage(null);
    setProgress("Creating manuscript records…");
    const created = await createUploadedManuscripts(files.map((file) => file.name), consentConfirmed);
    if (!created.ok) {
      setProgress(null);
      setMessage(created.message);
      setIsRunning(false);
      return;
    }

    const failed: string[] = [];
    for (const [index, manuscript] of created.manuscripts.entries()) {
      setProgress(`Uploading paper ${index + 1} of ${created.manuscripts.length}… Keep this page open.`);
      const error = await uploadPrivateSource(files[index], manuscript.id);
      if (error) failed.push(manuscript.fileName);
    }

    setProgress(null);
    setIsRunning(false);
    if (failed.length) {
      setMessage(`${created.manuscripts.length - failed.length} uploaded. Add the source again from each manuscript page for: ${failed.join(", ")}.`);
      return;
    }
    router.push("/manuscripts");
  }

  return (
    <form className="import-action upload-import" onSubmit={importFiles}>
      <label className="upload-button">
        <input
          accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          disabled={isRunning}
          multiple
          onChange={(event) => setFiles(Array.from(event.target.files ?? []))}
          type="file"
        />
        {files.length ? `${files.length} .docx file${files.length === 1 ? "" : "s"} selected` : "Choose .docx files"}
      </label>
      <label className="consent-check">
        <input checked={consentConfirmed} disabled={isRunning} onChange={(event) => setConsentConfirmed(event.target.checked)} type="checkbox" />
        I confirm that every author of these manuscripts has consented to AI-assisted editorial review.
      </label>
      <button className="button button-primary" disabled={isRunning || !files.length || !consentConfirmed} type="submit">
        {isRunning ? "Importing…" : "Import uploaded manuscripts"}
      </button>
      {progress ? <p className="form-message" role="status">{progress}</p> : null}
      {message ? <p className="form-message error" role="status">{message}</p> : null}
    </form>
  );
}

"use client";

import { ChangeEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { isSupportedSource, uploadPrivateSource } from "@/app/manuscripts/upload-private-source";

export function SourceUpload({ manuscriptId }: { manuscriptId: number }) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  async function uploadSource(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    if (!isSupportedSource(file)) {
      setMessage("Please choose the original .docx file for this manuscript.");
      return;
    }

    setIsUploading(true);
    setMessage(null);
    const error = await uploadPrivateSource(file, manuscriptId);
    setIsUploading(false);
    if (error) {
      setMessage(error);
      return;
    }

    setMessage("Private source copy ready for analysis.");
    router.refresh();
  }

  return (
    <label className={`upload-button ${isUploading ? "is-uploading" : ""}`}>
      <input accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" disabled={isUploading} onChange={uploadSource} type="file" />
      {isUploading ? "Uploading private copy…" : "Add private .docx copy"}
      {message ? <span role="status">{message}</span> : null}
    </label>
  );
}

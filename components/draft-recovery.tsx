import { useId, useState } from "react";
import type { Editor } from "@tiptap/core";
import { Download } from "lucide-react";
import { footnotePlainText } from "@/lib/workflow";
import { manuscriptTableAttrs, tablePlainText } from "@/lib/manuscript-table";

// Read the editor, even when the latest paste is too large for a saved revision.
// Tiptap already renders heading and citation labels, but tables are atomic nodes.
export function draftRecoveryText(editor: Editor) {
  return editor.getText({
    blockSeparator: "\n\n",
    textSerializers: {
      footnote: ({ node }) => footnotePlainText(String(node.attrs.note)),
      manuscriptTable: ({ node }) => {
        const table = manuscriptTableAttrs.safeParse(node.attrs);
        return table.success ? tablePlainText(table.data) : "[Table unavailable]";
      },
    },
  });
}

function downloadText(text: string) {
  const link = document.createElement("a");
  if (!("download" in link)) throw new Error("Download unavailable");
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  try {
    link.href = url;
    link.download = "penpal-draft-" + new Date().toISOString().replace(/[:.]/g, "-") + ".txt";
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

export function DraftRecovery({ editor, status, localStored, onReview }: {
  editor: Editor | null;
  status: "saved" | "changed" | "saving" | "offline" | "failed" | "conflict";
  localStored: boolean;
  onReview: () => void;
}) {
  const hint = useId();
  const [copyManually, setCopyManually] = useState(false);
  if (!editor || status === "saved" || (localStored && (status === "changed" || status === "saving"))) return null;

  function download() {
    if (!editor) return;
    try {
      downloadText(draftRecoveryText(editor));
      setCopyManually(false);
    } catch {
      setCopyManually(true);
    }
  }

  return <div className="notice warning">
    <div role="status" aria-atomic="true">
      {localStored
        ? "Your unsaved edits are kept in this tab. Keep it open until you save or copy them."
        : "Your latest edits are only in the editor. Keep this tab open and avoid reloading."}
      {status === "offline" && " PenPal will retry when you reconnect. If needed, choose Save draft."}
      {status === "conflict" && " Saving is paused. Review your text before opening the newer revision."}
    </div>
    <div className="chapter-actions">
      {status === "conflict" && <button className="button secondary" type="button" onClick={onReview}>Review unsaved text</button>}
      <button className="button secondary" type="button" onClick={download} aria-describedby={hint}>
        <Download size={17} aria-hidden="true" />Download draft text (.txt)
      </button>
    </div>
    <small id={hint}>This copy stays on your device. Formatting and citation links are omitted.</small>
    {copyManually && <>
      <p role="alert">The download couldn’t start. Copy your text below.</p>
      <label className="field">Draft text<textarea readOnly rows={6} value={draftRecoveryText(editor)} /></label>
    </>}
  </div>;
}

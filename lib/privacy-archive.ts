const retry = "PenPal couldn’t verify the ZIP. Prepare the export again before deleting anything.";
const connection = "The archive transfer stopped. Check your connection and prepare the export again.";

// Verify the delivered bytes before publishing an object URL. This catches a
// prematurely closed stream even when the response still has a 200 status.
export async function readPrivacyArchive(response: Response, projectId: string | null, signal: AbortSignal) {
  signal.throwIfAborted();
  const name = projectId ? `penpal-project-${projectId}.zip` : "penpal-account-data.zip";
  const expected = response.headers.get("X-PenPal-Archive-SHA256");
  if (response.redirected || response.status !== 200 || response.headers.has("Content-Range") ||
    response.headers.get("Content-Type") !== "application/zip" ||
    response.headers.get("Content-Disposition") !== `attachment; filename="${name}"` ||
    !expected || !/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error(retry);
  }
  const bytes = await response.arrayBuffer().catch(() => { throw new Error(connection); });
  signal.throwIfAborted();
  if (!crypto.subtle) throw new Error("Open PenPal over HTTPS in a browser that supports ZIP verification.");
  if (!bytes.byteLength) throw new Error(retry);
  const digest = await crypto.subtle.digest("SHA-256", bytes).catch(() => { throw new Error(retry); });
  signal.throwIfAborted();
  const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  if (actual !== expected) throw new Error(retry);
  return {
    name,
    archive: new Blob([bytes], { type: "application/zip" }),
    historyIncluded: response.headers.get("X-PenPal-Reassessment-History") === "included",
  };
}

export async function preparePrivacyArchive(projectId: string | null, signal: AbortSignal, send: typeof fetch = fetch) {
  const query = projectId ? "?" + new URLSearchParams({ project: projectId }) : "";
  // Allow the server's 60-second preparation window and time for the ZIP transfer.
  const timeout = AbortSignal.timeout(120_000);
  const deadline = AbortSignal.any([signal, timeout]);
  try {
    const response = await send("/api/account/data-export" + query, {
      cache: "no-store", redirect: "error", signal: deadline,
    }).catch(() => { throw new Error(connection); });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(typeof data?.error === "string" ? data.error : "The archive could not be prepared. Try again.");
    }
    return await readPrivacyArchive(response, projectId, deadline);
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted) throw new Error("The export took too long. Check your connection and prepare the ZIP again.");
    throw error;
  }
}

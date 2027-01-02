// Use Vercel's server-provided deployment name, never the incoming Host or sign-in URL.
// Identical drafts can run at different addresses with separate browser sessions.
export function benchmarkId(deployment: string | undefined) {
  const match = /^penpal-academic-benchmark-([a-z0-9]{9})-[a-z0-9-]+\.vercel\.app$/.exec(deployment ?? "");
  return match?.[1] ?? null;
}

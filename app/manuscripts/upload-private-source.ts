import { createClient } from "@/utils/supabase/client";

const WORD_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export function isSupportedSource(file: File) {
  return file.name.toLowerCase().endsWith(".docx") || file.type === WORD_MIME;
}

// Copies a .docx into the editor's private storage folder for this manuscript,
// then registers it so the manuscript becomes ready for review.
export async function uploadPrivateSource(file: File, manuscriptId: number): Promise<string | null> {
  const supabase = createClient();
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
  const editorId = typeof claimsData?.claims?.sub === "string" ? claimsData.claims.sub : null;
  if (claimsError || !editorId) return "Your session has expired. Please sign in again.";

  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const storagePath = `${editorId}/${manuscriptId}/original/${Date.now()}-${safeName}`;
  const { error: uploadError } = await supabase.storage
    .from("penpal-manuscripts")
    .upload(storagePath, file, { contentType: WORD_MIME, upsert: false });
  if (uploadError) return "The private copy could not be uploaded. Please try again.";

  const response = await fetch(`/api/manuscripts/${manuscriptId}/source`, {
    body: JSON.stringify({ contentType: WORD_MIME, fileName: file.name, storagePath }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    await supabase.storage.from("penpal-manuscripts").remove([storagePath]);
    return "The source copy was not registered. Please try again.";
  }

  return null;
}

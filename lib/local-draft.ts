import { localDraftSchema, type LocalDraft } from "./revision-model";

export const draftStoragePrefix = "penpal:draft:v1:";

export type DraftSession = {
  status: "empty" | "ready" | "unavailable";
  draft: LocalDraft | null;
  store: (draft: LocalDraft | null) => boolean;
};

export type UnsupportedDraft = { status: "unsupported"; raw: string; discard: () => boolean };

export function readLocalDraft(ownerId: string, projectId: string): DraftSession | UnsupportedDraft {
  const key = draftStoragePrefix + ownerId + ":" + projectId;
  let original: string | null;
  try {
    original = sessionStorage.getItem(key);
  } catch {
    // A blocked storage read must never become an unchecked write later.
    return { status: "unavailable", draft: null, store: () => false };
  }

  // Only replace the exact copy we opened, or the latest one we successfully wrote.
  function replace(next: string | null) {
    try {
      if (sessionStorage.getItem(key) !== original) return false;
      if (next === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, next);
      original = next;
      return true;
    } catch {
      return false;
    }
  }

  let draft: LocalDraft | null = null;
  if (original !== null) {
    try {
      const parsed = localDraftSchema.safeParse(JSON.parse(original));
      if (parsed.success) draft = parsed.data;
    } catch {
      // Keep malformed JSON just as carefully as a draft from a newer editor.
    }
    if (!draft) return { status: "unsupported", raw: original, discard: () => replace(null) };
  }
  return { status: draft ? "ready" : "empty", draft, store: value => replace(value ? JSON.stringify(value) : null) };
}

export function clearLocalDrafts() {
  clearDraftsWithPrefix(draftStoragePrefix);
}

export function clearOwnerDrafts(ownerId: string) {
  clearDraftsWithPrefix(draftStoragePrefix + ownerId + ":");
}

function clearDraftsWithPrefix(prefix: string) {
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch {
    // Sign-out still works when browser storage is disabled.
  }
}

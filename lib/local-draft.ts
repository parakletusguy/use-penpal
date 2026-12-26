import { localDraftSchema, type LocalDraft } from "./revision-model";

export const draftStoragePrefix = "penpal:draft:v1:";

export function readLocalDraft(key: string) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const draft = localDraftSchema.safeParse(JSON.parse(raw));
    return draft.success ? draft.data : null;
  } catch {
    return null;
  }
}

export function storeLocalDraft(key: string, value: LocalDraft | null) {
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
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

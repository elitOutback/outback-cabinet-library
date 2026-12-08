/**
 * Team access list. Anyone signed in may browse and insert.
 * Only people on this list may save a cabinet into the library.
 */

export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function parseAllowlistEnv(raw) {
  if (!raw) return [];
  return raw
    .split(/[,;\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      if (part.includes("@")) return { email: normalizeEmail(part), onshapeUserId: null };
      return { email: null, onshapeUserId: part };
    });
}

export function isApproved(user, rows, envList = []) {
  const email = normalizeEmail(user?.email);
  const userId = user?.onshapeUserId || user?.id || "";
  const all = [...(rows || []), ...envList];
  return all.some((row) => {
    if (row.onshapeUserId && userId && row.onshapeUserId === userId) return true;
    if (row.onshape_user_id && userId && row.onshape_user_id === userId) return true;
    const rowEmail = normalizeEmail(row.email);
    return Boolean(email && rowEmail && email === rowEmail);
  });
}

/**
 * Presets are written only into the presets document (one setting).
 * A request that names a different document is refused before any write.
 */
export function assertSaveTarget({ documentId, presetsDocumentId }) {
  if (!documentId || documentId === presetsDocumentId) return { ok: true };
  return {
    ok: false,
    error: "Presets are saved into the presets document. This save was aimed at a different document.",
  };
}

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
 * Test-channel saves may only land in a library tab whose name starts
 * with TEST, so a test panel cannot overwrite a live category mid-job.
 */
export function assertSaveTarget({ channel, categoryName }) {
  if (channel !== "test") return { ok: true };
  const name = String(categoryName || "");
  if (/^TEST(\b|[\s_/-])/i.test(name)) return { ok: true };
  return {
    ok: false,
    error:
      "The test panel can only save into a library tab whose name starts with TEST. Create a tab such as \"TEST Kitchen Base\" or use the live panel.",
  };
}

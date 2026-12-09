function headers(serviceKey, prefer) {
  return {
    apikey: serviceKey,
    authorization: `Bearer ${serviceKey}`,
    "content-type": "application/json",
    ...(prefer ? { prefer } : {}),
  };
}

// Columns the database makes up itself (GENERATED ALWAYS AS IDENTITY, from supabase/migrations). PostgREST rejects a write that sets one
// (428C9 "column \"id\" can only be updated to DEFAULT"), so they are never sent in a POST / PATCH body; a PATCH still finds its row by the URL
// filter (?id=eq.N). test/db-identity.test.mjs checks this list against the migrations.
export const IDENTITY_COLUMNS = Object.freeze({
  preset_packs: ["id"],
  preset_events: ["id"],
  save_allowlist: ["id"],
});

export function writableBody(path, body) {
  const table = String(path).split("?")[0];
  const drop = IDENTITY_COLUMNS[table];
  if (!drop || body == null || typeof body !== "object") return body;
  const strip = (row) => {
    if (row == null || typeof row !== "object") return row;
    const out = { ...row };
    for (const column of drop) delete out[column];
    return out;
  };
  return Array.isArray(body) ? body.map(strip) : strip(body);
}

async function rest(db, path, { method = "GET", body, prefer } = {}) {
  if (method === "POST" || method === "PATCH") body = writableBody(path, body);
  const response = await db.fetch(`${db.url}/rest/v1/${path}`, {
    method,
    headers: headers(db.serviceKey, prefer),
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Database ${method} failed (${response.status}). ${text.slice(0, 280)}`);
  }
  if (!text) return null;
  return JSON.parse(text);
}

export function createDb({ url, serviceKey, fetchImpl }) {
  const db = { url: url.replace(/\/$/, ""), serviceKey, fetch: fetchImpl };
  return {
    async saveState(state, returnTo, server) {
      await rest(db, "oauth_states", {
        method: "POST",
        prefer: "return=minimal",
        body: { state, return_to: returnTo, server },
      });
    },
    async consumeState(state) {
      const rows = await rest(db, `oauth_states?state=eq.${encodeURIComponent(state)}&select=state,return_to,server,created_at`);
      const row = rows?.[0];
      if (!row) return null;
      await rest(db, `oauth_states?state=eq.${encodeURIComponent(state)}`, { method: "DELETE", prefer: "return=minimal" });
      return row;
    },
    async insertSession(row) {
      const rows = await rest(db, "app_sessions", {
        method: "POST",
        prefer: "return=representation",
        body: row,
      });
      return rows?.[0] || null;
    },
    async sessionByHash(tokenHash) {
      const rows = await rest(
        db,
        `app_sessions?token_hash=eq.${encodeURIComponent(tokenHash)}&select=*`,
      );
      return rows?.[0] || null;
    },
    async updateSession(id, patch) {
      const rows = await rest(db, `app_sessions?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        prefer: "return=representation",
        body: patch,
      });
      return rows?.[0] || null;
    },
    async deleteSession(id) {
      await rest(db, `app_sessions?id=eq.${encodeURIComponent(id)}`, {
        method: "DELETE",
        prefer: "return=minimal",
      });
    },
    async allowlist() {
      return (await rest(db, "save_allowlist?select=email,onshape_user_id,note")) || [];
    },
    async cacheGet(cacheKey) {
      const rows = await rest(
        db,
        `library_cache?cache_key=eq.${encodeURIComponent(cacheKey)}&select=cache_key,microversion,payload,updated_at`,
      );
      return rows?.[0] || null;
    },
    async cachePut(cacheKey, microversion, payload) {
      await rest(db, "library_cache?on_conflict=cache_key", {
        method: "POST",
        prefer: "resolution=merge-duplicates,return=minimal",
        body: {
          cache_key: cacheKey,
          microversion,
          payload,
          updated_at: new Date().toISOString(),
        },
      });
    },
    async cacheDelete(cacheKey) {
      await rest(db, `library_cache?cache_key=eq.${encodeURIComponent(cacheKey)}`, {
        method: "DELETE",
        prefer: "return=minimal",
      });
    },
    async thumbnailGet(cacheKey) {
      const rows = await rest(
        db,
        `thumbnail_cache?cache_key=eq.${encodeURIComponent(cacheKey)}&select=cache_key,microversion,content_type,content_base64`,
      );
      return rows?.[0] || null;
    },
    async thumbnailPut(row) {
      await rest(db, "thumbnail_cache?on_conflict=cache_key", {
        method: "POST",
        prefer: "resolution=merge-duplicates,return=minimal",
        body: { ...row, updated_at: new Date().toISOString() },
      });
    },
    async touchHeartbeat() {
      await rest(db, "heartbeat?on_conflict=id", {
        method: "POST",
        prefer: "resolution=merge-duplicates,return=minimal",
        body: { id: 1, pinged_at: new Date().toISOString() },
      });
    },
    async presetList() {
      return (await rest(db, "presets?select=*&order=created_at.asc")) || [];
    },
    async presetGet(idOrShortId) {
      const key = encodeURIComponent(idOrShortId);
      const rows = await rest(db, `presets?or=(id.eq.${key},short_id.eq.${key})&select=*&limit=1`);
      return rows?.[0] || null;
    },
    async presetUpsert(row) {
      const rows = await rest(db, "presets?on_conflict=short_id", {
        method: "POST",
        prefer: "resolution=merge-duplicates,return=representation",
        body: { ...row, updated_at: new Date().toISOString() },
      });
      return rows?.[0] || null;
    },
    async packForTools(toolsVersionId, stdVersion, packSize) {
      const rows = await rest(
        db,
        `preset_packs?tools_version_id=eq.${encodeURIComponent(toolsVersionId)}&std_version=eq.${Number(stdVersion)}&preset_count=lt.${Number(packSize)}&order=preset_count.asc&limit=1`,
      );
      return rows?.[0] || null;
    },
    async packUpdate(row) {
      if (row.id) {
        const rows = await rest(db, `preset_packs?id=eq.${encodeURIComponent(row.id)}`, {
          method: "PATCH",
          prefer: "return=representation",
          body: { ...row, updated_at: new Date().toISOString() },
        });
        return rows?.[0] || null;
      }
      const rows = await rest(db, "preset_packs", {
        method: "POST",
        prefer: "return=representation",
        body: row,
      });
      return rows?.[0] || null;
    },
    async packGet(id) {
      const rows = await rest(db, `preset_packs?id=eq.${encodeURIComponent(id)}&select=*&limit=1`);
      return rows?.[0] || null;
    },
    async packCount() {
      const rows = await rest(db, "preset_packs?select=id");
      return rows?.length || 0;
    },
    async presetsInPack(packId) {
      return (await rest(db, `presets?pack_id=eq.${encodeURIComponent(packId)}&select=*&order=created_at.asc`)) || [];
    },
    async eventAdd(row) {
      await rest(db, "preset_events", {
        method: "POST",
        prefer: "return=minimal",
        body: row,
      });
    },
  };
}

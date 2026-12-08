export function createMemoryDb() {
  const states = new Map();
  const sessions = new Map();
  const cache = new Map();
  const presets = new Map();
  const packs = new Map();
  const events = [];
  let heartbeats = 0;
  let packSeq = 1;

  return {
    heartbeats: () => heartbeats,
    presets: () => [...presets.values()],
    packs: () => [...packs.values()],
    events: () => events,
    async saveState(state, returnTo, server) {
      states.set(state, { state, return_to: returnTo, server, created_at: new Date().toISOString() });
    },
    async consumeState(state) {
      const row = states.get(state) || null;
      states.delete(state);
      return row;
    },
    async insertSession(row) {
      const stored = { ...row, id: crypto.randomUUID() };
      sessions.set(stored.id, stored);
      return stored;
    },
    async sessionByHash(tokenHash) {
      return [...sessions.values()].find((row) => row.token_hash === tokenHash) || null;
    },
    async updateSession(id, patch) {
      const row = sessions.get(id);
      if (!row) return null;
      Object.assign(row, patch);
      return row;
    },
    async deleteSession(id) {
      sessions.delete(id);
    },
    async allowlist() {
      return [];
    },
    async cacheGet(cacheKey) {
      return cache.get(cacheKey) || null;
    },
    async cachePut(cacheKey, microversion, payload) {
      cache.set(cacheKey, { cache_key: cacheKey, microversion, payload, updated_at: new Date().toISOString() });
    },
    async cacheDelete(cacheKey) {
      cache.delete(cacheKey);
    },
    async thumbnailGet() {
      return null;
    },
    async thumbnailPut() {},
    async touchHeartbeat() {
      heartbeats += 1;
    },
    async presetList() {
      return [...presets.values()].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    },
    async presetGet(idOrShortId) {
      return [...presets.values()].find((row) => row.id === idOrShortId || row.short_id === idOrShortId) || null;
    },
    async presetUpsert(row) {
      const existing = [...presets.values()].find((item) => item.short_id === row.short_id || (row.id && item.id === row.id));
      const stored = {
        ...(existing || {}),
        ...row,
        id: existing?.id || row.id || crypto.randomUUID(),
        created_at: existing?.created_at || row.created_at || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      presets.set(stored.id, stored);
      return stored;
    },
    async packForTools(toolsVersionId, stdVersion, packSize) {
      return [...packs.values()]
        .filter((pack) => pack.tools_version_id === toolsVersionId && pack.std_version === stdVersion && pack.preset_count < packSize)
        .sort((a, b) => a.preset_count - b.preset_count)[0] || null;
    },
    async packUpdate(row) {
      if (row.id && packs.has(row.id)) {
        const stored = { ...packs.get(row.id), ...row, updated_at: new Date().toISOString() };
        packs.set(stored.id, stored);
        return stored;
      }
      const stored = {
        ...row,
        id: row.id || packSeq++,
        preset_count: row.preset_count || 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      packs.set(stored.id, stored);
      return stored;
    },
    async packGet(id) {
      return packs.get(id) || null;
    },
    async packCount() {
      return packs.size;
    },
    async presetsInPack(packId) {
      return [...presets.values()].filter((row) => row.pack_id === packId);
    },
    async eventAdd(row) {
      events.push({ ...row, id: events.length + 1, at: new Date().toISOString() });
    },
  };
}

export function createMemoryDb() {
  const states = new Map();
  const sessions = new Map();
  const cache = new Map();
  let heartbeats = 0;
  return {
    heartbeats: () => heartbeats,
    async saveState(state, returnTo, server) {
      states.set(state, {
        state,
        return_to: returnTo,
        server,
        created_at: new Date().toISOString(),
      });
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
  };
}

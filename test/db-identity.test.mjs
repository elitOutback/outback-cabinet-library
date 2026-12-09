// Dec 9 2026: Eli's first real save failed with PostgREST 428C9 ("column \"id\" can only be updated to DEFAULT"): the pack PATCH sent the
// row's own id, an identity column. These tests fail if any write the backend makes (through the real db.mjs) carries an identity column.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { IDENTITY_COLUMNS, createDb } from "../supabase/functions/_shared/db.mjs";
import { createMemoryDb } from "./memory-db.mjs";
import { IDS, call, seedPack, shopSession, sourceBody, warmTools } from "./preset-harness.mjs";

function identityFromMigrations() {
  const dir = new URL("../supabase/migrations/", import.meta.url);
  const out = {};
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".sql")).sort()) {
    const sql = readFileSync(new URL(file, dir), "utf8");
    const tables = [...sql.matchAll(/create table if not exists (\w+)\s*\(([\s\S]*?)\n\);/g)];
    for (const [, table, body] of tables) {
      for (const [, column] of body.matchAll(/^\s*(\w+)\s+[^,\n]*generated always as identity/gim)) (out[table] ||= []).push(column);
    }
  }
  return out;
}

function recordingDb() {
  const writes = [];
  const fetchImpl = async (url, init) => {
    const path = String(url).replace(/^.*\/rest\/v1\//, "");
    if (init.method === "POST" || init.method === "PATCH") writes.push({ method: init.method, path, body: init.body == null ? null : JSON.parse(init.body) });
    const empty = init.method === "GET" ? "[]" : (String(init.headers.prefer || "").includes("return=representation") ? JSON.stringify([init.body ? JSON.parse(init.body) : {}]) : "");
    return new Response(empty, { status: 200 });
  };
  return { db: createDb({ url: "https://example.supabase.co", serviceKey: "test-key", fetchImpl }), writes };
}

function offending(writes) {
  const bad = [];
  for (const write of writes) {
    const table = write.path.split("?")[0];
    for (const column of IDENTITY_COLUMNS[table] || []) {
      for (const row of [].concat(write.body || [])) if (row && Object.hasOwn(row, column)) bad.push(`${write.method} ${write.path} sets ${column}`);
    }
  }
  return bad;
}

test("the identity column list in db.mjs matches the migrations", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(IDENTITY_COLUMNS)), identityFromMigrations());
});

test("db.mjs never sends an identity column, and a pack PATCH still finds its row by id", async () => {
  const { db, writes } = recordingDb();
  await db.packUpdate({ id: 7, document_id: "d", preset_count: 2, created_at: "2026-12-08T00:00:00Z" });
  await db.packUpdate({ document_id: "d", preset_count: 0 });
  await db.eventAdd({ id: 3, kind: "save", status: "ready" });
  await db.presetUpsert({ id: "11111111-1111-1111-1111-111111111111", short_id: "abc", name: "Steps" });
  await db.cachePut("k", "mv", {});
  await db.thumbnailPut({ cache_key: "k", microversion: "mv", content_type: "image/svg+xml", content_base64: "" });
  await db.touchHeartbeat();
  assert.deepEqual(offending(writes), []);
  const patch = writes.find((write) => write.method === "PATCH" && write.path.startsWith("preset_packs"));
  assert.equal(patch.path, "preset_packs?id=eq.7");
  assert.equal(patch.body.preset_count, 2);
  assert.equal(writes.find((write) => write.path === "presets?on_conflict=short_id").body.id, "11111111-1111-1111-1111-111111111111", "presets.id is a uuid with a default, not an identity: kept");
});

// every write the save path makes (memory db for the logic, each write also sent through the real db.mjs to see the request body)
function mirroredMemoryDb() {
  const memory = createMemoryDb();
  const { db: real, writes } = recordingDb();
  const mirror = ["packUpdate", "eventAdd", "presetUpsert", "cachePut", "thumbnailPut", "touchHeartbeat", "saveState", "insertSession", "updateSession"];
  const wrapped = { ...memory };
  for (const name of Object.keys(memory)) if (typeof memory[name] === "function") wrapped[name] = memory[name].bind(memory);
  for (const name of mirror) {
    if (typeof memory[name] !== "function") continue;
    wrapped[name] = async (...args) => {
      const copy = JSON.parse(JSON.stringify(args));
      const result = await memory[name](...args);
      await real[name](...copy);
      return result;
    };
  }
  return { db: wrapped, writes };
}

for (const [label, count] of [["into an existing pack (PATCH of the pack row)", 1], ["into a full pack (a new pack row)", 5]]) {
  test(`save ${label}: no write carries an identity column`, async () => {
    const featuresDoc = JSON.parse(readFileSync(new URL("./fixtures/presets/r55one_ps2_15cabinets_features.json", import.meta.url), "utf8"));
    const groups = JSON.parse(readFileSync(new URL("./fixtures/presets/r55one_ps2_15cabinets_groups.json", import.meta.url), "utf8"));
    const { db, writes } = mirroredMemoryDb();
    const session = await shopSession({ db, features: { features: featuresDoc.features, featureStates: {}, sourceMicroversion: "999999999999999999999999" } });
    await warmTools(session.db);
    await seedPack(session.db, { count });
    writes.length = 0;
    const result = await call(session, "/preset/save", { body: sourceBody([groups.cabinets[0].id]) });
    assert.equal(result.status, 200, result.payload.error);
    assert.ok(writes.some((write) => write.path.startsWith("preset_packs")), "the save wrote the pack row");
    assert.ok(writes.some((write) => write.path.startsWith("preset_events")), "the save wrote an event");
    assert.deepEqual(offending(writes), []);
    assert.ok(IDS.presets);
  });
}

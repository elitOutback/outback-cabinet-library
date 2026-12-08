import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

const removed = [
  "supabase/functions/_shared/feature-copy.mjs",
  "supabase/functions/_shared/namespaces.mjs",
  "supabase/functions/_shared/tools-version.mjs",
  "supabase/functions/_shared/overrides.mjs",
  "supabase/functions/_shared/connectors.mjs",
  "supabase/functions/_shared/sketch-placement.mjs",
  "supabase/functions/_shared/cabinet-graph.mjs",
  "supabase/functions/_shared/assembly-plan.mjs",
  "supabase/functions/_shared/query-codec.mjs",
  "scripts/migrate-front-center.mjs",
  "test/cabinet.test.mjs",
  "test/connectors.test.mjs",
  "test/migrate.test.mjs",
  "test/placement.test.mjs",
  "test/thumbnail-view.test.mjs",
  "test/assembly-round.test.mjs",
  "test/fewer-calls.test.mjs",
  "test/tools-version.test.mjs",
  "test/library-routes.test.mjs",
];

test("old insert, assembly, and copy modules are gone", () => {
  for (const path of removed) assert.equal(existsSync(new URL(`../${path}`, import.meta.url)), false, path);
});

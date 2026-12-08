import assert from "node:assert/strict";
import test from "node:test";
import { call, shopSession } from "./preset-harness.mjs";

test("the library is the preset rows and the first load does not call Onshape", async () => {
  const session = await shopSession();
  await session.db.presetUpsert({
    short_id: "shelf001",
    name: "Shelf",
    category: "Kitchen",
    folder_path: ["Trailer", "Main"],
    feature_type: "presetShelf",
    namespace: "dns",
    manifest: { sizeLabel: "36 in × 24 in × 30 in", parameters: [{ id: "room" }], rooms: ["Main"] },
    code: "code",
    source: [],
    source_ref: {},
    group_notes: ["Shares 1 sketch with another cabinet; the preset draws its own copy."],
    tools_version_id: "111111111111111111111111",
    thumbnail_svg: "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>",
    default_values: {},
    status: "ready",
  });
  const result = await call(session, "/library", { method: "GET" });
  assert.equal(result.status, 200);
  assert.equal(result.payload.calls, 0);
  assert.equal(result.calls.length, 0);
  assert.equal(result.payload.categories.length, 1);
  assert.deepEqual(result.payload.categories[0].folderPath, ["Trailer", "Main"]);
  assert.equal(result.payload.categories[0].cabinets[0].name, "Shelf");
  assert.equal(result.payload.categories[0].cabinets[0].sizeLabel, "36 in × 24 in × 30 in");
  assert.match(result.payload.categories[0].cabinets[0].thumbnailSvg, /^<svg/);
  const again = await call(session, "/library", { method: "GET" });
  assert.equal(again.payload.calls, 0);
});

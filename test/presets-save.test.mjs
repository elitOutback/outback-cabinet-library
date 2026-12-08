import assert from "node:assert/strict";
import test from "node:test";
import { IDS, call, seedPack, shapeFeature, shopSession, sourceBody, toolNamespace, warmTools } from "./preset-harness.mjs";

function studio(features, featureStates = {}) {
  return { features, featureStates, sourceMicroversion: "999999999999999999999999" };
}

function order(calls) {
  return calls.map((item) => `${item.method} ${item.path.replace(/\?.*$/, "")}`);
}

test("one cabinet into an existing pack is four calls in order", async () => {
  const session = await shopSession({ features: studio([shapeFeature()]) });
  await warmTools(session.db);
  await seedPack(session.db, { count: 1 });
  const result = await call(session, "/preset/save", { body: sourceBody(["Fshape_0"], { names: { Fshape_0: "Steps" } }) });
  assert.equal(result.status, 200, result.payload.error);
  assert.equal(result.payload.calls, 4);
  const paths = order(result.calls);
  assert.match(paths[0], /^GET \/api\/v10\/partstudios\/.*\/features$/);
  assert.match(paths[1], /^POST \/api\/v10\/featurestudios\/.*\/e\//);
  assert.match(paths[2], /^POST \/api\/v10\/documents\/.*\/versions$/);
  assert.match(paths[3], /^GET \/api\/v10\/documents\/.*\/elements$/);
  assert.equal(result.payload.presets[0].name, "Steps");
  assert.equal(result.payload.status, "ready");
  const row = session.db.presets().find((item) => item.name === "Steps");
  assert.equal(row.namespace.includes(`::e${IDS.packElement}::`), true);
  assert.match(row.thumbnail_svg, /^<svg/);
});

test("a full pack costs one extra call to open the next tab", async () => {
  const session = await shopSession({ features: studio([shapeFeature()]) });
  await warmTools(session.db);
  await seedPack(session.db, { count: 5 });
  const result = await call(session, "/preset/save", { body: sourceBody(["Fshape_0"]) });
  assert.equal(result.payload.calls, 5, result.payload.error);
  assert.equal(result.calls.filter((item) => item.method === "POST" && item.path.includes("/featurestudios/") && !item.path.includes("/e/")).length, 1);
});

test("three cabinets from one Part Studio are still four calls", async () => {
  const features = [0, 1, 2].map((index) => shapeFeature({
    id: `Fshape_${index}`,
    name: `Cab ${index}`,
    cabinetName: `Cab ${index}`,
  }));
  const session = await shopSession({ features: studio(features) });
  await warmTools(session.db);
  await seedPack(session.db, { count: 0 });
  const result = await call(session, "/preset/save", { body: sourceBody(features.map((feature) => feature.featureId)) });
  assert.equal(result.status, 200, result.payload.error);
  assert.equal(result.payload.calls, 4);
  assert.equal(result.payload.presets.length, 3);
  assert.equal(result.calls.filter((item) => item.path.includes("/partstudios/")).length, 1);
});

test("a red feature is left out and does not add a call", async () => {
  const good = shapeFeature();
  const red = {
    featureId: "Fred_1",
    name: "Broken frame",
    featureType: "cabinetFaceFrame",
    namespace: toolNamespace(IDS.frameTab),
    parameters: [{ parameterId: "shape", btType: "BTMParameterQueryList-148", queries: [{ featureId: "Fshape_0" }] }],
  };
  const session = await shopSession({
    features: studio([good, red], { Fred_1: { featureStatus: "ERROR" } }),
  });
  await warmTools(session.db);
  await seedPack(session.db);
  const result = await call(session, "/preset/save", { body: sourceBody(["Fshape_0"]) });
  assert.equal(result.payload.calls, 4);
  assert.equal(result.calls.some((item) => item.path.includes("featurestatus") || item.path.includes("/featurescript")), false);
  const row = session.db.presets()[0];
  assert.equal(row.code.includes("Fred_1"), false);
});

test("a PROBLEM note writes nothing after the one read", async () => {
  const feature = shapeFeature({
    parameters: [{ parameterId: "note", btType: "BTMParameterString-149", value: "PROBLEM The door sketch is open." }],
  });
  const session = await shopSession({ features: studio([feature]) });
  await warmTools(session.db);
  await seedPack(session.db);
  const result = await call(session, "/preset/save", { body: sourceBody(["Fshape_0"]) });
  assert.equal(result.status, 400);
  assert.equal(result.payload.calls, 1);
  assert.match(result.payload.error, /PROBLEM The door sketch is open/);
  assert.match(result.payload.error, /Nothing was written/);
  assert.equal(session.db.presets().length, 0);
});

test("a failed version is saved as needs-version and publish finishes in two calls", async () => {
  const session = await shopSession({ features: studio([shapeFeature()]), failVersion: true });
  await warmTools(session.db);
  await seedPack(session.db);
  const saved = await call(session, "/preset/save", { body: sourceBody(["Fshape_0"]) });
  assert.equal(saved.payload.status, "needs-version", saved.payload.error);
  assert.match(saved.payload.message, /Press Publish/);
  assert.equal(session.db.presets()[0].status, "needs-version");
  session.state.failVersion = false;
  const published = await call(session, "/preset/publish");
  assert.equal(published.payload.calls, 2, published.payload.error || published.payload.message);
  assert.match(order(published.calls)[0], /^POST \/api\/v10\/documents\/.*\/versions$/);
  assert.match(order(published.calls)[1], /^GET \/api\/v10\/documents\/.*\/elements$/);
  assert.equal(session.db.presets()[0].status, "ready");
  assert.ok(session.db.presets()[0].namespace);
});

test("a cold tools cache adds at most the version list and its tabs", async () => {
  const session = await shopSession({ features: studio([shapeFeature()]) });
  await seedPack(session.db);
  const result = await call(session, "/preset/save", { body: sourceBody(["Fshape_0"]) });
  assert.equal(result.status, 200, result.payload.error);
  assert.equal(result.payload.calls, 6);
  const kinds = order(result.calls);
  assert.match(kinds[0], /\/features$/);
  assert.match(kinds[1], /\/versions$/);
  assert.match(kinds[2], /\/elements$/);
  const again = await call(session, "/preset/save", { body: sourceBody(["Fshape_0"], { names: { Fshape_0: "Steps again" } }) });
  assert.equal(again.payload.calls, 4);
});

test("a source tool tab with no same-name tab stops after the read", async () => {
  const session = await shopSession({ features: studio([shapeFeature()]) });
  await warmTools(session.db, { elements: [{ id: IDS.shapeTab, name: "01 Job Settings", microversionId: IDS.mv }] });
  await seedPack(session.db);
  const result = await call(session, "/preset/save", { body: sourceBody(["Fshape_0"]) });
  assert.equal(result.status, 400);
  assert.equal(result.payload.calls, 1);
  assert.match(result.payload.error, /no tab named "02 Cabinet Shape"/);
  assert.match(result.payload.error, /Nothing was written/);
  assert.equal(session.db.presets().length, 0);
});

test("loading the cabinet list is the features read, and the same microversion is free", async () => {
  const session = await shopSession({ features: studio([shapeFeature({ cabinetName: "Steps" })]) });
  await warmTools(session.db);
  const listed = await call(session, "/preset/save", { body: sourceBody([]) });
  assert.equal(listed.payload.calls, 1);
  assert.match(listed.payload.cabinets[0].label, /Cab 1 — Steps/);
  const again = await call(session, "/preset/save", {
    body: sourceBody(["Fshape_0"], { sourceMicroversion: listed.payload.sourceMicroversion }),
  });
  assert.equal(again.status, 200, again.payload.error);
  assert.equal(again.calls.filter((item) => item.path.includes("/partstudios/")).length, 0);
});

test("a write that Onshape refuses changes nothing", async () => {
  const session = await shopSession({ features: studio([shapeFeature()]), failWrite: true });
  await warmTools(session.db);
  await seedPack(session.db);
  const result = await call(session, "/preset/save", { body: sourceBody(["Fshape_0"]) });
  assert.equal(result.status, 502);
  assert.match(result.payload.error, /didn't take the code/);
  assert.match(result.payload.error, /skew/);
  assert.match(result.payload.error, /Nothing changed/);
  assert.equal(session.db.presets().length, 0);
});

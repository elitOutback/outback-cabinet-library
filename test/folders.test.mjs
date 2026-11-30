import test from "node:test";
import assert from "node:assert/strict";
import { folderTree, resolveBrowse, tabsUnder } from "../frontend/js/folders.js";

const cats = [
  { elementId: "a", name: "Part Studio 1", folderPath: ["Trailer", "Main"], cabinetCount: 2 },
  { elementId: "b", name: "Storage Console", folderPath: ["Trailer", "Gooseneck"], cabinetCount: 1 },
  { elementId: "c", name: "Multiple Cabinets", folderPath: ["Coach", "Cab Over"], cabinetCount: 0 },
  { elementId: "d", name: "Loose tab", folderPath: [], cabinetCount: 3 },
];

test("first dropdown is the top folders, a new one shows under each picked folder", () => {
  const tree = folderTree(cats);
  let view = resolveBrowse(tree, []);
  assert.equal(view.levels.length, 1);
  assert.deepEqual(view.levels[0].choices.map((c) => c.label), ["📁 Trailer", "📁 Coach", "Loose tab (3)"]);
  assert.equal(view.tab, null, "nothing shown until something is picked");

  view = resolveBrowse(tree, ["f:Trailer"]);
  assert.equal(view.levels.length, 2);
  assert.deepEqual(view.levels[1].choices.map((c) => c.label), ["📁 Main", "📁 Gooseneck"]);
  assert.equal(view.tab, null);
  assert.deepEqual(tabsUnder(view.folder).map((t) => t.elementId), ["a", "b"]);

  view = resolveBrowse(tree, ["f:Trailer", "f:Gooseneck"]);
  assert.equal(view.levels.length, 3, "Gooseneck has one tab, opened by itself");
  assert.equal(view.tab.elementId, "b");
  assert.deepEqual(view.picks, ["f:Trailer", "f:Gooseneck", "t:b"]);

  view = resolveBrowse(tree, ["f:Gone", "f:Gooseneck"]);
  assert.equal(view.tab, null);
  assert.deepEqual(view.picks, []);

  assert.equal(resolveBrowse(tree, ["t:d"]).tab.elementId, "d");
});

test("a library with no folders is one dropdown of tabs", () => {
  const view = resolveBrowse(folderTree([{ elementId: "x", name: "Base", cabinetCount: 1 }, { elementId: "y", name: "Wall", cabinetCount: 0 }]), []);
  assert.equal(view.levels.length, 1);
  assert.deepEqual(view.levels[0].choices.map((c) => c.value), ["t:x", "t:y"]);
});

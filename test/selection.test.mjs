import assert from "node:assert/strict";
import test from "node:test";
import { extractSelection } from "../frontend/js/selection.js";

test("Onshape SELECTION messages give the picked vertex; an empty one clears it", () => {
  const picked = extractSelection({
    messageName: "SELECTION",
    selections: [{ selectionType: "ENTITY", selectionId: "JHO", entityType: "VERTEX" }],
  });
  assert.equal(picked.id, "JHO");
  assert.equal(picked.entityType, "VERTEX");
  assert.equal(extractSelection({ messageName: "SELECTION", selections: [] }), "cleared");
  assert.equal(extractSelection({ messageName: "requestSelection", status: "PENDING", selections: [] }), null);
});

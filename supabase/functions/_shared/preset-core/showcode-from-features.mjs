/**
 * Features JSON (GET /partstudios/.../features) → Part Studio Show code.
 * Same layout as scripts/json_to_showcode.py, which is the reference converter.
 */

import core from "./preset_core.mjs";

const UNIT = { in: "inch", mm: "millimeter", cm: "centimeter", m: "meter", ft: "foot", deg: "degree", rad: "radian", yd: "yard" };

function formula(ex) {
  let s = String(ex).replace(/#([A-Za-z_]\w*)/g, (_, name) => `lookup('${name}')`);
  s = s.replace(/(\d+(?:\.\d+)?)\s*(in|mm|cm|ft|deg)\b/g, (_, num, unit) => `${num} * ${UNIT[unit]}`);
  return s.replaceAll("==", " == ").replaceAll("?", " ? ").replaceAll(":", " : ");
}

function qty(p) {
  const ex = String(p.expression || "").trim();
  if (ex.includes("#")) return `{ 'value' : try(${formula(ex)}), 'expression' : ${JSON.stringify(ex)} }.value`;
  if (p.isInteger) return ex.replace(/\s+/g, "") || String(parseInt(p.value || 0, 10));
  const match = /^(-?[\d.]+(?:[eE][-+]?\d+)?)\s*\*?\s*([A-Za-z]+)?$/.exec(ex);
  if (match) {
    const num = match[1];
    const unit = match[2];
    if (unit && UNIT[unit]) return `{ 'value' : try(${num} * ${UNIT[unit]}), 'expression' : "${ex}" }.value`;
    if (!unit) return num;
  }
  return `{ 'value' : try(${p.value ?? 0}), 'expression' : "${ex}" }.value`;
}

function queryVar(recorder, parameter) {
  const names = [];
  for (const query of parameter.queries || []) {
    let qs = query.queryString;
    if (!qs) continue;
    qs = qs.replace(/^\s*query\s*=\s*/, "");
    if (qs.endsWith(");")) qs = qs.slice(0, -1);
    if (!qs.trimEnd().endsWith(",id)") && qs.startsWith("qCompressed")) qs = qs.endsWith(")") ? `${qs.slice(0, -1)},id)` : qs;
    recorder.n += 1;
    const name = `qv${recorder.n}_query`;
    recorder.qv.push(`var ${name};\n${name}=${qs.replace(/;$/, "")};`);
    names.push(name);
  }
  return `qUnion([${names.join(", ")}])`;
}

function paramText(recorder, parameter) {
  const type = parameter.btType || "";
  if (type.startsWith("BTMParameterQuantity")) return qty(parameter);
  if (type.startsWith("BTMParameterBoolean")) return parameter.value ? "true" : "false";
  if (type.startsWith("BTMParameterString")) return JSON.stringify(parameter.value);
  if (type.startsWith("BTMParameterEnum")) {
    const ns = parameter.namespace || "";
    return `${ns ? `${ns}::` : ""}${parameter.enumName}.${parameter.value}`;
  }
  if (type.startsWith("BTMParameterQueryList")) return queryVar(recorder, parameter);
  if (type.startsWith("BTMParameterArray")) {
    const items = [];
    for (const item of parameter.items || []) {
      const fields = (item.parameters || []).map((child) => `${JSON.stringify(child.parameterId)} : ${paramText(recorder, child)}`);
      items.push(`{ ${fields.join(", ")} }`);
    }
    return `[${items.join(", ")}]`;
  }
  return null;
}

/**
 * `worked` = what core.solveVariableSketches made of this sketch (or undefined). A sketch whose dimensions are tied to variables (#Height) is
 * written at the variables' saved values, not at the size it was last drawn (Onshape keeps the drawing as it was when the dimension last moved it),
 * and one comment line carries how each size follows the variables.
 */
function sketchCalls(feature, worked) {
  const entities = {};
  for (const entity of feature.entities || []) {
    if (String(entity.geometry?.btType || "").startsWith("BTCurveGeometryLine")) entities[entity.entityId] = entity;
  }
  const ends = (entity) => {
    if (worked?.ends?.[entity.entityId]) return worked.ends[entity.entityId];
    const geometry = entity.geometry;
    const start = entity.startParam;
    const end = entity.endParam;
    return [
      [geometry.pntX + geometry.dirX * start, geometry.pntY + geometry.dirY * start],
      [geometry.pntX + geometry.dirX * end, geometry.pntY + geometry.dirY * end],
    ];
  };
  const vector = (pt) => `vector(${trim(pt[0])}, ${trim(pt[1])}) * meter`;
  const out = [];
  const used = new Set();
  for (const entityId of Object.keys(entities)) {
    const base = entityId.includes(".") ? entityId.slice(0, entityId.lastIndexOf(".")) : null;
    if (base && ["bottom", "top", "left", "right"].every((side) => entities[`${base}.${side}`])) {
      if (used.has(base)) continue;
      used.add(base);
      const bottom = ends(entities[`${base}.bottom`]);
      const top = ends(entities[`${base}.top`]);
      out.push(`skRectangle(sketch, "${base}", { "firstCorner" : ${vector([bottom[0][0], bottom[0][1]])}, "secondCorner" : ${vector([bottom[1][0], top[0][1]])} });`);
      continue;
    }
    if (base && used.has(base)) continue;
    const [a, b] = ends(entities[entityId]);
    const construction = entities[entityId].isConstruction ? ', "construction" : true' : "";
    out.push(`skLineSegment(sketch, "${entityId}", { "start" : ${vector(a)}, "end" : ${vector(b)}${construction} });`);
  }
  for (const entity of feature.entities || []) {
    const geometry = entity.geometry || {};
    if (String(geometry.btType || "").startsWith("BTCurveGeometryCircle")) {
      const cx = geometry.xCenter;
      const cy = geometry.yCenter;
      const radius = geometry.radius;
      const dx = geometry.xDir ?? 1;
      const dy = geometry.yDir ?? 0;
      const sign = geometry.clockwise ? -1 : 1;
      const start = entity.startParam ?? 0;
      const end = entity.endParam ?? Math.PI * 2;
      const construction = entity.isConstruction ? ', "construction" : true' : "";
      if (String(entity.btType || "").startsWith("BTMSketchCurve-") || Math.abs(end - start - 2 * Math.PI) < 1e-9) {
        // round 56: a circle the solver worked out again (its size / place follows a variable) is written where it was worked out
        const solved = worked?.circles?.[entity.entityId];
        const center = solved ? solved.center : [cx, cy];
        out.push(`skCircle(sketch, "${entity.entityId}", { "center" : ${vector(center)}, "radius" : ${trim(solved ? solved.radius : radius)} * meter${construction} });`);
        continue;
      }
      const at = (t) => {
        const angle = Math.atan2(dy, dx) + sign * t;
        return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
      };
      const solvedArc = worked?.arcs?.[entity.entityId] && worked?.ends?.[entity.entityId];
      const [arcStart, arcEnd] = solvedArc ? worked.ends[entity.entityId] : [at(start), at(end)];
      const arcMid = solvedArc ? worked.arcs[entity.entityId].mid : at((start + end) / 2);
      out.push(`skArc(sketch, "${entity.entityId}", { "start" : ${vector(arcStart)}, "mid" : ${vector(arcMid)}, "end" : ${vector(arcEnd)}${construction} });`);
    } else if (String(entity.btType || "").startsWith("BTMSketchPoint")) {
      const position = worked?.points?.[entity.entityId] || [entity.x, entity.y];
      out.push(`skPoint(sketch, "${entity.entityId}", { "position" : ${vector(position)} });`);
    }
  }
  if (worked?.model) out.push(`// preset-size-model ${JSON.stringify(worked.model)}`);
  // round 56: the constraints that tie an arc or circle (its radius, what its center is dimensioned to), for the size plan (no other constraint is written)
  const curveIds = new Set((feature.entities || []).filter((entity) => String(entity.geometry?.btType || "").startsWith("BTCurveGeometryCircle")).map((entity) => entity.entityId));
  const ties = [];
  for (const constraint of feature.constraints || []) {
    const parameters = {};
    for (const parameter of constraint.parameters || []) parameters[parameter.parameterId] = parameter;
    const refs = ["localFirst", "localSecond", "localEntity1", "localEntity2"].map((key) => parameters[key]?.value).filter((value) => typeof value === "string");
    if (!refs.some((ref) => curveIds.has(ref.replace(/\.(center|start|end)$/, "")))) continue;
    const length = parameters.length?.expression ?? null;
    ties.push([constraint.constraintType, refs, length]);
  }
  if (ties.length) out.push(`// preset-sketch-ties ${JSON.stringify(ties)}`);
  const dimVals = [];
  for (const constraint of feature.constraints || []) {
    if (constraint.constraintType !== "LENGTH" && constraint.constraintType !== "DISTANCE") continue;
    for (const parameter of constraint.parameters || []) {
      if (parameter.parameterId === "length" && parameter.expression) dimVals.push(parameter.expression);
    }
  }
  if (dimVals.length) out.push(`// preset-sketch-dims ${JSON.stringify(dimVals)}`);
  const hasExtSpan = (feature.constraints || []).some((c) => (c.parameters || []).some((p) => (p.parameterId === "externalFirst" || p.parameterId === "externalSecond") && (p.queries || []).length > 0));
  if (hasExtSpan) out.push("// preset-sketch-ext-span");
  out.push("skSolve(sketch);");
  return out.join("\n");
}

function trim(value) {
  const text = Number(value).toPrecision(9);
  return String(Number(text));
}

function featureCall(feature, recorder, worked) {
  if (feature.featureType === "assignVariable") {
    const byId = Object.fromEntries((feature.parameters || []).map((parameter) => [parameter.parameterId, parameter]));
    const kind = byId.variableType?.value || "LENGTH";
    const valueParameter = byId[{ LENGTH: "lengthValue", NUMBER: "numberValue", ANGLE: "angleValue" }[kind] || "anyValue"] || byId.value;
    const expression = String(valueParameter.expression || "0").trim();
    const value = expression.includes("#") || !/^-?[\d.]+\s*[A-Za-z]*$/.test(expression)
      ? `{ 'value' : try(${formula(expression)}), 'expression' : ${JSON.stringify(expression)} }.value`
      : qty(valueParameter);
    const chosen = { LENGTH: "lengthValue", NUMBER: "numberValue", ANGLE: "angleValue", ANY: "anyValue" }[kind] || "anyValue";
    const zero = `{ 'value' : try(0), 'expression' : "0" }.value`;
    const parts = [`"mode" : VariableMode.ASSIGNED`, `"variableType" : VariableType.${kind}`, `"name" : ${JSON.stringify(byId.name.value)}`];
    for (const key of ["lengthValue", "angleValue", "numberValue", "anyValue"]) parts.push(`"${key}" : ${key === chosen ? value : zero}`);
    parts.push(`"value" : ${zero}`, `"rowIndex" : ${zero}`, `"columnIndex" : ${zero}`, `"conversionFactor" : ${zero}`, `"description" : "${byId.description?.value || ""}"`);
    return `assignVariable(context, id + "${feature.featureId}", { ${parts.join(", ")} });`;
  }
  if (feature.featureType === "newSketch") {
    const plane = feature.parameters?.[0]?.queries ? queryVar(recorder, feature.parameters[0]) : "qUnion([])";
    return `var sketch = newSketch(context, id + "${feature.featureId}", { "sketchPlane" : ${plane}, "disableImprinting" : false });\n${sketchCalls(feature, worked)}`;
  }
  const fields = [];
  for (const parameter of feature.parameters || []) {
    const value = paramText(recorder, parameter);
    if (value != null) fields.push(`${JSON.stringify(parameter.parameterId)} : ${value}`);
  }
  const ns = feature.namespace;
  const fn = `${ns ? `${ns}::` : ""}${feature.featureType}`;
  return `${fn}(context, id + "${feature.featureId}", { ${fields.join(", ")} });`;
}

function subFeatureBlock(sub) {
  const recorder = { qv: [], n: 0 };
  const fields = [];
  for (const parameter of sub.parameters || []) {
    const value = paramText(recorder, parameter);
    if (value != null) fields.push(`${JSON.stringify(parameter.parameterId)} : ${value}`);
  }
  const lines = [
    "                    {",
    `                        features.${sub.featureId} = function(id)`,
    "                            {",
    "                                annotation { 'unused' : true }",
    "                                var features = features;",
    "                                if (true)",
    "                                {",
    "                                    {\n                                    }",
  ];
  for (const query of recorder.qv) lines.push(`                                    ${query.replaceAll("\n", "\n                                    ")}`);
  lines.push(
    `                                    annotation { "Feature Name" : ${JSON.stringify(sub.name)} }`,
    `                                    mateConnector(context, id + "${sub.featureId}", { ${fields.join(", ")} });`,
    "                                }",
    "                            };",
    `                        try(features.${sub.featureId}(id));`,
    "                    }",
  );
  return lines;
}

export function isRedState(state) {
  const status = String(state?.featureStatus || state?.type || state?.status || "").toUpperCase();
  return status === "ERROR" || status === "REGEN_ERROR" || status.includes("ERROR");
}

export function withoutRed(features, featureStates) {
  const states = featureStates || {};
  return (features || []).filter((feature) => feature?.featureId && !isRedState(states[feature.featureId]));
}

/** Show code for a features payload. Red features are left out before the text is built. */
export function featuresToShow(features, { featureStates = null } = {}) {
  const list = withoutRed(Array.isArray(features) ? features : features?.features, featureStates);
  const out = ['FeatureScript 3132;', 'import(path : "onshape/std/geometry.fs", version : "3132.0");'];
  const namespaces = [];
  for (const feature of list) {
    const ns = feature.namespace;
    if (ns && !namespaces.includes(ns)) namespaces.push(ns);
  }
  for (const ns of namespaces) {
    const cross = /^d([0-9a-f]+)::v([0-9a-f]+)::e([0-9a-f]+)::m([0-9a-f]+)/i.exec(ns);
    if (cross) {
      out.push(`${ns}::import(path : "${cross[1]}/${cross[2]}/${cross[3]}", version : "${cross[4]}");`);
      continue;
    }
    const match = /^e([0-9a-f]+)::m([0-9a-f]+)/i.exec(ns);
    if (match) out.push(`${ns}::import(path : "${match[1]}", version : "${match[2]}");`);
  }
  out.push(
    "",
    'annotation { "Default Units" : ["inch"] }',
    "export function main()",
    "{",
    "    return build({});",
    "}",
    "",
    "const buildPrivate = definePartStudio(function(context is Context, configuration is map, lookup is function)",
    "    precondition",
    "    {",
    "    }",
    "    {",
    "        const id is Id = newId();",
    "        annotation { 'unused' : true }",
    "        var features = {};",
  );
  let solved = { sketches: {} };
  try {
    solved = core.solveVariableSketches(list);
  } catch {
    // a sketch that cannot be worked out again is written as it was drawn
  }
  for (const feature of list) {
    const recorder = { qv: [], n: 0 };
    const call = featureCall(feature, recorder, solved.sketches[feature.featureId]);
    const subs = [];
    for (const sub of feature.subFeatures || []) {
      if (sub.featureType !== "mateConnector" && !String(sub.name || "").startsWith("Mate")) continue;
      subs.push(...subFeatureBlock(sub));
    }
    out.push(`        features.${feature.featureId} = function(id)`);
    out.push("            {");
    out.push("                annotation { 'unused' : true }");
    out.push("                var features = features;");
    const dynExpr = feature.suppressionState && (feature.suppressionState.expression || feature.suppressionState.suppressionExpression || feature.suppressionState.predicate);
    if (dynExpr) out.push(`                // DYNAMIC-SUPPRESSION: ${JSON.stringify(String(dynExpr))}`);
    out.push(`                if (${feature.suppressed ? "false" : "true"})`);
    out.push("                {");
    if (subs.length) out.push(...subs);
    else out.push("                    {\n                    }");
    for (const query of recorder.qv) out.push(`                    ${query.replaceAll("\n", "\n                    ")}`);
    out.push(`                    annotation { "Feature Name" : ${JSON.stringify(feature.name)} }`);
    out.push(`                    ${call.replaceAll("\n", "\n                    ")}`);
    out.push("                }");
    out.push("            };");
    out.push(`        try(features.${feature.featureId}(id));`);
  }
  out.push("        return context;", "    }, inch, {});", "");
  return out.join("\n");
}

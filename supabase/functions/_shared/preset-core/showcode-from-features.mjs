/**
 * Features JSON → the show-code text the preset core groups and generates from.
 * One block per feature. The header is JSON so names with spaces stay intact.
 * Sub-features are written inside the parent. Sketch entities (lines, arcs,
 * circles, points) and constraints, including dimension expressions, are kept.
 */

function literal(value) {
  if (value == null) return "undefined";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function sketchEntity(entity, index) {
  const id = entity.entityId || entity.id || `e${index}`;
  const construction = Boolean(entity.isConstruction || entity.construction);
  const type = String(entity.btType || entity.type || "");
  const geometry = entity.geometry || {};
  if (/arc/i.test(type) || geometry.btType === "BTCurveArc" || entity.radius && entity.startAngle != null) {
    const center = entity.center || geometry.center || { x: entity.xCenter, y: entity.yCenter };
    return `skArc(id + ${JSON.stringify(id)}, { "center" : vector(${number(center?.x)}, ${number(center?.y)}) * inch, "radius" : ${number(entity.radius ?? geometry.radius)} * inch, "construction" : ${construction} })`;
  }
  if (/circle/i.test(type) || geometry.btType === "BTCurveCircle" || entity.radius != null && entity.startPoint == null) {
    const center = entity.center || { x: entity.xCenter ?? geometry.xCenter, y: entity.yCenter ?? geometry.yCenter };
    return `skCircle(id + ${JSON.stringify(id)}, { "center" : vector(${number(center?.x)}, ${number(center?.y)}) * inch, "radius" : ${number(entity.radius ?? geometry.radius)} * inch, "construction" : ${construction} })`;
  }
  if (/point/i.test(type) && !entity.startPoint && !entity.endPoint) {
    const point = entity.point || entity;
    return `skPoint(id + ${JSON.stringify(id)}, { "point" : vector(${number(point.x)}, ${number(point.y)}) * inch, "construction" : ${construction} })`;
  }
  const start = entity.startPoint || entity.start || { x: entity.x1, y: entity.y1 };
  const end = entity.endPoint || entity.end || { x: entity.x2, y: entity.y2 };
  if (start && (start.x != null || start.y != null)) {
    return `skLineSegment(id + ${JSON.stringify(id)}, { "start" : vector(${number(start.x)}, ${number(start.y)}) * inch, "end" : vector(${number(end?.x)}, ${number(end?.y)}) * inch, "construction" : ${construction} })`;
  }
  return `skEntity(id + ${JSON.stringify(id)}, ${JSON.stringify(type || "entity")})`;
}

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) ? String(n) : "0";
}

function constraintLine(constraint, index) {
  const id = constraint.entityId || constraint.id || `c${index}`;
  const expression = constraintExpression(constraint);
  const kind = constraint.constraintType || constraint.type || "CONSTRAINT";
  if (expression) {
    return `skConstraint(id + ${JSON.stringify(id)}, { "type" : ${JSON.stringify(kind)}, "expression" : ${JSON.stringify(expression)} })`;
  }
  return `skConstraint(id + ${JSON.stringify(id)}, { "type" : ${JSON.stringify(kind)} })`;
}

function constraintExpression(constraint) {
  if (typeof constraint.expression === "string") return constraint.expression;
  const parameters = constraint.parameters || constraint.params || [];
  for (const param of parameters) {
    if (typeof param?.expression === "string" && param.expression) return param.expression;
    if (typeof param?.value === "string" && /[#]/.test(param.value)) return param.value;
  }
  return null;
}

function queryText(query) {
  if (!query || typeof query !== "object") return literal(query);
  const bits = [];
  if (typeof query.queryString === "string" && query.queryString) bits.push(query.queryString);
  if (query.featureId) bits.push(query.featureId);
  if (query.sketchEntityId) bits.push(query.sketchEntityId);
  if (Array.isArray(query.deterministicIds)) bits.push(...query.deterministicIds);
  return JSON.stringify(bits.join(" "));
}

function parameterLiteral(param) {
  const bt = String(param?.btType || "");
  if (Array.isArray(param?.queries)) {
    if (!param.queries.length) return "qNothing()";
    return param.queries.map(queryText).join(" ~ ");
  }
  if (Array.isArray(param?.items) || /Array/.test(bt)) {
    const items = param.items || param.value || [];
    return `[${(Array.isArray(items) ? items : []).map((item) => parameterLiteral(item?.btType ? item : { value: item })).join(", ")}]`;
  }
  if (typeof param?.expression === "string" && param.expression && /Quantity|expression/i.test(bt + param.parameterId)) {
    return JSON.stringify(param.expression);
  }
  if (typeof param?.expression === "string" && param.expression && param.value == null) return JSON.stringify(param.expression);
  if (param?.enumName && param.value != null) return JSON.stringify(`${param.enumName}.${param.value}`);
  if ("value" in (param || {})) return literal(param.value);
  if (typeof param?.expression === "string") return JSON.stringify(param.expression);
  return "undefined";
}

function parameterLines(feature) {
  const lines = [];
  for (const param of feature.parameters || []) {
    if (!param?.parameterId) continue;
    lines.push(`  ${JSON.stringify(param.parameterId)} : ${parameterLiteral(param)}`);
  }
  return lines;
}

function callName(feature) {
  return feature.featureType || feature.type || "feature";
}

function header(feature) {
  return `// @feature ${JSON.stringify({
    id: feature.featureId,
    type: feature.featureType || feature.type || "feature",
    name: feature.name || feature.featureType || "Feature",
    suppressed: Boolean(feature.suppressed),
    ns: feature.namespace || "-",
    toolTabName: feature.toolTabName || undefined,
  })}`;
}

function featureBlock(feature) {
  const subs = feature.subFeatures || feature.subfeatures || [];
  const entities = feature.entities || feature.sketchEntities || [];
  const constraints = feature.constraints || [];
  const extra = [];
  entities.forEach((entity, index) => extra.push(`  ${sketchEntity(entity, index)}`));
  constraints.forEach((constraint, index) => extra.push(`  ${constraintLine(constraint, index)}`));
  subs.forEach((sub) => {
    extra.push(featureBlock(sub).split("\n").map((line) => `  ${line}`).join("\n"));
  });
  const params = parameterLines(feature);
  const body = params.length ? `{\n${params.join(",\n")}\n}` : "{}";
  const tail = extra.length ? `,\n[\n${extra.join(",\n")}\n]` : "";
  return `${header(feature)}\n${callName(feature)}(context is Context, id + ${JSON.stringify(feature.featureId)}, ${body}${tail});`;
}

function importLines(features) {
  const seen = new Set();
  const lines = [];
  const walk = (feature) => {
    const ns = feature?.namespace;
    if (typeof ns === "string" && ns && ns !== "-" && !seen.has(ns)) {
      seen.add(ns);
      lines.push(`import(path : ${JSON.stringify(ns)}, version : "0.0");`);
    }
    for (const sub of feature?.subFeatures || []) walk(sub);
  };
  for (const feature of features) walk(feature);
  return lines;
}

export function isRedState(state) {
  const status = String(state?.featureStatus || state?.type || state?.status || "").toUpperCase();
  return status === "ERROR" || status === "REGEN_ERROR" || status.includes("ERROR");
}

/** Drop features whose featureState is red. INFO and OK stay. */
export function withoutRed(features, featureStates) {
  const states = featureStates || {};
  return (features || []).filter((feature) => feature?.featureId && !isRedState(states[feature.featureId]));
}

export function featuresToShow(features, { featureStates = null } = {}) {
  const list = withoutRed(features || [], featureStates).filter((feature) => feature?.featureId);
  const imports = importLines(list);
  const blocks = list.map(featureBlock);
  return [...imports, ...blocks].filter(Boolean).join("\n\n") + (blocks.length ? "\n" : "");
}

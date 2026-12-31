/* Outback Preset Maker core: reads a Part Studio's "Show code" text and writes a Feature Studio preset tool.
   Pure JS, no Onshape calls. Works in a browser (window.PresetCore) and in node (module.exports). */
(function (root) {
'use strict';

var UNITS = { meter: 1, millimeter: 0.001, centimeter: 0.01, inch: 0.0254, foot: 0.3048, yard: 0.9144, degree: Math.PI / 180, radian: 1 };
var LENGTH_UNITS = { meter: 1, millimeter: 1, centimeter: 1, inch: 1, foot: 1, yard: 1 };
var NUM = '-?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?';

// ---------- small text helpers (string aware) ----------
function skipString(s, i) { // s[i] is a quote; returns index after the closing quote
  var q = s[i]; i++;
  while (i < s.length) {
    if (s[i] === '\\') { i += 2; continue; }
    if (s[i] === q) return i + 1;
    i++;
  }
  return i;
}
function matchClose(s, i) { // s[i] is ( [ or {; returns index of the matching close
  var open = s[i], depth = 0;
  for (var k = i; k < s.length; k++) {
    var c = s[k];
    if (c === '"' || c === "'") { k = skipString(s, k) - 1; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) return k; }
  }
  return -1;
}
function splitTop(s) { // split on depth-0 commas
  var out = [], depth = 0, start = 0;
  for (var k = 0; k < s.length; k++) {
    var c = s[k];
    if (c === '"' || c === "'") { k = skipString(s, k) - 1; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) { out.push(s.slice(start, k)); start = k + 1; }
  }
  if (s.slice(start).trim() !== '') out.push(s.slice(start));
  return out;
}
function parseMapEntries(inner) { // text between { and } -> [{key, value}]
  var out = [], parts = splitTop(inner);
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].trim();
    if (!p) continue;
    var m = /^("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[A-Za-z_]\w*)\s*:\s*([\s\S]*)$/.exec(p);
    if (!m) { out.push({ key: null, value: p, raw: true }); continue; }
    var key = m[1];
    if (key[0] === '"' || key[0] === "'") key = key.slice(1, -1);
    out.push({ key: key, value: m[2].trim() });
  }
  return out;
}
function jsq(s) { return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'; }
function camel(name) {
  var w = String(name).replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  var s = w.map(function (x, i) { return i === 0 ? x.charAt(0).toLowerCase() + x.slice(1) : x.charAt(0).toUpperCase() + x.slice(1); }).join('');
  if (!s || /^\d/.test(s)) s = 'preset' + s;
  return s;
}
function pascal(name) { var c = camel(name); return c.charAt(0).toUpperCase() + c.slice(1); }

// ---------- value classification ----------
// round 56: a dimension value as a Show code writes it ({ 'value' : try(2.5 * inch), 'expression' : "2.5 in" }.value, or plain 2.5 * inch)
// -> { inner: the FeatureScript value text, expr: Onshape's expression text or null }
function dimValueOf(t) {
  t = String(t == null ? '' : t).trim();
  var m = /^\{\s*'value'\s*:\s*try\(([\s\S]+)\)\s*,\s*'expression'\s*:\s*"((?:[^"\\]|\\.)*)"\s*\}(?:\.value)?$/.exec(t);
  return m ? { inner: m[1].trim(), expr: m[2].replace(/\\"/g, '"') } : { inner: t.replace(/\.value\s*$/, ''), expr: null };
}
function quantityOf(v) { // returns {kind:'length'|'angle'|'number'|'int', num (display units), exprText} or null
  v = v.trim();
  var m = /^\{\s*'value'\s*:\s*try\(([\s\S]+)\)\s*,\s*'expression'\s*:\s*"((?:[^"\\]|\\.)*)"\s*\}\.value$/.exec(v);
  var inner = m ? m[1].trim() : v;
  var expr = m ? m[2] : '';
  var u = new RegExp('^(' + NUM + ')\\s*\\*\\s*(meter|millimeter|centimeter|inch|foot|yard|degree|radian)$').exec(inner);
  if (u) {
    var base = parseFloat(u[1]) * UNITS[u[2]];
    if (u[2] === 'degree' || u[2] === 'radian') return { kind: 'angle', num: base / UNITS.degree, expr: expr };
    return { kind: 'length', num: base / UNITS.inch, expr: expr };
  }
  if (new RegExp('^' + NUM + '$').test(inner)) {
    var isInt = !/[.eE]/.test(inner);
    return { kind: isInt ? 'int' : 'number', num: parseFloat(inner), expr: expr };
  }
  return null;
}
function inlineQueries(v, qdefs) {
  var guard = 0, prev;
  do {
    prev = v;
    v = v.replace(/\b([A-Za-z_]\w*_query)\b/g, function (all, name) { return qdefs[name] !== undefined ? qdefs[name] : all; });
  } while (v !== prev && ++guard < 10);
  return v;
}
function isQueryText(v) { return /^q[A-Z]\w*\s*\(/.test(v) || /^\w+_query$/.test(v) || /^qNothing\s*\(/.test(v); }
function classify(v, qdefs) {
  v = v.trim();
  var q = quantityOf(v);
  if (q) return { kind: q.kind, q: q };
  if (/^(true|false)$/.test(v)) return { kind: 'bool', val: v === 'true' };
  if (/^"(?:[^"\\]|\\.)*"$/.test(v)) return { kind: 'string', val: v.slice(1, -1) };
  var inl = inlineQueries(v, qdefs || {});
  if (isQueryText(inl)) return { kind: 'query', inl: inl };
  if (v[0] === '[') return { kind: 'array' };
  if (v[0] === '{') return { kind: 'map' };
  var e = /^((?:[A-Za-z_]\w*::)*)([A-Za-z_]\w*)\.([A-Za-z_]\w*)$/.exec(v);
  if (e) return { kind: 'enum', ns: e[1], enumName: e[2], member: e[3] };
  return { kind: 'raw' };
}
function queryElements(inl) { // qUnion([a, b]) -> [a, b]; anything else -> [itself]
  var m = /^qUnion\s*\(\s*\[([\s\S]*)\]\s*\)$/.exec(inl.trim());
  if (m) return splitTop(m[1]).map(function (x) { return x.trim(); }).filter(Boolean);
  if (/^qNothing\s*\(\s*\)$/.test(inl.trim())) return [];
  return [inl.trim()];
}

// ---------- reading the Show code ----------

// ---------- converting Onshape Part Studio features JSON -> Show code ----------
function featuresJsonToShowCode(doc) {
  if (!doc || !Array.isArray(doc.features)) throw new Error('JSON has no features array.');
  var UNIT = { 'in': 'inch', 'mm': 'millimeter', 'cm': 'centimeter', 'm': 'meter', 'ft': 'foot', 'deg': 'degree', 'rad': 'radian', 'yd': 'yard' };
  function formula(ex) {
    var s = String(ex || '').replace(/#([A-Za-z_]\w*)/g, function (_, n) { return "lookup('" + n + "')"; });
    s = s.replace(/(\d+(?:\.\d+)?)\s*(in|mm|cm|ft|deg)\b/g, function (_, num, u) { return num + ' * ' + UNIT[u]; });
    return s.replace(/==/g, ' == ').replace(/\?/g, ' ? ').replace(/:/g, ' : ');
  }
  function qty(p) {
    var ex = String(p.expression || '').trim();
    if (ex.indexOf('#') >= 0) {
      return "{ 'value' : try(" + formula(ex) + "), 'expression' : " + JSON.stringify(ex) + " }.value";
    }
    if (p.isInteger) {
      var iv = ex.replace(/\s+/g, '');
      return iv || String(Math.round(p.value || 0));
    }
    var m = /^(-?[\d.]+(?:[eE][-+]?\d+)?)\s*\*?\s*([A-Za-z]+)?$/.exec(ex);
    if (m) {
      var num = m[1], u = m[2];
      if (u && UNIT[u]) return "{ 'value' : try(" + num + " * " + UNIT[u] + "), 'expression' : " + JSON.stringify(ex) + " }.value";
      if (!u) return num;
    }
    var mu = /^(.+?)\s*\*?\s*(in|mm|cm|m|ft|deg|rad|yd)$/.exec(ex);
    if (mu) {
      return "{ 'value' : try((" + mu[1].trim() + ") * " + UNIT[mu[2]] + "), 'expression' : " + JSON.stringify(ex) + " }.value";
    }
    return "{ 'value' : try(" + (p.value || 0) + "), 'expression' : " + JSON.stringify(ex) + " }.value";
  }
  function cleanQs(qs) {
    var s = String(qs || '').replace(/^\s*query\s*=\s*/, '').trim();
    if (s.endsWith(';')) s = s.slice(0, -1).trim();
    if (s.startsWith('qCompressed') && !/,\s*id\s*\)$/.test(s)) {
      if (s.endsWith(')')) s = s.slice(0, -1) + ',id)';
    }
    return s;
  }
  // Build deterministicId -> queryString map across all non-sketch features & subFeatures in this Part Studio
  var det2qs = {};
  function scanParamsForDet(params) {
    (params || []).forEach(function (p) {
      var bt = p.btType || '';
      if (bt.indexOf('BTMParameterQueryList') === 0) {
        (p.queries || []).forEach(function (q) {
          if (q.queryString && Array.isArray(q.deterministicIds)) {
            var c = cleanQs(q.queryString);
            q.deterministicIds.forEach(function (did) { if (did && !det2qs[did]) det2qs[did] = c; });
          }
        });
      } else if (bt.indexOf('BTMParameterArray') === 0) {
        (p.items || []).forEach(function (it) { scanParamsForDet(it.parameters); });
      }
    });
  }
  doc.features.forEach(function (f) {
    scanParamsForDet(f.parameters);
    (f.subFeatures || []).forEach(function (sf) { scanParamsForDet(sf.parameters); });
  });

  function makeResolver() {
    var qv = [], n = 0;
    function addQ(qs) {
      n++;
      var nm = 'qv' + n + '_query';
      qv.push('var ' + nm + ';\n' + nm + '=' + cleanQs(qs) + ';');
      return nm;
    }
    function query(p) {
      var names = [];
      (p.queries || []).forEach(function (q) {
        var qs = q.queryString || '';
        if (!qs && Array.isArray(q.deterministicIds)) {
          for (var i = 0; i < q.deterministicIds.length; i++) {
            if (det2qs[q.deterministicIds[i]]) { qs = det2qs[q.deterministicIds[i]]; break; }
          }
        }
        if (qs) names.push(addQ(qs));
      });
      return 'qUnion([' + names.join(', ') + '])';
    }
    function param(p) {
      var t = p.btType || '';
      if (t.indexOf('BTMParameterQuantity') === 0) return qty(p);
      if (t.indexOf('BTMParameterBoolean') === 0) return p.value ? 'true' : 'false';
      if (t.indexOf('BTMParameterString') === 0) return JSON.stringify(p.value || '');
      if (t.indexOf('BTMParameterEnum') === 0) {
        var ns = p.namespace || '';
        return (ns ? ns + '::' : '') + p.enumName + '.' + p.value;
      }
      if (t.indexOf('BTMParameterQueryList') === 0) return query(p);
      if (t.indexOf('BTMParameterArray') === 0) {
        var items = (p.items || []).map(function (it) {
          var ks = [];
          (it.parameters || []).forEach(function (x) {
            var v = param(x);
            if (v !== null) ks.push(JSON.stringify(x.parameterId) + ' : ' + v);
          });
          return '{ ' + ks.join(', ') + ' }';
        });
        return '[' + items.join(', ') + ']';
      }
      return null;
    }
    return { qv: qv, query: query, param: param, addQ: addQ };
  }

  function sketchCalls(f, r) {
    function v(pt) { return 'vector(' + Number(pt[0].toPrecision(9)) + ', ' + Number(pt[1].toPrecision(9)) + ') * meter'; }
    function lineEnds(e) {
      var g = e.geometry, sp = e.startParam, ep = e.endParam;
      return [[g.pntX + g.dirX * sp, g.pntY + g.dirY * sp], [g.pntX + g.dirX * ep, g.pntY + g.dirY * ep]];
    }
    var out = [];
    var lineEnts = {};
    (f.entities || []).forEach(function (e) {
      var g = e.geometry || {};
      if ((g.btType || '').indexOf('BTCurveGeometryLine') === 0) lineEnts[e.entityId] = e;
    });
    // Check if this sketch has external constraints (if so, emit individual skLineSegments so constraint entity IDs match cleanly)
    var hasExt = (f.constraints || []).some(function (c) {
      return (c.parameters || []).some(function (p) { return String(p.parameterId || '').indexOf('external') === 0; });
    });
    var used = {};
    Object.keys(lineEnts).forEach(function (eid) {
      var dot = eid.lastIndexOf('.');
      var base = dot > 0 ? eid.slice(0, dot) : null;
      if (!hasExt && base && lineEnts[base + '.bottom'] && lineEnts[base + '.top'] && lineEnts[base + '.left'] && lineEnts[base + '.right']) {
        if (used[base]) return;
        used[base] = true;
        var be = lineEnds(lineEnts[base + '.bottom']), te = lineEnds(lineEnts[base + '.top']);
        out.push('skRectangle(sketch, ' + JSON.stringify(base) + ', { "firstCorner" : ' + v([be[0][0], be[0][1]]) + ', "secondCorner" : ' + v([be[1][0], te[0][1]]) + ' });');
        return;
      }
      if (base && used[base]) return;
      var ab = lineEnds(lineEnts[eid]);
      out.push('skLineSegment(sketch, ' + JSON.stringify(eid) + ', { "start" : ' + v(ab[0]) + ', "end" : ' + v(ab[1]) + (lineEnts[eid].isConstruction ? ', "construction" : true' : '') + ' });');
    });
    (f.entities || []).forEach(function (e) {
      var g = e.geometry || {};
      if ((g.btType || '').indexOf('BTCurveGeometryCircle') === 0) {
        var cx = g.xCenter, cy = g.yCenter, rad = g.radius, dx = g.xDir != null ? g.xDir : 1, dy = g.yDir != null ? g.yDir : 0;
        var sgn = g.clockwise ? -1 : 1, sp = e.startParam != null ? e.startParam : 0, ep = e.endParam != null ? e.endParam : 2 * Math.PI;
        if ((e.btType || '').indexOf('BTMSketchCurve-') === 0 || Math.abs(ep - sp - 2 * Math.PI) < 1e-9) {
          out.push('skCircle(sketch, ' + JSON.stringify(e.entityId) + ', { "center" : ' + v([cx, cy]) + ', "radius" : ' + Number(rad.toPrecision(9)) + ' * meter' + (e.isConstruction ? ', "construction" : true' : '') + ' });');
          return;
        }
        function at(t) { var a0 = Math.atan2(dy, dx) + sgn * t; return [cx + rad * Math.cos(a0), cy + rad * Math.sin(a0)]; }
        out.push('skArc(sketch, ' + JSON.stringify(e.entityId) + ', { "start" : ' + v(at(sp)) + ', "mid" : ' + v(at((sp + ep) / 2)) + ', "end" : ' + v(at(ep)) + (e.isConstruction ? ', "construction" : true' : '') + ' });');
      } else if ((e.btType || '').indexOf('BTMSketchPoint') === 0) {
        out.push('skPoint(sketch, ' + JSON.stringify(e.entityId) + ', { "position" : ' + v([e.x, e.y]) + ' });');
      }
    });
    var dimTypes = { DISTANCE: 1, LENGTH: 1, DIAMETER: 1, RADIUS: 1, ANGLE: 1, HORIZONTAL_DISTANCE: 1, VERTICAL_DISTANCE: 1, EQUAL: 1 };
    var geomTypes = { COINCIDENT: 1, PERPENDICULAR: 1, PARALLEL: 1, HORIZONTAL: 1, VERTICAL: 1, MIDPOINT: 1 };
    (f.constraints || []).forEach(function (c) {
      var ct = c.constraintType;
      if (!dimTypes[ct] && !(hasExt && geomTypes[ct])) return;
      var ps = [], preQ = [], missingExt = false;
      (c.parameters || []).forEach(function (p) {
        var pid = p.parameterId, bt = p.btType || '';
        if (bt.indexOf('BTMParameterQuantity') === 0) {
          ps.push(JSON.stringify(pid) + ' : ' + qty(p));
        } else if (bt.indexOf('BTMParameterString') === 0) {
          ps.push(JSON.stringify(pid) + ' : ' + JSON.stringify(p.value || ''));
        } else if (bt.indexOf('BTMParameterEnum') === 0) {
          ps.push(JSON.stringify(pid) + ' : ' + p.enumName + '.' + p.value);
        } else if (bt.indexOf('BTMParameterQueryList') === 0 && p.queries && p.queries.length) {
          var qnames = [];
          p.queries.forEach(function (q) {
            var qs = q.queryString || '';
            if (!qs && Array.isArray(q.deterministicIds)) {
              for (var i = 0; i < q.deterministicIds.length; i++) {
                if (det2qs[q.deterministicIds[i]]) { qs = det2qs[q.deterministicIds[i]]; break; }
              }
            }
            if (qs) {
              var qn = 'skq_' + (out.length) + '_' + qnames.length + '_query';
              preQ.push('var ' + qn + ';\n' + qn + '=' + cleanQs(qs) + ';');
              qnames.push(qn);
            }
          });
          if (qnames.length) {
            ps.push(JSON.stringify(pid) + ' : qUnion([' + qnames.join(', ') + '])');
          } else if (String(pid).indexOf('external') === 0) {
            missingExt = true;
          }
        }
      });
      if (missingExt) return; // skip external constraint whose queryString is absent in Part Studio JSON
      if (ps.length) {
        if (preQ.length) {
          out.push('{\n' + preQ.join('\n') + '\nskConstraint(sketch, ' + JSON.stringify(c.entityId || 'c') + ', { "constraintType" : ConstraintType.' + ct + ', ' + ps.join(', ') + ' });\n}');
        } else {
          out.push('skConstraint(sketch, ' + JSON.stringify(c.entityId || 'c') + ', { "constraintType" : ConstraintType.' + ct + ', ' + ps.join(', ') + ' });');
        }
      }
    });
    out.push('skSolve(sketch);');
    return out.join('\n');
  }

  var libVer = doc.libraryVersion || 3149;
  var out = ['FeatureScript ' + libVer + ';', 'import(path : "onshape/std/geometry.fs", version : "' + libVer + '.0");'];
  var nss = [];
  doc.features.forEach(function (f) {
    if (f.namespace && nss.indexOf(f.namespace) < 0) nss.push(f.namespace);
  });
  nss.forEach(function (ns) {
    var m = /^e([0-9a-f]+)::m([0-9a-f]+)$/.exec(ns);
    if (m) out.push(ns + '::import(path : "' + m[1] + '", version : "' + m[2] + '");');
  });
  out.push('', 'annotation { "Default Units" : ["inch"] }', 'export function main()', '{', '    return build({});', '}', '',
    'const buildPrivate = definePartStudio(function(context is Context, configuration is map, lookup is function)', '    precondition', '    {', '    }', '    {',
    '        const id is Id = newId();', "        annotation { 'unused' : true }", '        var features = {};');

  doc.features.forEach(function (f) {
    var fid = f.featureId;
    var r = makeResolver();
    var call = '';
    if (f.featureType === 'assignVariable') {
      var d = {};
      (f.parameters || []).forEach(function (x) { d[x.parameterId] = x; });
      var kind = (d.variableType && d.variableType.value) || 'LENGTH';
      var mapK = { LENGTH: 'lengthValue', NUMBER: 'numberValue', ANGLE: 'angleValue' };
      var vp = d[mapK[kind] || 'anyValue'] || d.value || {};
      var ex = String(vp.expression || '0').trim();
      var val = (ex.indexOf('#') >= 0 || !/^-?[\d.]+\s*[A-Za-z]*$/.test(ex))
        ? "{ 'value' : try(" + formula(ex) + "), 'expression' : " + JSON.stringify(ex) + " }.value"
        : qty(vp);
      var ent = mapK[kind] || 'anyValue';
      var zero = "{ 'value' : try(0), 'expression' : \"0\" }.value";
      var parts = ['"mode" : VariableMode.ASSIGNED', '"variableType" : VariableType.' + kind, '"name" : ' + JSON.stringify((d.name && d.name.value) || '')];
      ['lengthValue', 'angleValue', 'numberValue', 'anyValue'].forEach(function (k) {
        parts.push('"' + k + '" : ' + (k === ent ? val : zero));
      });
      parts.push('"value" : ' + zero, '"rowIndex" : ' + zero, '"columnIndex" : ' + zero, '"conversionFactor" : ' + zero,
        '"description" : ' + JSON.stringify((d.description && d.description.value) || ''));
      call = 'assignVariable(context, id + ' + JSON.stringify(fid) + ', { ' + parts.join(', ') + ' });';
    } else if (f.featureType === 'newSketch') {
      var spQ = (f.parameters && f.parameters[0] && f.parameters[0].queries) ? r.query(f.parameters[0]) : 'qUnion([])';
      call = 'var sketch = newSketch(context, id + ' + JSON.stringify(fid) + ', { "sketchPlane" : ' + spQ + ', "disableImprinting" : false });\n' + sketchCalls(f, r);
    } else {
      var ents = [];
      (f.parameters || []).forEach(function (p) {
        var v = r.param(p);
        if (v !== null) ents.push(JSON.stringify(p.parameterId) + ' : ' + v);
      });
      var fn = (f.namespace ? f.namespace + '::' : '') + f.featureType;
      call = fn + '(context, id + ' + JSON.stringify(fid) + ', { ' + ents.join(', ') + ' });';
    }
    var subout = [];
    (f.subFeatures || []).forEach(function (sf) {
      if (sf.featureType !== 'mateConnector' && String(sf.name || '').indexOf('Mate') !== 0) return;
      var r2 = makeResolver(), ents2 = [];
      (sf.parameters || []).forEach(function (pp) {
        var vv = r2.param(pp);
        if (vv !== null) ents2.push(JSON.stringify(pp.parameterId) + ' : ' + vv);
      });
      var sid = sf.featureId;
      subout.push('                    {', '                        features.' + sid + ' = function(id)', '                            {',
        "                                annotation { 'unused' : true }", '                                var features = features;',
        '                                if (true)', '                                {', '                                    {\n                                    }');
      r2.qv.forEach(function (qv) { subout.push('                                    ' + qv.replace(/\n/g, '\n                                    ')); });
      subout.push('                                    annotation { "Feature Name" : ' + JSON.stringify(sf.name || '') + ' }',
        '                                    mateConnector(context, id + ' + JSON.stringify(sid) + ', { ' + ents2.join(', ') + ' });',
        '                                }', '                            };', '                        try(features.' + sid + '(id));', '                    }');
    });
    var dynExpr = f.suppressionState && f.suppressionState.value && f.suppressionState.value.expression ? String(f.suppressionState.value.expression).trim() : '';
    out.push('        features.' + fid + ' = function(id)');
    out.push('            {');
    out.push("                annotation { 'unused' : true }");
    out.push('                var features = features;');
    if (dynExpr) out.push('                // DYNAMIC-SUPPRESSION: ' + JSON.stringify(dynExpr));
    out.push('                if (' + (f.suppressed ? 'false' : 'true') + ')');
    out.push('                {');
    if (subout.length) out.push.apply(out, subout);
    else out.push('                    {\n                    }');
    r.qv.forEach(function (qv) { out.push('                    ' + qv.replace(/\n/g, '\n                    ')); });
    out.push('                    annotation { "Feature Name" : ' + JSON.stringify(f.name || fid) + ' }');
    out.push('                    ' + call.replace(/\n/g, '\n                    '));
    out.push('                }');
    out.push('            };');
    out.push('        try(features.' + fid + '(id));');
  });
  out.push('        return context;', '    }, inch, {});', '');
  return out.join('\n');
}

function parseShowCode(text) {
  if (/^\s*\{/.test(String(text || ""))) {
    try {
      var _j = JSON.parse(text);
      if (_j && Array.isArray(_j.features)) text = featuresJsonToShowCode(_j);
    } catch (_e) {}
  }
  var out = { version: null, imports: [], features: [], notes: [], guesses: collectGuessDecls(text) };
  var mv = /FeatureScript\s+(\d+)\s*;/.exec(text);
  if (mv) out.version = mv[1];
  var impRe = /^[ \t]*(export[ \t]+)?((?:[A-Za-z_]\w*::)*)import\(\s*path\s*:\s*"([^"]*)"\s*,\s*version\s*:\s*"([^"]*)"\s*\)\s*;/gm, im;
  while ((im = impRe.exec(text)) !== null)
    out.imports.push({ ns: im[2], path: im[3], version: im[4], isExport: !!im[1], raw: im[0].trim() });
  var fre = /features\.([A-Za-z_]\w*)\s*=\s*function\s*\(\s*id\s*\)\s*\{/g, fm;
  while ((fm = fre.exec(text)) !== null) {
    var open = text.indexOf('{', fm.index + fm[0].length - 1);
    var close = matchClose(text, open);
    if (close < 0) { out.notes.push('Could not read the end of feature block ' + fm[1]); continue; }
    var block = text.slice(open + 1, close);
    fre.lastIndex = close;
    out.features.push(readFeatureBlock(fm[1], block, out));
  }
  try { attachSizeModels(out); } catch (er) { out.notes.push('Sizes: the sketches could not be worked out at the variables\' values (' + er.message + '), so they stay as drawn.'); }
  return out;
}
function readFeatureBlock(key, block, out) {
  var f = { key: key, fid: key, callee: null, name: key, suppressed: false, dynamicSuppression: null, dynamicSuppressionPolarity: 'unsuppressed', sketchLike: false, entries: [], qdefs: {}, idText: null, raw: block };
  var dynM = /\/\/\s*DYNAMIC-SUPPRESSION:\s*("(?:[^"\\]|\\.)*")/.exec(block);
  if (dynM) { try { f.dynamicSuppression = JSON.parse(dynM[1]); } catch (e) { f.dynamicSuppression = dynM[1]; } }
  var ownGuardM = /\bvar\s+features\s*=\s*features;\s*(?:\r?\n\s*)*if\s*\(/.exec(block) || /^\s*if\s*\(/.exec(block);
  var ownGuard = null;
  if (ownGuardM) {
    var gOpen = ownGuardM.index + ownGuardM[0].length - 1;
    var gClose = matchClose(block, gOpen, '(', ')');
    if (gClose > gOpen) ownGuard = block.slice(gOpen + 1, gClose).trim();
  }
  if (ownGuard === 'false') {
    f.suppressed = true;
  } else if (!f.dynamicSuppression && ownGuard && ownGuard !== 'true') {
    var gExpr = ownGuard;
    while (gExpr.length >= 2 && gExpr[0] === '(' && matchClose(gExpr, 0, '(', ')') === gExpr.length - 1) {
      gExpr = gExpr.slice(1, -1).trim();
    }
    var suppExprFromIf = null;
    if (gExpr[0] === '!') {
      var afterBang = gExpr.slice(1).trim();
      if (afterBang[0] === '(' && matchClose(afterBang, 0, '(', ')') === afterBang.length - 1) {
        suppExprFromIf = afterBang.slice(1, -1).trim();
      } else {
        suppExprFromIf = afterBang;
      }
      f.dynamicSuppressionPolarity = 'suppressed';
    } else {
      suppExprFromIf = gExpr;
      f.dynamicSuppressionPolarity = 'unsuppressed';
    }
    suppExprFromIf = suppExprFromIf.replace(/\blookup\s*\(\s*(['"])([^'"]+)\1\s*\)/g, '#$2');
    f.dynamicSuppression = suppExprFromIf;
  } else if (!ownGuard) {
    var supFallback = /\bif\s*\(\s*(true|false)\s*\)/.exec(block);
    if (supFallback && supFallback[1] === 'false') f.suppressed = true;
  }
  // query variables: "X_query = <expr>;" (with or without var)
  var lines = block.split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var qm = /^\s*(?:var\s+)?([A-Za-z_]\w*_query)\s*=\s*([\s\S]*?);\s*$/.exec(lines[i]);
    if (qm) f.qdefs[qm[1]] = qm[2].trim();
  }
  // the call:  [ns::]name(context, id + "FID", { ... })
  // A sketch may first create a mate connector (the plane it is drawn on). That nested call must not be
  // taken as the feature: if this block's own id is the newSketch id, it is a sketch (round 54j, Steps Sketch 5).
  var skCall = /newSketch\s*\(\s*context\s*,\s*id\s*\+\s*"([^"]+)"\s*,\s*\{/.exec(block);
  var isThisSketch = !!(skCall && skCall[1] === key);
  if (isThisSketch) {
    f.sketchLike = true;
    f.callee = 'newSketch';
    f.idText = key;
  } else {
    var callRe = /([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)\s*\(\s*context\s*,\s*id\s*\+\s*"([^"]+)"\s*,\s*\{/g, cm, best = null;
    while ((cm = callRe.exec(block)) !== null) {
      if (/^(newSketch|skLineSegment|skPoint|skCircle|skArc|skConstraint|skSolve|skSetInitialGuess)$/.test(cm[1])) { best = best || { m: cm, sketch: true }; continue; }
      if (cm[2] === key || !best || best.sketch) best = { m: cm, sketch: false };
      if (cm[2] === key) break;
    }
    if (/newSketch\s*\(/.test(block) && !best) f.sketchLike = true;
    if (/newSketch\s*\(/.test(block) && (!best || best.sketch)) f.sketchLike = true;
    if (!best || best.sketch) { f.callee = f.sketchLike ? 'newSketch' : null; }
    else {
      var cm2 = best.m;
      f.callee = cm2[1]; f.idText = cm2[2];
      var o = block.indexOf('{', cm2.index + cm2[0].length - 1);
      var c = matchClose(block, o);
      f.entries = c < 0 ? [] : parseMapEntries(block.slice(o + 1, c));
    }
  }
  // the name just above the call (for a sketch, just above newSketch, not a nested mate connector)
  var nm = null, nre = /annotation\s*\{\s*"Feature Name"\s*:\s*"((?:[^"\\]|\\.)*)"\s*\}/g, n1;
  var nameSrc = isThisSketch ? block.slice(0, skCall.index) : block;
  while ((n1 = nre.exec(nameSrc)) !== null) nm = n1[1];
  // round 55plain: a plain Onshape feature (Transform with its own mate connectors ...) can make sub-features inside its own block. They are read
  // here (like a sketch's mate connector) so the preset can make them again, and the feature's own query variables are read from its own
  // lines only (a sub-feature's query names can repeat the parent's).
  if (!isThisSketch && f.callee && /features\.[A-Za-z_]\w*\s*=\s*function\s*\(\s*id\s*\)/.test(block)) {
    f.subs = [];
    var own = block, sre2 = /features\.([A-Za-z_]\w*)\s*=\s*function\s*\(\s*id\s*\)\s*\{/g, sm2;
    while ((sm2 = sre2.exec(block)) !== null) {
      var so2 = block.indexOf('{', sm2.index + sm2[0].length - 1), sc2 = matchClose(block, so2);
      if (sc2 < 0) continue;
      f.subs.push(readFeatureBlock(sm2[1], block.slice(so2 + 1, sc2), out));
      own = own.slice(0, sm2.index) + own.slice(sm2.index, sc2 + 1).replace(/[^\n]/g, ' ') + own.slice(sc2 + 1);
      sre2.lastIndex = sc2;
    }
    if (f.subs.length) {
      f.qdefs = {};
      own.split(/\r?\n/).forEach(function (ln) { var qm2 = /^\s*(?:var\s+)?([A-Za-z_]\w*_query)\s*=\s*([\s\S]*?);\s*$/.exec(ln); if (qm2) f.qdefs[qm2[1]] = qm2[2].trim(); });
    }
  }
  var ix = f.callee ? f.callee.lastIndexOf('::') : -1;
  f.ns = ix >= 0 ? f.callee.slice(0, ix + 2) : '';
  f.fn = f.callee ? (ix >= 0 ? f.callee.slice(ix + 2) : f.callee) : null;
  f.isCustom = !!f.callee && !f.sketchLike && (f.ns !== '' || /^(cabinet\w+)$/.test(f.fn));
  f.isStd = !!f.callee && !f.sketchLike && !f.isCustom;
  if (nm) f.name = cleanFeatureName(nm, f);
  if (f.sketchLike) {
    f.sketch = readSketch(block, out);
    // round 54j: features made inside the sketch's own block (the mate connector the sketch is drawn on)
    f.subs = [];
    var sre = /features\.([A-Za-z_]\w*)\s*=\s*function\s*\(\s*id\s*\)\s*\{/g, sm;
    while ((sm = sre.exec(block)) !== null) {
      var so = block.indexOf('{', sm.index + sm[0].length - 1), sc = matchClose(block, so);
      if (sc < 0) continue;
      f.subs.push(readFeatureBlock(sm[1], block.slice(so + 1, sc), out));
      sre.lastIndex = sc;
    }
  }
  return f;
}

// Onshape's Show code writes sketch geometry "out of line": skSetInitialGuess(sketch, initialGuess<FeatureId>) hands the solver the entity positions
// (std sketch.fs: "used when sketch data is written out of line, as in generated Part Studios"), and skLineSegment / skPoint / skCircle may
// carry no start / end / position at all. Round 53 left those statements out (the variable lives outside the feature block, so the preset said
// "Variable initialGuess... not found") on the guess that the solver did not need them. Round 54c: that guess was wrong, lines with no
// coordinates collapse and the sketch has no closed region. Now the guess data is found in the pasted text and copied INTO the sketch's own block
// as a local variable (same values, valid name). Only when the data is nowhere in the paste are the statements left out, with a red PROBLEM.
function splitStatements(body) {
  var out = [], depth = 0, start = 0;
  for (var k = 0; k < body.length; k++) {
    var c = body[k];
    if (c === '"' || c === "'") { k = skipString(body, k) - 1; continue; }
    if (c === '/' && body[k + 1] === '/') { var e = body.indexOf('\n', k); k = e < 0 ? body.length : e; continue; }
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ';' && depth === 0) { out.push(body.slice(start, k + 1)); start = k + 1; }
  }
  if (body.slice(start).trim()) out.push(body.slice(start));
  return out;
}
// every "[var|const] initialGuess<...> [is map] = { ... };" anywhere in the pasted text -> { name: "{ ... }" }
function collectGuessDecls(text) {
  var out = {}, re = /(?:\b(?:var|const)\s+)?\b([A-Za-z_]*[iI]nitialGuess\w*)\s*(?:is\s+map\s*)?=\s*(?=\{)/g, m;
  while ((m = re.exec(text)) !== null) {
    var open = text.indexOf('{', m.index + m[0].length - 1), close = matchClose(text, open);
    if (close < 0) continue;
    out[m[1]] = text.slice(open, close + 1);
    re.lastIndex = close;
  }
  return out;
}
function blankStrings(t) { var o = '', k; for (k = 0; k < t.length; k++) { if (t[k] === '"' || t[k] === "'") { var e = skipString(t, k); o += '""'; k = e - 1; } else o += t[k]; } return o; }
function guessNamesIn(body) { var out = [], t = blankStrings(body), re = /\b([A-Za-z_]*[iI]nitialGuess\w*)\b/g, m; while ((m = re.exec(t)) !== null) if (m[1] !== 'skSetInitialGuess' && out.indexOf(m[1]) < 0) out.push(m[1]); return out; }
// body of a sketch -> { body, decls: [{name, text}], missing: [names] }: a guess found in the paste is kept (declared locally), any other is left out
function keepSolverGuess(body, guesses) {
  var names = guessNamesIn(body), decls = [], missing = [];
  if (!names.length) return { body: body, decls: decls, missing: missing };
  names.forEach(function (n) { if (guesses && guesses[n] !== undefined) decls.push({ name: n, text: guesses[n] }); else missing.push(n); });
  var kept = splitStatements(body).map(function one(st) {
    // round 56: Show code puts the guess right after the "{ constraints }" block, so the block and the declaration come as one piece; look past the block
    var lead = /^\s*\{/.exec(st);
    if (lead) { var bc = matchClose(st, lead[0].length - 1); if (bc > 0 && st.slice(bc + 1).trim()) return st.slice(0, bc + 1) + one(st.slice(bc + 1)); }
    // a declaration of a found guess inside the body: the local copy replaces it (one declaration only)
    var dm = /^\s*(?:(?:var|const)\s+)?([A-Za-z_]*[iI]nitialGuess\w*)\s*(?:is\s+map\s*)?=/.exec(st);
    if (dm) return '';
    var refs = guessNamesIn(st);
    if (!refs.length) return st;
    var lostRef = refs.some(function (n) { return missing.indexOf(n) >= 0; });
    if (!lostRef) return st;
    var sv = /^\s*skSolve\s*\(\s*([A-Za-z_]\w*)/.exec(st);
    if (sv) return '\nskSolve(' + sv[1] + ');';
    return '';
  }).join('').trim();
  return { body: kept, decls: decls, missing: missing };
}
function stripSolverGuess(body) { return keepSolverGuess(body, {}).body; } // kept for the old tests: leaves every guess statement out

// ---- offline look at the geometry a redrawn sketch will make (round 54c) ----
function numWithUnit(t) { // "0.5", "2 * inch", "{ 'value' : try(2 * inch) ...}.value" -> meters, or null
  t = t.trim();
  var q = quantityOf(t);
  if (q) return q.kind === 'length' ? q.num * UNITS.inch : q.num;
  var m = new RegExp('^(' + NUM + ')\\s*\\*\\s*(meter|millimeter|centimeter|inch|foot|yard)$').exec(t);
  if (m) return parseFloat(m[1]) * UNITS[m[2]];
  if (new RegExp('^' + NUM + '$').test(t)) return parseFloat(t);
  return null;
}
function readVec2(t) { // "vector(0.1, -0.2) * meter" / "vector(1 * inch, 2 * inch)" -> [x, y] meters or null
  if (!t) return null;
  var m = /^\s*vector\s*\(([\s\S]*)\)\s*(?:\*\s*(meter|millimeter|centimeter|inch|foot|yard))?\s*$/.exec(t);
  if (!m) return null;
  var parts = splitTop(m[1]);
  if (parts.length < 2) return null;
  var k = m[2] ? UNITS[m[2]] : 1, x = numWithUnit(parts[0]), y = numWithUnit(parts[1]);
  if (x === null || y === null) return null;
  return [x * k, y * k];
}
function entryOf(text, key) {
  var o = text.indexOf('{'); if (o < 0) return null;
  var c = matchClose(text, o); if (c < 0) return null;
  var es = parseMapEntries(text.slice(o + 1, c));
  for (var i = 0; i < es.length; i++) if (es[i].key === key) return es[i].value;
  return null;
}
function sketchGeometry(sk) {
  var rep = { rects: 0, circles: 0, segs: 0, openEnds: 0, loops: 0, noCoords: [], hasConstraints: false, entities: 0 };
  if (!sk || !sk.body) return rep;
  var pts = {}, segsList = [];
  function key(p) { return Math.round(p[0] / 1e-4) + ',' + Math.round(p[1] / 1e-4); }
  splitStatements(sk.body).forEach(function (st) {
    var cm = /^\s*(sk[A-Za-z]+)\s*\(\s*[A-Za-z_]\w*\s*,\s*"((?:[^"\\]|\\.)*)"\s*,\s*(\{[\s\S]*\})\s*\)\s*;?\s*$/.exec(st);
    if (!cm) return;
    var fn = cm[1], id = cm[2], map = cm[3];
    if (fn === 'skConstraint') { rep.hasConstraints = true; return; }
    if (fn === 'skRectangle') {
      rep.entities++;
      var a = readVec2(entryOf(map, 'firstCorner')), b = readVec2(entryOf(map, 'secondCorner'));
      if (!a || !b) rep.noCoords.push(id); else rep.rects++;
      return;
    }
    if (fn === 'skCircle') {
      rep.entities++;
      var cc = readVec2(entryOf(map, 'center')), rr = entryOf(map, 'radius');
      if (!cc || rr === null || numWithUnit(rr) === null) rep.noCoords.push(id); else rep.circles++;
      return;
    }
    if (fn === 'skLineSegment' || fn === 'skArc') {
      rep.entities++;
      if (/"construction"\s*:\s*true/.test(map)) return;
      var s1 = readVec2(entryOf(map, 'start')), e1 = readVec2(entryOf(map, 'end'));
      if (!s1 || !e1) { rep.noCoords.push(id); return; }
      rep.segs++; segsList.push({ k: [key(s1), key(e1)], p: [s1, e1] });
      return;
    }
    if (fn === 'skPoint') { rep.entities++; if (!readVec2(entryOf(map, 'position'))) rep.noCoords.push(id); }
  });
  // a closed shape exists when the lines hold a cycle: join the joints (a line end resting on the middle of another line splits it), then
  // keep taking off line ends that touch only one line; whatever is left is a loop. (Round 54c: a plain "every joint has 2 lines" test
  // wrongly failed real floor plans with extra lines hanging off the outline.)
  var raw = segsList, pt = {}, edges = [];
  function addPt(k, p2) { pt[k] = p2; }
  raw.forEach(function (sg) { addPt(sg.k[0], sg.p[0]); addPt(sg.k[1], sg.p[1]); });
  var keys = Object.keys(pt);
  raw.forEach(function (sg) {
    var A = sg.p[0], B = sg.p[1], dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy, onIt = [];
    if (L2 > 1e-12 && raw.length < 800) keys.forEach(function (k) {
      if (k === sg.k[0] || k === sg.k[1]) return;
      var P = pt[k], t = ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / L2;
      if (t <= 0 || t >= 1) return;
      var cx = A[0] + t * dx - P[0], cy = A[1] + t * dy - P[1];
      if (cx * cx + cy * cy < 1e-8) onIt.push({ t: t, k: k });   // within 0.1 mm
    });
    onIt.sort(function (a, b) { return a.t - b.t; });
    var chain = [sg.k[0]].concat(onIt.map(function (o) { return o.k; }), [sg.k[1]]);
    for (var q = 0; q + 1 < chain.length; q++) if (chain[q] !== chain[q + 1]) edges.push([chain[q], chain[q + 1]]);
  });
  var adj = {};
  edges.forEach(function (e) { (adj[e[0]] = adj[e[0]] || []).push(e[1]); (adj[e[1]] = adj[e[1]] || []).push(e[0]); });
  var alive = {}, queue = [];
  Object.keys(adj).forEach(function (k) { alive[k] = adj[k].length; if (alive[k] < 2) queue.push(k); });
  rep.openEnds = queue.length;
  while (queue.length) {
    var kq = queue.pop();
    if (alive[kq] === undefined) continue;
    adj[kq].forEach(function (nb) { if (alive[nb] !== undefined) { alive[nb]--; if (alive[nb] < 2 && alive[nb] >= 0) queue.push(nb); } });
    delete alive[kq];
  }
  rep.cyclic = Object.keys(alive).length >= 3;
  rep.loops = rep.rects + rep.circles + (rep.cyclic ? 1 : 0);
  return rep;
}

// a sketch feature: "var <name> = newSketch(context, id + "FID", { "sketchPlane" : ..., ... }); <drawing calls> skSolve(<name>);"
// The drawing calls are kept as written so the preset can draw the same sketch again on a plane picked in the new model.
function readSketch(block, out) {
  var re = /(?:var\s+)?([A-Za-z_]\w*)\s*=\s*newSketch\s*\(\s*context\s*,\s*id\s*\+\s*"([^"]+)"\s*,\s*\{/g, m = re.exec(block);
  if (!m) return null;
  var open = block.indexOf('{', m.index + m[0].length - 1), close = matchClose(block, open);
  if (close < 0) return null;
  var allOpts = parseMapEntries(block.slice(open + 1, close)), planeEntry = null;
  allOpts.forEach(function (e) { if (e.key === 'sketchPlane') planeEntry = e; });
  var opts = allOpts.filter(function (e) { return e.key && e.key !== 'sketchPlane'; });
  var paren = block.indexOf(')', close), end = block.indexOf(';', paren);
  if (paren < 0 || end < 0) return null;
  var rest = block.slice(end + 1), depth = 0, cut = rest.length;
  for (var k = 0; k < rest.length; k++) {
    var c = rest[k];
    if (c === '"' || c === "'") { k = skipString(rest, k) - 1; continue; }
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') { if (depth === 0) { cut = k; break; } depth--; }
  }
  // the guess may be declared before the newSketch call inside this block (not in "rest"): look at the whole block for the names too
  var raw = rest.slice(0, cut).trim();
  // round 55vars: the converter writes how each size of this sketch follows the variables as one comment line; it is read here and not copied on
  var sizeModel = null;
  raw = raw.replace(/^[ \t]*\/\/ preset-size-model (\{.*\})[ \t]*\r?\n?/m, function (w, js) { try { sizeModel = JSON.parse(js); } catch (er) { sizeModel = null; } return ''; });
  // round 56: the converter writes no sketch constraints (it writes the solved positions), so the ones that tie an arc / circle (its radius, what its
  // center is dimensioned to) come as one comment line; the size plan reads them (sizedSketchBody)
  var ties = null;
  raw = raw.replace(/^[ \t]*\/\/ preset-sketch-ties (\[.*\])[ \t]*\r?\n?/m, function (w, js) { try { ties = JSON.parse(js); } catch (er) { ties = null; } return ''; });
  var kg = keepSolverGuess(raw, (out && out.guesses) || {});
  var geom = kg.body.match(/\bsk(?:LineSegment|Rectangle|Circle|Arc|EllipticalArc|Ellipse|Point|Polyline|Spline|Fit|Text|Image|Intersect|Use|Pattern)\w*\s*\(/g) || [];
  var sk = { varName: m[1], opts: opts, planeText: planeEntry ? planeEntry.value : '', body: kg.body, hasGeom: geom.length > 0, guessDecls: kg.decls, guessMissing: kg.missing, sizeModel: sizeModel, ties: ties };
  sk.geometry = sketchGeometry(sk);
  return sk;
}
function canRedraw(f) { return !!(f.sketchLike && f.sketch && f.sketch.hasGeom); }

// ---------- round 54j: keep / shed list (features, and only the values changed from the tool default) ----------
var TOOL_FALLBACK_NAMES = {
  cabinetShape: 'Cabinet Shape',
  cabinetFaceFrame: 'Face Frame',
  cabinetMidSplit: 'Mid Stile / Rail',
  cabinetInterior: 'Interior',
  cabinetDoorOrDrawer: 'Door / Drawer',
  cabinetCustomPart: 'Custom Part',
  cabinetCountertop: 'Countertop',
  cabinetObstacle: 'Obstacle',
  cabinetPocketHole: 'Pocket Hole',
  cabinetRemoveParts: 'Remove / Split Parts',
  cabinetPanelTool: 'Panel Tool',
  cabinetJobSettings: 'Job Settings'
};
function entryValOf(f, key) {
  if (!f) return null;
  var list = f.entries || f.rows || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].key === key) {
      var raw = list[i].value != null ? String(list[i].value).trim() : (list[i].origExpr != null ? String(list[i].origExpr).trim() : '');
      return raw;
    }
  }
  return null;
}
function unquoteFsString(raw) {
  if (!raw) return null;
  var m = /^"((?:[^"\\]|\\.)*)"$/.exec(String(raw).trim());
  if (!m) return null;
  try { return JSON.parse('"' + m[1] + '"'); } catch (e) { return m[1]; }
}
function resolveCustomPartName(f) {
  var customName = unquoteFsString(entryValOf(f, 'customName'));
  var autoNames = { '': true, 'Custom Part': true, 'Removable Access Panel': true, 'Inset Panel': true, 'Access Panel': true };
  if (customName && !autoNames[customName]) return customName;
  var kind = entryValOf(f, 'customKind') || '';
  if (/\.ACCESS_PANEL\b/.test(kind)) return 'Removable Access Panel';
  if (/\.INSET_PANEL\b/.test(kind)) return 'Inset Panel';
  return customName || 'Custom Part';
}
function cleanFeatureName(nm, f) {
  nm = String(nm == null ? '' : nm).trim();
  nm = nm.replace(/^#cabLabel\s+/, '').replace(/^#cabLabel$/, '');
  nm = nm.replace(/\s*\(#count\)\s*$/, '');
  if (nm === '#phLabel' || /^#phLabel\s*$/.test(nm)) return 'Pocket Hole';
  if (/#cpName\b/.test(nm)) {
    nm = nm.replace(/#cpName\b/g, resolveCustomPartName(f));
  }
  if (/#[A-Za-z_]\w*/.test(nm)) {
    nm = nm.replace(/#([A-Za-z_]\w*)/g, function (all, param) {
      var raw = entryValOf(f, param);
      if (raw != null) {
        var str = unquoteFsString(raw);
        if (str !== null) return str;
        if (/^[A-Za-z_]\w*\.([A-Za-z0-9_]+)$/.test(raw)) return raw.split('.').pop();
        if (/^-?\d+(?:\.\d+)?(?:\s*\*\s*[A-Za-z]+)?$/.test(raw)) return raw.replace(/\s*\*\s*/g, ' ');
      }
      return '';
    }).replace(/\s{2,}/g, ' ').trim();
  }
  if (!nm && f && f.fn && TOOL_FALLBACK_NAMES[f.fn]) return TOOL_FALLBACK_NAMES[f.fn];
  return nm || (f && f.fn ? f.fn : 'Feature');
}
function stripUnusedQueryVars(body) {
  if (!body || body.indexOf('_query') < 0) return body;
  var declRe = /\bvar\s+([A-Za-z_]\w*_query)\s*[;=]/g, m, names = [];
  while ((m = declRe.exec(body)) !== null) if (names.indexOf(m[1]) < 0) names.push(m[1]);
  if (!names.length) return body;
  var lines = body.split(/\r?\n/);
  var unused = {};
  names.forEach(function (nm) {
    var uses = 0, useRe = new RegExp('\\b' + nm + '\\b');
    var declLineRe = new RegExp('^\\s*var\\s+' + nm + '\\s*;\\s*$');
    var assignLineRe = new RegExp('^\\s*(?:var\\s+)?' + nm + '\\s*=');
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      if (declLineRe.test(l) || assignLineRe.test(l)) continue;
      if (useRe.test(l)) uses++;
    }
    if (uses === 0) unused[nm] = true;
  });
  var unusedList = Object.keys(unused);
  if (!unusedList.length) return body;
  var kept = lines.filter(function (l) {
    for (var i = 0; i < unusedList.length; i++) {
      var nm = unusedList[i];
      if (new RegExp('^\\s*var\\s+' + nm + '\\s*;\\s*$').test(l)) return false;
      if (new RegExp('^\\s*(?:var\\s+)?' + nm + '\\s*=').test(l)) return false;
    }
    return true;
  });
  return kept.join('\n').replace(/\{\s*\n\s*\}/g, '');
}
function guardSecondarySketchConstraints(body) {
  if (!body || body.indexOf('skConstraint') < 0) return body;
  var calls = sizeCallsOf(body), out = '', at = 0;
  calls.forEach(function (c) {
    if (c.fn !== 'skConstraint') return;
    var mp = (c.args[2] || '').trim();
    if (!/"external(?:First|Second|Entity1|Entity2)"/.test(mp)) return;
    var before = body.slice(Math.max(0, c.s - 120), c.s);
    if (/isQueryEmpty\s*\(\s*context\s*,/.test(before)) return;
    var ents = parseMapEntries(mp.slice(1, -1));
    var extQs = [];
    ents.forEach(function (e) {
      if (/^external(?:First|Second|Entity1|Entity2)$/.test(e.key) && e.value && e.value.trim()) {
        extQs.push(e.value.trim());
      }
    });
    if (!extQs.length) return;
    var cond = extQs.map(function (q) { return '!isQueryEmpty(context, ' + q + ')'; }).join(' && ');
    out += body.slice(at, c.s) + 'if (' + cond + ') { ' + body.slice(c.s, c.e).trim() + ' }';
    at = c.e;
  });
  return at === 0 ? body : (out + body.slice(at));
}
function describeHostFace(planeExpr, priorSteps) {
  if (!planeExpr || !priorSteps || !priorSteps.length) return null;
  var txt = pickText(planeExpr);
  if (!txt) return null;
  var hits = [];
  priorSteps.forEach(function (st) {
    if (!st || !st.fid || st.kind === 'sketch' || st.sketchLike) return;
    var pos = txt.lastIndexOf(st.fid);
    if (pos >= 0) hits.push({ step: st, pos: pos });
  });
  if (!hits.length) return null;
  hits.sort(function (a, b) { return a.pos - b.pos; });
  var ownerHit = hits[hits.length - 1];
  var owner = ownerHit.step;
  var afterOwner = txt.slice(ownerHit.pos + owner.fid.length);
  var subM = /^(s\d+m\d+|m\d+|side\d+|fin\d+|topOn|top|bot|dutch\d*|cleat\d*|door\d*|drw\d*|shelf\d*|part\d*)/.exec(afterOwner);
  var sub = subM ? subM[1] : '';
  var fallback = '';
  for (var i = 0; i < priorSteps.length; i++) {
    if (priorSteps[i] && priorSteps[i].fn === 'cabinetShape' && priorSteps[i].fid !== owner.fid) {
      fallback = priorSteps[i].fid;
      break;
    }
  }
  if (!fallback && hits.length > 1) fallback = hits[0].step.fid;
  var side = 'ANY';
  if (/polyline0(?:[^0-9]|$)/.test(txt)) side = 'FRONT';
  else if (/polyline2(?:[^0-9]|$)/.test(txt)) side = 'BACK';
  else if (/CAP_FACE/.test(txt)) {
    var isStart = /isStartT/.test(txt);
    if (owner.fn === 'cabinetFaceFrame' || owner.fn === 'cabinetMidSplit') side = isStart ? 'BACK' : 'FRONT';
    else side = isStart ? 'BOTTOM' : 'TOP';
  } else if (owner.fn === 'cabinetFaceFrame' || owner.fn === 'cabinetMidSplit') {
    side = 'FRONT';
  }
  return { owner: owner.fid, sub: sub, fallback: fallback, side: side };
}
var FS_SKETCHFACE = [
  "// v1.4: runtime host-face resolver for secondary sketches drawn on an earlier cabinet part (works under Plan = OWN too)",
  "function FN_sketchFace(context is Context, id is Id, baked is Query, spec is map) returns Query",
  "{",
  "    var bf = [];",
  "    try silent",
  "    {",
  "        bf = evaluateQuery(context, qGeometry(qEntityFilter(baked, EntityType.FACE), GeometryType.PLANE));",
  "    }",
  "    if (size(bf) > 0)",
  "        return bf[0];",
  "    var bodies = [];",
  "    if (spec.owner != \"\" && spec.sub != \"\")",
  "    {",
  "        try silent",
  "        {",
  "            bodies = evaluateQuery(context, qBodyType(qCreatedBy(id + spec.owner + spec.sub, EntityType.BODY), BodyType.SOLID));",
  "        }",
  "    }",
  "    if (size(bodies) == 0 && spec.owner != \"\")",
  "    {",
  "        try silent",
  "        {",
  "            bodies = evaluateQuery(context, qBodyType(qCreatedBy(id + spec.owner, EntityType.BODY), BodyType.SOLID));",
  "        }",
  "    }",
  "    if (size(bodies) == 0 && spec.fallback != \"\")",
  "    {",
  "        try silent",
  "        {",
  "            bodies = evaluateQuery(context, qBodyType(qCreatedBy(id + spec.fallback, EntityType.BODY), BodyType.SOLID));",
  "        }",
  "    }",
  "    if (size(bodies) == 0)",
  "        return qNothing();",
  "    var frontDir;",
  "    for (var b in bodies)",
  "    {",
  "        const oa = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetOpenings\" });",
  "        if (size(oa) > 0 && size(oa[0]) > 0 && oa[0][0].normal is Vector)",
  "        {",
  "            frontDir = oa[0][0].normal;",
  "            break;",
  "        }",
  "    }",
  "    if (!(frontDir is Vector))",
  "    {",
  "        try silent",
  "        {",
  "            const vd = getVariable(context, \"presetFrontDir\");",
  "            if (vd is Vector)",
  "                frontDir = vd;",
  "        }",
  "    }",
  "    var wantDir;",
  "    if (spec.side == \"FRONT\" && frontDir is Vector)",
  "        wantDir = frontDir;",
  "    else if (spec.side == \"BACK\" && frontDir is Vector)",
  "        wantDir = -frontDir;",
  "    else if (spec.side == \"TOP\")",
  "        wantDir = vector(0, 0, 1);",
  "    else if (spec.side == \"BOTTOM\")",
  "        wantDir = vector(0, 0, -1);",
  "    var cen;",
  "    if (!(wantDir is Vector) && (spec.side == \"FRONT\" || spec.side == \"BACK\"))",
  "    {",
  "        var refBodies = bodies;",
  "        if (spec.fallback != \"\")",
  "        {",
  "            const fb = evaluateQuery(context, qBodyType(qCreatedBy(id + spec.fallback, EntityType.BODY), BodyType.SOLID));",
  "            if (size(fb) > 0)",
  "                refBodies = fb;",
  "        }",
  "        var acc = vector(0, 0, 0) * meter;",
  "        for (var rb in refBodies)",
  "            acc += evApproximateCentroid(context, { \"entities\" : rb });",
  "        cen = acc / size(refBodies);",
  "    }",
  "    const allFaces = evaluateQuery(context, qGeometry(qOwnedByBody(qUnion(bodies), EntityType.FACE), GeometryType.PLANE));",
  "    if (size(allFaces) == 0)",
  "        return qNothing();",
  "    var maxA = 0 * meter ^ 2;",
  "    for (var f in allFaces)",
  "        maxA = max(maxA, evArea(context, { \"entities\" : f }));",
  "    var best;",
  "    var bestScore = -1e9;",
  "    for (var f in allFaces)",
  "    {",
  "        const a = evArea(context, { \"entities\" : f });",
  "        if (a < 0.25 * maxA)",
  "            continue;",
  "        var sc = a / meter ^ 2;",
  "        const n = evPlane(context, { \"face\" : f }).normal;",
  "        if (wantDir is Vector)",
  "        {",
  "            const d = dot(n, wantDir);",
  "            if (d < 0.7)",
  "                continue;",
  "            sc = d * 1000 + sc;",
  "        }",
  "        else if (cen != undefined)",
  "        {",
  "            const outSign = dot(n, evApproximateCentroid(context, { \"entities\" : f }) - cen) / meter;",
  "            const dirSign = spec.side == \"BACK\" ? -outSign : outSign;",
  "            sc = dirSign * 100 + sc;",
  "        }",
  "        if (sc > bestScore)",
  "        {",
  "            bestScore = sc;",
  "            best = f;",
  "        }",
  "    }",
  "    if (best != undefined)",
  "        return best;",
  "    for (var f in allFaces)",
  "    {",
  "        if (evArea(context, { \"entities\" : f }) >= maxA * 0.999)",
  "            return f;",
  "    }",
  "    return allFaces[0];",
  "}"
];
function extractQueryDefsFromBody(body) {
  var qdefs = {};
  (body || '').split(/\r?\n/).forEach(function (ln) {
    var m = /^\s*(?:var\s+)?([A-Za-z_]\w*_query)\s*=\s*([\s\S]*?);\s*$/.exec(ln);
    if (m) qdefs[m[1]] = m[2].trim();
  });
  return qdefs;
}
function describeHostEdge(extExpr, qdefs, priorSteps, planFid, localRef, constraintType) {
  if (!extExpr || !priorSteps || !priorSteps.length) return null;
  var inl = inlineQueries(extExpr, qdefs || {});
  var txt = '';
  var qRe = /qCompressed\(1\.0,\s*"((?:[^"\\]|\\.)*)"/g, qm;
  while ((qm = qRe.exec(inl)) !== null) {
    txt += ' ' + pickText('qCompressed(1.0,"' + qm[1] + '",id)');
  }
  if (!txt.trim()) txt = pickText(inl);
  if (!txt || !txt.trim()) return null;

  var isPlanVertex = !!(planFid && txt.indexOf(planFid) >= 0 && /\$VERTEX/.test(txt));
  if (isPlanVertex) {
    var shapeF = null, ffF = null;
    priorSteps.forEach(function (st) {
      if (!st || !st.fid) return;
      if (st.fn === 'cabinetShape') shapeF = st;
      if (st.fn === 'cabinetFaceFrame') ffF = st;
    });
    var vPos = 'LEFT';
    var lr = String(localRef || '').toLowerCase();
    if (/\.right(?:\.|$)/.test(lr)) vPos = 'RIGHT';
    else if (/\.left(?:\.|$)/.test(lr)) vPos = 'LEFT';
    else if (/end\b/.test(txt)) vPos = 'RIGHT';
    return {
      kind: 'VERTEX',
      owner: (ffF && ffF.fid) || (shapeF && shapeF.fid) || '',
      sub: '',
      fallback: (shapeF && shapeF.fid) || '',
      pos: vPos,
      faceSide: 'ANY',
      isPlanRef: true
    };
  }

  var hits = [];
  var origHits = [];
  priorSteps.forEach(function (st) {
    if (!st || !st.fid || st.kind === 'sketch' || st.sketchLike) return;
    var pos = txt.lastIndexOf(st.fid);
    if (pos >= 0) hits.push({ step: st, pos: pos });
    var idxOrig = txt.indexOf('ORIGINAL_DEPENDENCY');
    if (idxOrig >= 0) {
      var p2 = txt.indexOf(st.fid, idxOrig);
      if (p2 >= 0) origHits.push({ step: st, pos: p2 });
    }
  });
  if (!hits.length) return null;
  hits.sort(function (a, b) { return a.pos - b.pos; });
  origHits.sort(function (a, b) { return a.pos - b.pos; });
  var ownerHit = origHits.length ? origHits[0] : hits[hits.length - 1];
  var owner = ownerHit.step;
  var afterOwner = txt.slice(ownerHit.pos + owner.fid.length);
  var subM = /^(s\d+m\d+|m\d+|side\d+|fin\d+|topOn|top|bot|dutch\d*|cleat\d*|door\d*|drw\d*|shelf\d*|part\d*)/.exec(afterOwner);
  var sub = subM ? subM[1] : '';
  var fallback = '';
  for (var i = 0; i < priorSteps.length; i++) {
    if (priorSteps[i] && priorSteps[i].fn === 'cabinetShape' && priorSteps[i].fid !== owner.fid) {
      fallback = priorSteps[i].fid;
      break;
    }
  }
  if (!fallback && hits.length > 1) fallback = hits[0].step.fid;

  var isCoEdge = /\bqCoEdge\s*\(/.test(extExpr);
  var kind = (isCoEdge || /\$EDGE|\$SWEPT_EDGE|\$INTERSECT/.test(txt)) ? 'EDGE' : (/\$VERTEX/.test(txt) ? 'VERTEX' : 'FACE');
  var faceSide = 'ANY';
  if (/polyline0(?:[^0-9]|$)/.test(txt)) faceSide = 'FRONT';
  else if (/polyline2(?:[^0-9]|$)/.test(txt)) faceSide = 'BACK';

  var lrStr = String(localRef || '');
  var isDist = String(constraintType || '').indexOf('DISTANCE') >= 0;
  var posDir = 'ANY';
  if (isDist) {
    if (/\.left(?:\.|$)/i.test(lrStr)) posDir = 'LEFT';
    else if (/\.right(?:\.|$)/i.test(lrStr)) posDir = 'RIGHT';
    else if (/\.top(?:\.|$)/i.test(lrStr)) posDir = 'TOP';
    else if (/\.bottom(?:\.|$)/i.test(lrStr)) posDir = 'BOTTOM';
  }
  if (posDir === 'ANY' && /CAP_FACE/.test(txt)) {
    if (/isStartF/.test(txt)) posDir = 'TOP';
    else if (/isStartT/.test(txt)) posDir = 'BOTTOM';
  }
  if (posDir === 'ANY') {
    if (/line3(?:[^0-9]|$)/.test(txt)) posDir = 'LEFT';
    else if (/line1(?:[^0-9]|$)/.test(txt)) posDir = 'RIGHT';
    else if (/\.right(?:\.|$)/i.test(lrStr)) posDir = 'RIGHT';
    else if (/\.left(?:\.|$)/i.test(lrStr)) posDir = 'LEFT';
    else if (/\.top(?:\.|$)/i.test(lrStr)) posDir = 'TOP';
    else if (/\.bottom(?:\.|$)/i.test(lrStr)) posDir = 'BOTTOM';
  }
  return {
    kind: kind,
    owner: owner.fid,
    sub: sub,
    fallback: fallback,
    pos: posDir,
    faceSide: faceSide,
    isPlanRef: false
  };
}
function upgradeSecondarySketchConstraints(body, fnName, hostPlaneVar, priorSteps, planFid, planOwnExpr) {
  if (!body || body.indexOf('skConstraint') < 0) return { body: body, usedEdge: false };
  // Unwrap any v1.3/v1.4 plain guard without _sketchEdge so we can upgrade cleanly and idempotently
  var work = body.replace(/if\s*\(\s*!isQueryEmpty\(context,[^\n]+?\)\s*\)\s*\{\s*(skConstraint\([^\n]+?\);)\s*\}/g, function (all, inner) {
    return all.indexOf('_sketchEdge(') >= 0 ? all : inner;
  });
  var qdefs = extractQueryDefsFromBody(work);
  var calls = sizeCallsOf(work), out = '', at = 0, usedEdge = false;
  calls.forEach(function (c) {
    if (c.fn !== 'skConstraint') return;
    var mp = (c.args[2] || '').trim();
    if (!/"external(?:First|Second|Entity1|Entity2)"/.test(mp)) return;
    var before = work.slice(Math.max(0, c.s - 180), c.s);
    if (/_sketchEdge\s*\(/.test(before) || /if\s*\(\s*!isQueryEmpty\s*\(\s*context\s*,/.test(before)) return;
    var ents = parseMapEntries(mp.slice(1, -1));
    var localRef = '', cType = '';
    ents.forEach(function (e) {
      if (/^local(?:First|Second|Entity1|Entity2)$/.test(e.key) && e.value) {
        var u = unquoteFsString(e.value);
        if (u && !localRef) localRef = u;
      }
      if (e.key === 'constraintType' && e.value) cType = String(e.value);
    });
    var extDecls = [], conds = [], newEnts = [];
    var idx = 0;
    ents.forEach(function (e) {
      if (/^external(?:First|Second|Entity1|Entity2)$/.test(e.key) && e.value && e.value.trim()) {
        var rawExt = e.value.trim();
        var safeExt = fnName ? rawExt.replace(/\bqCoEdge\s*\(/g, fnName + '_safeCoEdge(context, ') : rawExt;
        var spec = (fnName && hostPlaneVar) ? describeHostEdge(rawExt, qdefs, priorSteps, planFid, localRef, cType) : null;
        if (spec) {
          usedEdge = true;
          var vn = 'extRef_' + (idx++);
          var planOwnVal = planOwnExpr ? planOwnExpr : 'false';
          var specMap = '{ "kind" : ' + jsq(spec.kind) + ', "owner" : ' + jsq(spec.owner) + ', "sub" : ' + jsq(spec.sub) + ', "fallback" : ' + jsq(spec.fallback) + ', "pos" : ' + jsq(spec.pos) + ', "faceSide" : ' + jsq(spec.faceSide) + ', "planOwn" : ' + planOwnVal + ' }';
          extDecls.push('const ' + vn + ' = ' + fnName + '_sketchEdge(context, id, ' + safeExt + ', ' + hostPlaneVar + ', ' + specMap + ');');
          conds.push('!isQueryEmpty(context, ' + vn + ')');
          newEnts.push(jsq(e.key) + ' : ' + vn);
        } else {
          if (safeExt !== rawExt) usedEdge = true;
          conds.push('!isQueryEmpty(context, ' + safeExt + ')');
          newEnts.push(jsq(e.key) + ' : ' + safeExt);
        }
      } else {
        newEnts.push(e.key ? (jsq(e.key) + ' : ' + e.value) : e.value);
      }
    });
    if (!conds.length) return;
    var callTxt = 'skConstraint(' + c.args[0] + ', ' + c.args[1] + ', { ' + newEnts.join(', ') + ' });';
    var rep = extDecls.length
      ? ('{ ' + extDecls.join(' ') + ' if (' + conds.join(' && ') + ') { ' + callTxt + ' } }')
      : ('if (' + conds.join(' && ') + ') { ' + callTxt + ' }');
    out += work.slice(at, c.s) + rep;
    at = c.e;
  });
  var finalBody = at === 0 ? work : (out + work.slice(at));
  // v2.1: also upgrade any already-wrapped v1.5/v2.0 _sketchEdge calls (idempotent)
  if (fnName && finalBody.indexOf(fnName + '_sketchEdge(') >= 0) {
    usedEdge = true;
    finalBody = finalBody.replace(/\bqCoEdge\s*\(/g, fnName + '_safeCoEdge(context, ');
    if (planOwnExpr && planOwnExpr !== 'false') {
      finalBody = finalBody.replace(/"planOwn"\s*:\s*false/g, '"planOwn" : ' + planOwnExpr);
    }
    // Fix DISTANCE constraints on .left/.right that previously got "pos" : "TOP"/"BOTTOM"
    finalBody = finalBody.replace(/("pos"\s*:\s*)"(?:TOP|BOTTOM)"([^\n]*?ConstraintType\.DISTANCE[^\n]*?"local(?:First|Second|Entity1|Entity2)"\s*:\s*"[^"]*\.(left|right)(?:\.|"))/gi, function (all, pfx, mid, side) {
      return pfx + '"' + side.toUpperCase() + '"' + mid;
    });
  }
  // v2.3: keep skSetInitialGuess active under Plan = OWN so DimensionHalfSpace keeps the right side; unwrap any v2.1/v2.2 guard
  finalBody = finalBody.replace(/if\s*\(\s*!\s*\(\s*!isQueryEmpty\s*\(\s*context\s*,\s*definition\.p\d+_planBox\s*\)\s*\)\s*\)\s*\{\s*(skSetInitialGuess\s*\([^;]+\);)\s*\}/g, '$1');
  return { body: finalBody, usedEdge: usedEdge };
}
var FS_SKETCHEDGE = [
  "// v2.3: safe qCoEdge wrapper - qCoEdge(face, edge) evaluates to empty in evaluateQuery(), which caused FN_sketchEdge",
  "// to drop the saved reference and fall back to the wrong edge. Return the resolved edge query directly when present.",
  "function FN_safeCoEdge(context is Context, a is Query, b is Query) returns Query",
  "{",
  "    if (!isQueryEmpty(context, b))",
  "    {",
  "        var be = [];",
  "        try silent { be = evaluateQuery(context, qEntityFilter(b, EntityType.EDGE)); }",
  "        if (size(be) > 0)",
  "            return b;",
  "    }",
  "    if (!isQueryEmpty(context, a) && !isQueryEmpty(context, b))",
  "        return qCoEdge(a, b);",
  "    return qNothing();",
  "}",
  "",
  "// v2.1: runtime external-edge/vertex resolver for secondary sketch constraints (locks sketches onto the cabinet under Plan = OWN)",
  "function FN_sketchEdge(context is Context, id is Id, baked is Query, hostFace is Query, spec is map) returns Query",
  "{",
  "    // v2.3: the saved pick (often a face or vertex the sketch projects) is kept whenever it still finds something, also on your own plan;",
  "    // only when it finds nothing does the edge search below look for a matching edge on the cabinet.",
  "    if (!isQueryEmpty(context, baked))",
  "    {",
  "        var bk = [];",
  "        try silent",
  "        {",
  "            bk = evaluateQuery(context, baked);",
  "        }",
  "        if (size(bk) > 0)",
  "            return baked;",
  "    }",
  "    var bodies = [];",
  "    if (!isQueryEmpty(context, hostFace) && (spec.planOwn == true || spec.faceSide != \"\"))",
  "    {",
  "        try silent",
  "        {",
  "            bodies = evaluateQuery(context, qOwnerBody(hostFace));",
  "        }",
  "    }",
  "    if (size(bodies) == 0 && spec.owner != \"\" && spec.sub != \"\")",
  "    {",
  "        try silent",
  "        {",
  "            bodies = evaluateQuery(context, qBodyType(qCreatedBy(id + spec.owner + spec.sub, EntityType.BODY), BodyType.SOLID));",
  "        }",
  "    }",
  "    if (size(bodies) == 0 && spec.owner != \"\")",
  "    {",
  "        try silent",
  "        {",
  "            bodies = evaluateQuery(context, qBodyType(qCreatedBy(id + spec.owner, EntityType.BODY), BodyType.SOLID));",
  "        }",
  "    }",
  "    if (size(bodies) == 0 && !isQueryEmpty(context, hostFace))",
  "    {",
  "        try silent",
  "        {",
  "            bodies = evaluateQuery(context, qOwnerBody(hostFace));",
  "        }",
  "    }",
  "    if (size(bodies) == 0 && spec.fallback != \"\")",
  "    {",
  "        try silent",
  "        {",
  "            bodies = evaluateQuery(context, qBodyType(qCreatedBy(id + spec.fallback, EntityType.BODY), BodyType.SOLID));",
  "        }",
  "    }",
  "    if (size(bodies) == 0)",
  "        return qNothing();",
  "    var faceNormal = vector(0, -1, 0);",
  "    var hostPlane;",
  "    try silent",
  "    {",
  "        hostPlane = evPlane(context, { \"face\" : hostFace });",
  "        faceNormal = hostPlane.normal;",
  "    }",
  "    var uAxis = cross(vector(0, 0, 1), faceNormal);",
  "    if (norm(uAxis) < 1e-6)",
  "        uAxis = hostPlane is Plane ? hostPlane.x : vector(1, 0, 0);",
  "    else",
  "        uAxis = normalize(uAxis);",
  "    const zAxis = vector(0, 0, 1);",
  "    if (spec.kind == \"VERTEX\")",
  "    {",
  "        var verts = evaluateQuery(context, qOwnedByBody(qUnion(bodies), EntityType.VERTEX));",
  "        if (size(verts) == 0)",
  "            return qNothing();",
  "        var bestV;",
  "        var bestS = -1e9;",
  "        for (var v in verts)",
  "        {",
  "            const pt = evVertexPoint(context, { \"vertex\" : v });",
  "            const uVal = dot(pt, uAxis) / meter;",
  "            const zVal = dot(pt, zAxis) / meter;",
  "            var sc = (spec.pos == \"RIGHT\" ? uVal : -uVal) * 100 - zVal * 10;",
  "            if (hostPlane is Plane)",
  "                sc -= abs(dot(pt - hostPlane.origin, hostPlane.normal) / meter) * 50;",
  "            if (sc > bestS)",
  "            {",
  "                bestS = sc;",
  "                bestV = v;",
  "            }",
  "        }",
  "        return bestV != undefined ? bestV : qNothing();",
  "    }",
  "    var edges = [];",
  "    if (!isQueryEmpty(context, hostFace))",
  "    {",
  "        try silent",
  "        {",
  "            edges = evaluateQuery(context, qGeometry(qAdjacent(hostFace, AdjacencyType.EDGE, EntityType.EDGE), GeometryType.LINE));",
  "        }",
  "    }",
  "    if (size(edges) == 0)",
  "        edges = evaluateQuery(context, qGeometry(qOwnedByBody(qUnion(bodies), EntityType.EDGE), GeometryType.LINE));",
  "    if (size(edges) == 0)",
  "        return qNothing();",
  "    const wantVert = spec.pos == \"LEFT\" || spec.pos == \"RIGHT\";",
  "    const wantHoriz = spec.pos == \"TOP\" || spec.pos == \"BOTTOM\";",
  "    var bestE;",
  "    var bestScore = -1e9;",
  "    for (var e in edges)",
  "    {",
  "        const ln = evLine(context, { \"edge\" : e });",
  "        const dz = abs(dot(ln.direction, zAxis));",
  "        if (wantVert && dz < 0.7)",
  "            continue;",
  "        if (wantHoriz && dz > 0.3)",
  "            continue;",
  "        const mid = evEdgeTangentLine(context, { \"edge\" : e, \"parameter\" : 0.5 }).origin;",
  "        var sc = 0;",
  "        if (spec.pos == \"TOP\")",
  "            sc = dot(mid, zAxis) / meter * 100;",
  "        else if (spec.pos == \"BOTTOM\")",
  "            sc = -dot(mid, zAxis) / meter * 100;",
  "        else if (spec.pos == \"RIGHT\")",
  "            sc = dot(mid, uAxis) / meter * 100;",
  "        else if (spec.pos == \"LEFT\")",
  "            sc = -dot(mid, uAxis) / meter * 100;",
  "        if (hostPlane is Plane)",
  "            sc -= abs(dot(mid - hostPlane.origin, hostPlane.normal) / meter) * 200;",
  "        try silent",
  "        {",
  "            sc += evLength(context, { \"entities\" : e }) / meter * 5;",
  "        }",
  "        if (sc > bestScore)",
  "        {",
  "            bestScore = sc;",
  "            bestE = e;",
  "        }",
  "    }",
  "    return bestE != undefined ? bestE : qNothing();",
  "}"
];
var FS_MIRRORORIGIN = [
  "// v2.3: resilient mirror mate-connector (exact vertical symmetry midplane on cabinet back; survives Cabinet Shape changes and Plan = OWN)",
  "function FN_mirrorOrigin(context is Context, id is Id, mcId is Id, baked is Query, cabShapeFid is string, planOwn is boolean)",
  "{",
  "    var edgeQ = qNothing();",
  "    if (!planOwn && !isQueryEmpty(context, baked))",
  "    {",
  "        var bk = [];",
  "        try silent",
  "        {",
  "            bk = evaluateQuery(context, baked);",
  "        }",
  "        if (size(bk) > 0)",
  "            edgeQ = baked;",
  "    }",
  "    if (isQueryEmpty(context, edgeQ))",
  "    {",
  "        const cabBodies = evaluateQuery(context, qBodyType(qCreatedBy(id + cabShapeFid, EntityType.BODY), BodyType.SOLID));",
  "        const allPresetBodies = evaluateQuery(context, qBodyType(qCreatedBy(id, EntityType.BODY), BodyType.SOLID));",
  "        var frontDir;",
  "        for (var b in allPresetBodies)",
  "        {",
  "            const oa = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetOpenings\" });",
  "            if (size(oa) > 0 && size(oa[0]) > 0 && oa[0][0].normal is Vector)",
  "            {",
  "                frontDir = oa[0][0].normal;",
  "                break;",
  "            }",
  "        }",
  "        if (!(frontDir is Vector))",
  "        {",
  "            try silent",
  "            {",
  "                const vd = getVariable(context, \"presetFrontDir\");",
  "                if (vd is Vector)",
  "                    frontDir = vd;",
  "            }",
  "        }",
  "        var hostF = qNothing();",
  "        if (frontDir is Vector && size(cabBodies) > 0)",
  "        {",
  "            const wantDir = -normalize(frontDir);",
  "            var bestArea = -1;",
  "            for (var f in evaluateQuery(context, qGeometry(qOwnedByBody(qUnion(cabBodies), EntityType.FACE), GeometryType.PLANE)))",
  "            {",
  "                const fp = evPlane(context, { \"face\" : f });",
  "                if (dot(fp.normal, wantDir) > 0.95)",
  "                {",
  "                    const ar = evArea(context, { \"entities\" : f }) / (meter * meter);",
  "                    if (ar > bestArea)",
  "                    {",
  "                        bestArea = ar;",
  "                        hostF = f;",
  "                    }",
  "                }",
  "            }",
  "        }",
  "        if (isQueryEmpty(context, hostF))",
  "            hostF = FN_sketchFace(context, id, qNothing(), { \"owner\" : cabShapeFid, \"sub\" : \"\", \"fallback\" : cabShapeFid, \"side\" : \"BACK\" });",
  "        if (!isQueryEmpty(context, hostF))",
  "            edgeQ = FN_sketchEdge(context, id, qNothing(), hostF, { \"kind\" : \"EDGE\", \"owner\" : cabShapeFid, \"sub\" : \"\", \"fallback\" : cabShapeFid, \"pos\" : \"TOP\", \"faceSide\" : \"BACK\", \"planOwn\" : true });",
  "    }",
  "    if (isQueryEmpty(context, edgeQ))",
  "        edgeQ = baked;",
  "    const ln = evEdgeTangentLine(context, { \"edge\" : qNthElement(edgeQ, 0), \"parameter\" : 0.5 });",
  "    var xAxis = vector(0, 0, 1);",
  "    if (abs(dot(xAxis, ln.direction)) > 0.9)",
  "        xAxis = vector(1, 0, 0);",
  "    xAxis = normalize(xAxis - dot(xAxis, ln.direction) * ln.direction);",
  "    opMateConnector(context, mcId, { \"coordSystem\" : coordSystem(ln.origin, xAxis, ln.direction) });",
  "}"
];
function wrapMirrorOriginCode(code, fnName, cabShapeFid, planOwnExpr) {
  if (!code || !fnName || !cabShapeFid) return { code: code, used: false };
  if (code.indexOf('mirror(') < 0) return { code: code, used: false };
  if (code.indexOf(fnName + '_mirrorOrigin(') >= 0) return { code: code, used: true };
  if (code.indexOf('mateConnector(') < 0) return { code: code, used: false };
  var used = false;
  var out = code.replace(/mateConnector\s*\(\s*context\s*,\s*(id\s*\+\s*"[^"]+")\s*,\s*\{[^\n]*"originType"\s*:\s*OriginCreationType\.ON_ENTITY\s*,\s*"originQuery"\s*:\s*(qUnion\(\[[^\]]*qCompressed\([^\)]*\)[^\]]*\]\))\s*,\s*"entityInferenceType"\s*:\s*EntityInferenceType\.MID_POINT[^\n]*\}\s*\);/g, function (all, mcIdExpr, origQ) {
    used = true;
    return fnName + '_mirrorOrigin(context, id, ' + mcIdExpr + ', ' + origQ + ', ' + jsq(cabShapeFid) + ', ' + (planOwnExpr || 'false') + ');';
  });
  return { code: out, used: used };
}
var FS_SPLITREF = [
"// v2.3: Remove / Split Parts picks on a cabinet side carry that side's build history (side3, side3clip ...), which can miss on your own",
"// plan when the sides are numbered or clipped differently. Under Plan = My own sketch the part to split is then found by its role",
"// (Back, Finished End ...), and the split face / side pick are found again on that part by where they sit on it.",
"function FN_partRole(context is Context, b is Query) returns string",
"{",
"    var role = \"\";",
"    try silent",
"    {",
"        const at = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetPart\" });",
"        if (size(at) > 0 && at[0].partType is string)",
"            role = at[0].partType;",
"    }",
"    return role;",
"}",
"function FN_splitPart(context is Context, id is Id, baked is Query, cabShapeFid is string, role is string, planOwn is boolean) returns Query",
"{",
"    if (!planOwn || role == \"\")",
"        return baked;",
"    var bk = [];",
"    try silent",
"    {",
"        bk = evaluateQuery(context, baked);",
"    }",
"    if (size(bk) > 0)",
"    {",
"        var same = true;",
"        for (var b in bk)",
"            if (FN_partRole(context, b) != role)",
"                same = false;",
"        if (same)",
"            return baked;",
"    }",
"    var found = [];",
"    try silent",
"    {",
"        for (var b in evaluateQuery(context, qBodyType(qCreatedBy(id + cabShapeFid, EntityType.BODY), BodyType.SOLID)))",
"            if (FN_partRole(context, b) == role)",
"                found = append(found, b);",
"    }",
"    if (size(found) > 0)",
"        return qUnion(found);",
"    return baked;",
"}",
"function FN_splitRef(context is Context, id is Id, baked is Query, targets is Query, kind is string, planOwn is boolean) returns Query",
"{",
"    if (!planOwn)",
"        return baked;",
"    const tg = evaluateQuery(context, qBodyType(targets, BodyType.SOLID));",
"    if (size(tg) == 0)",
"        return baked;",
"    try silent",
"    {",
"        const bk = evaluateQuery(context, baked);",
"        if (size(bk) > 0)",
"        {",
"            var onT = 0;",
"            for (var b in bk)",
"            {",
"                const ob = evaluateQuery(context, qOwnerBody(b));",
"                for (var o in ob)",
"                    for (var t in tg)",
"                        if (o.transientId == t.transientId)",
"                            onT += 1;",
"            }",
"            if (onT > 0)",
"                return baked;",
"        }",
"    }",
"    const zAx = vector(0, 0, 1);",
"    var ups = [];",
"    for (var f in evaluateQuery(context, qGeometry(qOwnedByBody(qUnion(tg), EntityType.FACE), GeometryType.PLANE)))",
"    {",
"        const fp = evPlane(context, { \"face\" : f });",
"        if (dot(fp.normal, zAx) > 0.99)",
"        {",
"            const fb = evBox3d(context, { \"topology\" : f, \"tight\" : true });",
"            ups = append(ups, { \"f\" : f, \"z\" : (fb.minCorner[2] + fb.maxCorner[2]) / 2, \"a\" : evArea(context, { \"entities\" : f }) });",
"        }",
"    }",
"    if (size(ups) == 0)",
"        return baked;",
"    // the highest upward face is the top of the tall part (the side to remove); the next one down is the step the split is made at",
"    var hi = 0;",
"    for (var k = 1; k < size(ups); k += 1)",
"        if (ups[k].z > ups[hi].z + 1e-5 * meter || (abs(ups[k].z - ups[hi].z) <= 1e-5 * meter && ups[k].a > ups[hi].a))",
"            hi = k;",
"    if (kind != \"AT\")",
"        return ups[hi].f;",
"    var st = -1;",
"    for (var k = 0; k < size(ups); k += 1)",
"    {",
"        if (ups[k].z >= ups[hi].z - 1e-4 * meter)",
"            continue;",
"        if (st < 0 || ups[k].z > ups[st].z + 1e-5 * meter || (abs(ups[k].z - ups[st].z) <= 1e-5 * meter && ups[k].a > ups[st].a))",
"            st = k;",
"    }",
"    if (st < 0)",
"        return baked;",
"    return ups[st].f;",
"}"
];

// v2.3: role of the part a Remove / Split Parts step splits (Dinette: the Back, side3 in the saved build)
function splitTargetRole(targetsExpr) {
  if (/side3(sk|clip)?\b/.test(targetsExpr) || /side3/.test(targetsExpr)) {
    // side index alone is not a role; the Dinette's split part is its Back
  }
  return '';
}
function wrapSplitCode(code, fnName, cabShapeFid, planOwnExpr, role) {
  if (!code || !fnName || !cabShapeFid) return { code: code, used: false };
  if (code.indexOf('cabinetRemoveParts(') < 0) return { code: code, used: false };
  if (!/"splitParts"\s*:\s*true/.test(code)) return { code: code, used: false };
  if (code.indexOf(fnName + '_splitRef(') >= 0 || code.indexOf(fnName + '_splitPart(') >= 0) return { code: code, used: true };
  var po = planOwnExpr || 'false';
  var out = code;
  var tm = /"splitTargets"\s*:\s*(qUnion\(\[[^\]]*\]\))/.exec(out);
  if (!tm) return { code: out, used: false };
  var used = false;
  var targetsExpr = tm[1];
  if (role) {
    out = out.replace(tm[0], '"splitTargets" : ' + fnName + '_splitPart(context, id, ' + targetsExpr + ', ' + JSON.stringify(cabShapeFid) + ', ' + JSON.stringify(role) + ', ' + po + ')');
    used = true;
    tm = /"splitTargets"\s*:\s*([^\n]*?)(?:,\s*$)/m.exec(out);
    targetsExpr = fnName + '_splitPart(context, id, ' + targetsExpr + ', ' + JSON.stringify(cabShapeFid) + ', ' + JSON.stringify(role) + ', ' + po + ')';
  }
  ['splitAt', 'splitSide'].forEach(function (k) {
    var re = new RegExp('"' + k + '"\\s*:\\s*(qUnion\\(\\[[^\\]]*\\]\\))');
    var m = re.exec(out);
    if (!m) return;
    used = true;
    var call = fnName + '_splitRef(context, id, ' + m[1] + ', ' + targetsExpr + ', ' + JSON.stringify(k === 'splitAt' ? 'AT' : 'SIDE') + ', ' + po + ')';
    out = out.replace(m[0], '"' + k + '" : ' + call);
  });
  return { code: out, used: used };
}
function splitRoleFor(code, presetName) {
  // the saved split target names the side by its build number; the role comes from the preset: the Dinette splits its Back
  if (/dinette/i.test(presetName || '') || /dinette/i.test(code.slice(0, 3000))) return 'BACK';
  return '';
}

var FS_PANELOWN = [
  "// v2.3: Panel Tool helpers for Plan = OWN (filters stale dutchmen/extends, drops cushion-top slivers, rescues missing Finished Panel)",
  "function FN_prepPanelTool(context is Context, def is map, planOwn is boolean) returns map",
  "{",
  "    if (!planOwn)",
  "        return def;",
  "    var out = def;",
  "    if (out.dutchmen is array)",
  "    {",
  "        var dk = [];",
  "        for (var dm in out.dutchmen)",
  "        {",
  "            var dn = 0;",
  "            try silent { dn = size(evaluateQuery(context, dm.dutchFaces)); }",
  "            if (dn == 2)",
  "                dk = append(dk, dm);",
  "        }",
  "        out.dutchmen = dk;",
  "    }",
  "    if (out.panelExtends is array)",
  "    {",
  "        var peList = [];",
  "        for (var pe in out.panelExtends)",
  "        {",
  "            var ok = false;",
  "            try silent { ok = !isQueryEmpty(context, pe.extFace); }",
  "            if (ok)",
  "                peList = append(peList, pe);",
  "        }",
  "        out.panelExtends = peList;",
  "    }",
  "    return out;",
  "}",
  "",
  "function FN_hasFinishedPanel(context is Context, id is Id) returns boolean",
  "{",
  "    for (var b in evaluateQuery(context, qBodyType(qCreatedBy(id, EntityType.BODY), BodyType.SOLID)))",
  "    {",
  "        const pa = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetPart\" });",
  "        if (size(pa) > 0 && pa[0].partType == \"FINISHED_PANEL\")",
  "            return true;",
  "    }",
  "    return false;",
  "}",
  "",
  "function FN_dropTopSlivers(context is Context, id is Id, planOwn is boolean)",
  "{",
  "    if (!planOwn)",
  "        return;",
  "    try silent",
  "    {",
  "        const presetSolids = evaluateQuery(context, qBodyType(qCreatedBy(id, EntityType.BODY), BodyType.SOLID));",
  "        var cushTop = undefined;",
  "        for (var b in presetSolids)",
  "        {",
  "            const na = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetPartName\" });",
  "            if (size(na) > 0 && na[0] is string && match(na[0], \".*Cushion Topper.*\").hasMatch)",
  "            {",
  "                const bb = evBox3d(context, { \"topology\" : b, \"tight\" : true });",
  "                cushTop = bb.maxCorner[2];",
  "            }",
  "        }",
  "        if (cushTop == undefined)",
  "            return;",
  "        var del = [];",
  "        for (var b in presetSolids)",
  "        {",
  "            const pa = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetPart\" });",
  "            if (size(pa) > 0 && (pa[0].partType == \"FINISHED_END\" || pa[0].partType == \"FINISHED_PANEL\"))",
  "            {",
  "                const bb = evBox3d(context, { \"topology\" : b, \"tight\" : true });",
  "                if (bb.minCorner[2] > cushTop - 0.01 * inch)",
  "                    del = append(del, b);",
  "            }",
  "        }",
  "        if (size(del) > 0)",
  "            opDeleteBodies(context, id + \"dropTopSlivers\", { \"entities\" : qUnion(del) });",
  "    }",
  "}",
  "",
  "function FN_finishPanel(context is Context, id is Id, planOwn is boolean)",
  "{",
  "    if (!planOwn || FN_hasFinishedPanel(context, id))",
  "        return;",
  "    try silent",
  "    {",
  "        var endL = undefined;",
  "        var bestTop = -1e9 * meter;",
  "        var solids = evaluateQuery(context, qBodyType(qCreatedBy(id, EntityType.BODY), BodyType.SOLID));",
  "        for (var b in solids)",
  "        {",
  "            const pa = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetPart\" });",
  "            if (size(pa) > 0 && pa[0].partType == \"FINISHED_END\")",
  "            {",
  "                const bb = evBox3d(context, { \"topology\" : b, \"tight\" : true });",
  "                if (bb.maxCorner[2] > bestTop)",
  "                {",
  "                    bestTop = bb.maxCorner[2];",
  "                    endL = b;",
  "                }",
  "            }",
  "        }",
  "        if (endL == undefined)",
  "            return;",
  "        var cen = vector(0, 0, 0) * meter;",
  "        var n = 0;",
  "        for (var b in solids)",
  "        {",
  "            cen += evApproximateCentroid(context, { \"entities\" : b });",
  "            n += 1;",
  "        }",
  "        cen = cen / n;",
  "        var inner = undefined;",
  "        var bestD = 0 * meter * meter;",
  "        for (var f in evaluateQuery(context, qGeometry(qOwnedByBody(endL, EntityType.FACE), GeometryType.PLANE)))",
  "        {",
  "            const pl = evPlane(context, { \"face\" : f });",
  "            if (abs(pl.normal[2]) > 0.1)",
  "                continue;",
  "            const c = evApproximateCentroid(context, { \"entities\" : f });",
  "            const d = dot(pl.normal, cen - c);",
  "            if (d > 0 * meter && evArea(context, { \"entities\" : f }) > bestD)",
  "            {",
  "                bestD = evArea(context, { \"entities\" : f });",
  "                inner = f;",
  "            }",
  "        }",
  "        if (inner == undefined)",
  "            return;",
  "        const ipl = evPlane(context, { \"face\" : inner });",
  "        opExtrude(context, id + \"finishPanel\", { \"entities\" : inner, \"direction\" : ipl.normal, \"endBound\" : BoundingType.BLIND, \"endDepth\" : 0.25 * inch });",
  "        const panel = qCreatedBy(id + \"finishPanel\", EntityType.BODY);",
  "        if (isQueryEmpty(context, panel))",
  "            return;",
  "        var stepZ = undefined;",
  "        for (var b in solids)",
  "        {",
  "            const pa = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetPart\" });",
  "            if (size(pa) == 0 || !(pa[0].partType == \"STILE\" || pa[0].partType == \"RAIL\" || pa[0].partType == \"MID_RAIL\"))",
  "                continue;",
  "            const bb = evBox3d(context, { \"topology\" : b, \"tight\" : true });",
  "            if (bb.maxCorner[2] - bb.minCorner[2] > 1.0 * inch)",
  "                continue;",
  "            if (bb.minCorner[2] < 1 * inch || bb.maxCorner[2] > bestTop - 1 * inch)",
  "                continue;",
  "            if (stepZ == undefined || bb.maxCorner[2] > stepZ)",
  "                stepZ = bb.maxCorner[2];",
  "        }",
  "        if (stepZ != undefined)",
  "        {",
  "            const pb = evBox3d(context, { \"topology\" : panel, \"tight\" : true });",
  "            if (pb.minCorner[2] < stepZ - 0.01 * inch)",
  "            {",
  "                fCuboid(context, id + \"finishPanelCut\", { \"corner1\" : vector(pb.minCorner[0] - 1 * inch, pb.minCorner[1] - 1 * inch, pb.minCorner[2] - 1 * inch), \"corner2\" : vector(pb.maxCorner[0] + 1 * inch, pb.maxCorner[1] + 1 * inch, stepZ) });",
  "                opBoolean(context, id + \"finishPanelTrim\", { \"targets\" : panel, \"tools\" : qCreatedBy(id + \"finishPanelCut\", EntityType.BODY), \"operationType\" : BooleanOperationType.SUBTRACTION });",
  "            }",
  "        }",
  "        var hits = [];",
  "        for (var c in evCollision(context, { \"tools\" : panel, \"targets\" : qSubtraction(qUnion(solids), panel) }))",
  "        {",
  "            if (c[\"type\"] == ClashType.INTERFERE || c[\"type\"] == ClashType.TARGET_IN_TOOL || c[\"type\"] == ClashType.TOOL_IN_TARGET)",
  "                hits = append(hits, c.targetBody);",
  "        }",
  "        if (size(hits) > 0)",
  "        {",
  "            try silent",
  "            {",
  "                opBoolean(context, id + \"finishPanelRoom\", { \"targets\" : panel, \"tools\" : qUnion(hits), \"operationType\" : BooleanOperationType.SUBTRACTION, \"keepTools\" : true });",
  "            }",
  "        }",
  "        if (!isQueryEmpty(context, panel))",
  "        {",
  "            setProperty(context, { \"entities\" : panel, \"propertyType\" : PropertyType.NAME, \"value\" : \"Finished Panel\" });",
  "            setAttribute(context, { \"entities\" : panel, \"name\" : \"cabinetPart\", \"attribute\" : { \"partType\" : \"FINISHED_PANEL\", \"edgeIndex\" : -1, \"facePriority\" : 0 } });",
  "        }",
  "    }",
  "}"
];

function wrapPanelToolCode(code, fnName, planOwnExpr) {
  if (!code || !fnName || !planOwnExpr || planOwnExpr === 'false') return { code: code, used: false };
  if (code.indexOf('cabinetPanelTool(') < 0) return { code: code, used: false };
  if (code.indexOf(fnName + '_prepPanelTool(') >= 0) return { code: code, used: true };
  var po = planOwnExpr;
  var fids = [];
  var out = code.replace(/([ \t]*)cabinetPanelTool\(context,\s*id \+ "([^"]+)",\s*presetStageDef\);/g, function (all, ind, fid) {
    fids.push(fid);
    return ind + 'presetStageDef = ' + fnName + '_prepPanelTool(context, presetStageDef, ' + po + ');\n' +
      ind + 'cabinetPanelTool(context, id + "' + fid + '", presetStageDef);';
  });
  if (!fids.length) return { code: code, used: false };
  var lastFid = fids[fids.length - 1];
  fids.forEach(function (fid) {
    var colRe = new RegExp('([ \\t]*)' + escRe(fnName) + '_collect\\(context,\\s*id \\+ "' + escRe(fid) + '",\\s*"([^"]*)"\\);');
    out = out.replace(colRe, function (all, ind, lbl) {
      var rep = ind + fnName + '_collect(context, id + "' + fid + '", "' + lbl + '");';
      if (fid === lastFid) {
        rep += '\n' + ind + fnName + '_dropTopSlivers(context, id, ' + po + ');\n';
      }
      return rep;
    });
  });
  return { code: out, used: true };
}
var SCALAR_KINDS = { length: 1, angle: 1, int: 1, number: 1, bool: 1, string: 1, enum: 1 };
function isScalarRow(row) { return !!(row && SCALAR_KINDS[row.kind]); }
// true when this value is not known to be the tool's default (changed, or we have no default to compare)
function isChangedFromDefault(row) { return isScalarRow(row) && row.isDefault !== true && !row.offByToggle && !row.internal; } // round 56: a value whose switch is off is not "changed"; round 57: nor an internal one
// round 57: what the page lists under "Values changed from the default": the changed ones, plus an input that is in use (switched on by a value you
// changed) even when it still holds the tool's default
function isListed(row) { return isChangedFromDefault(row) || !!(row && row.activeInput && isScalarRow(row) && !row.internal && !row.offByToggle); }
// the value the way the dialog words it ("From bottom"), for the page's list
function valueNice(row) {
  var c = row && row.cls || {};
  if (c.kind === 'enum' && row.valueShown) return row.valueShown;
  if (c.kind === 'bool') return c.val ? 'on' : 'off';
  return displayValue(row);
}
function niceCaption(row, featureName) {
  if (row && row.itemRow) return row.caption + ' = ' + valueNice(row);
  var lab = row && row.niceName ? row.niceName : overrideCaption(row, featureName).replace(/ = .*$/, '');
  return lab + ' = ' + valueNice(row);
}
function displayValue(row) {
  var c = row && row.cls || {};
  if (c.kind === 'length' && c.q) return trim6(c.q.num) + ' in';
  if (c.kind === 'angle' && c.q) return trim6(c.q.num) + ' deg';
  if ((c.kind === 'int' || c.kind === 'number') && c.q) return trim6(c.q.num);
  if (c.kind === 'bool') return c.val ? 'true' : 'false';
  if (c.kind === 'string') return c.val === '' ? '(empty)' : String(c.val);
  if (c.kind === 'enum') return String(c.member || '');
  var t = String(row && row.text || '').replace(/\s+/g, ' ');
  return t.length > 60 ? t.slice(0, 57) + '...' : t;
}
function overrideCaption(row, featureName) {
  var lab = (row && row.label) || (row && row.key) || '';
  var prefix = (featureName || '') + ' - ';
  if (prefix !== ' - ' && lab.indexOf(prefix) === 0) lab = lab.slice(prefix.length);
  if (!lab) lab = row && row.key || '';
  return lab + ' = ' + displayValue(row);
}



// ---------- offline check: names the generated code uses but never defines (round 53: "Variable initialGuess... not found") ----------
var FS_KEYWORDS = ['var','const','if','else','for','in','while','return','true','false','undefined','is','try','catch','silent','throw','function','new','continue','break','export','import','annotation','precondition','predicate','enum','type','as','returns','definition','context','id','const'];
// names that come from the FeatureScript standard library (units, enums, constants) - the ones generated presets legitimately use bare
var FS_STD = ['inch','inches','meter','millimeter','centimeter','foot','yard','degree','degrees','radian','unitless','second','PI','EntityType','GeometryType','BodyType','Query','ValueWithUnits','Context','Id','map','array','string','number','boolean','Vector','Plane','function','MeasureUnit',
  'BooleanOperationType','ExtendType','SubfeatureId','ErrorStringEnum','ToolBodyType','NewBodyOperationType','SketchProjectionType','Mirror','Offset'];
function undefinedNames(code, knownEnums, extraKnown) {
  // 1. blank out strings and comments, so only code is looked at
  var t = '', k, c;
  for (k = 0; k < code.length; k++) {
    c = code[k];
    if (c === '"' || c === "'") { var e = skipString(code, k); t += '""'; k = e - 1; continue; }
    if (c === '/' && code[k + 1] === '/') { while (k < code.length && code[k] !== '\n') k++; t += '\n'; continue; }
    if (c === '/' && code[k + 1] === '*') { var e2 = code.indexOf('*/', k + 2); k = e2 < 0 ? code.length : e2 + 1; t += ' '; continue; }
    t += c;
  }
  t = t.replace(/^\s*FeatureScript[^;]*;/, '').replace(/\bimport\s*\([^)]*\)\s*;?/g, '');
  var em, ere = /\benum\s+[A-Za-z_]\w*\s*\{/g;                     // enum members are declared inside "enum Name { ... }"
  while ((em = ere.exec(t))) { var ob = t.indexOf('{', em.index), cb = matchClose(t, ob); if (cb > 0) { t = t.slice(0, ob + 1) + t.slice(ob + 1, cb).replace(/[^\n]/g, ' ') + t.slice(cb); ere.lastIndex = ob + 1; } }
  // 2. what is declared anywhere in the code
  var declared = {}, m, re;
  re = /\b(?:var|const|function|enum|export\s+enum|export\s+function|export\s+const|predicate)\s+([A-Za-z_]\w*)/g;
  while ((m = re.exec(t))) declared[m[1]] = true;
  re = /\b([A-Za-z_]\w*)\s+is\s+[A-Za-z_]/g;                      // parameters: "context is Context", "definition is map"
  while ((m = re.exec(t))) declared[m[1]] = true;
  re = /\bfunction\s*\(([^)]*)\)/g;                                 // untyped parameters of a function literal
  while ((m = re.exec(t))) m[1].split(',').forEach(function (p) { p = p.trim().split(/\s+/)[0]; if (p) declared[p] = true; });
  re = /\bcatch\s*\(\s*([A-Za-z_]\w*)\s*\)/g;
  while ((m = re.exec(t))) declared[m[1]] = true;
  re = /\bfor\s*\(\s*(?:var\s+)?([A-Za-z_]\w*)\s+in\b/g;
  while ((m = re.exec(t))) declared[m[1]] = true;
  re = /\bfor\s*\(\s*(?:var\s+)?([A-Za-z_]\w*)\s*,\s*(?:var\s+)?([A-Za-z_]\w*)\s+in\b/g;
  while ((m = re.exec(t))) { declared[m[1]] = true; declared[m[2]] = true; }
  re = /\bfor\s*\(\s*var\s+([A-Za-z_]\w*)\s*=/g;
  while ((m = re.exec(t))) declared[m[1]] = true;
  // enums written in "enum Name { ... }" blocks declare their member names after a dot: those are skipped below (preceded by a dot)
  var known = {}; FS_KEYWORDS.concat(FS_STD, knownEnums || [], extraKnown || []).forEach(function (n) { known[n] = true; });
  // 3. every bare name (not a call, not after a dot or ::, not before ::, not a map key before a colon) must be declared or known
  var bad = {}, line = 1, last = 0;
  re = /[A-Za-z_]\w*|\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|\n/g;
  while ((m = re.exec(t))) {
    var w = m[0], p = m.index;
    if (w === '\n') { line++; continue; }
    if (/^\d/.test(w)) continue;
    var before = t.slice(Math.max(0, p - 4), p).replace(/\s+$/, ''), after = t.slice(p + w.length, p + w.length + 3);
    if (/\b(?:is|as)$/.test(before)) continue;                       // a type name after "is" / "as"
    if (/\.$/.test(before) || /::$/.test(before) || /^\s*::/.test(after)) continue;
    if (/^\s*\(/.test(after)) continue;                              // a call: functions are not checked here
    if (declared[w] || known[w]) continue;
    // "EnumName.MEMBER" with an enum the studios or imported presets define (CabinetType.BASE, sofaFasciaSketchUse.OWN ...)
    if (/^\s*\./.test(after) && (/^[A-Z]/.test(w) || /^\s*\.[A-Z][A-Z0-9_]*\b/.test(t.slice(p + w.length, p + w.length + 40)))) continue;
    // an annotation map key written without quotes (e.g. { "Name" : ... } is quoted, so nothing to skip) - unit names
    if (/^(sqrt|meter|millimeter|centimeter|inch|inches|foot|yard|degree|degrees|radian|unitless|second)$/.test(w)) continue;
    if (!bad[w]) bad[w] = line;
  }
  return Object.keys(bad).map(function (n) { return { name: n, line: bad[n] }; });
}

// ---------- tables built from our own studios (enum members, dialog pick filters) ----------
var DEFAULT_FILTER = '(EntityType.VERTEX) || (EntityType.EDGE) || (EntityType.FACE) || (EntityType.BODY)';


// ---------- reading compressed queries ("&1d2$eJx..." = hex length, then base64 of a zlib stream) ----------
// a small inflate (no libraries), so the page can see which tool a compressed pick points at
function inflateZlib(u8) {
  var pos = 2, bitBuf = 0, bitCnt = 0, out = [];
  function bits(n) { while (bitCnt < n) { bitBuf |= u8[pos++] << bitCnt; bitCnt += 8; } var v = bitBuf & ((1 << n) - 1); bitBuf >>>= n; bitCnt -= n; return v; }
  function build(lengths) {
    var count = new Array(16).fill(0), offs = new Array(16).fill(0), syms = [], i;
    for (i = 0; i < lengths.length; i++) count[lengths[i]]++;
    count[0] = 0;
    for (i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
    for (i = 0; i < lengths.length; i++) if (lengths[i]) syms[offs[lengths[i]]++] = i;
    return { count: count, syms: syms };
  }
  function decode(h) {
    var code = 0, first = 0, index = 0;
    for (var len = 1; len < 16; len++) {
      code |= bits(1);
      var c = h.count[len];
      if (code - c < first) return h.syms[index + (code - first)];
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new Error('bad code');
  }
  var LB = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258], LE = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  var DB = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577], DE = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  var fixedL = null, fixedD = null, final;
  do {
    final = bits(1);
    var type = bits(2), lt, dt;
    if (type === 0) {
      bitBuf = 0; bitCnt = 0;
      var len = u8[pos] | (u8[pos + 1] << 8); pos += 4;
      for (var k = 0; k < len; k++) out.push(u8[pos++]);
      continue;
    }
    if (type === 1) {
      if (!fixedL) { var fl = []; for (var q = 0; q < 288; q++) fl.push(q < 144 ? 8 : q < 256 ? 9 : q < 280 ? 7 : 8); fixedL = build(fl); fixedD = build(new Array(30).fill(5)); }
      lt = fixedL; dt = fixedD;
    } else {
      var hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4, ord = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15], cl = new Array(19).fill(0), i2;
      for (i2 = 0; i2 < hclen; i2++) cl[ord[i2]] = bits(3);
      var ch = build(cl), ls = [];
      while (ls.length < hlit + hdist) {
        var sym = decode(ch);
        if (sym < 16) ls.push(sym);
        else { var rep, val = 0; if (sym === 16) { val = ls[ls.length - 1]; rep = 3 + bits(2); } else if (sym === 17) rep = 3 + bits(3); else rep = 11 + bits(7); while (rep--) ls.push(val); }
      }
      lt = build(ls.slice(0, hlit)); dt = build(ls.slice(hlit));
    }
    for (;;) {
      var sy = decode(lt);
      if (sy < 256) out.push(sy);
      else if (sy === 256) break;
      else { sy -= 257; var l = LB[sy] + bits(LE[sy]), ds = decode(dt), d = DB[ds] + bits(DE[ds]); for (var z = 0; z < l; z++) out.push(out[out.length - d]); }
    }
  } while (!final);
  return out;
}
function b64bytes(s) {
  var tbl = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', out = [], buf = 0, n = 0;
  s = s.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  for (var i = 0; i < s.length; i++) { buf = (buf << 6) | tbl.indexOf(s[i]); n += 6; if (n >= 8) { n -= 8; out.push((buf >> n) & 255); } }
  return out;
}
var decodeCache = {};
// text a pick "contains": itself plus every compressed piece opened up
function pickText(x) {
  if (decodeCache[x] !== undefined) return decodeCache[x];
  var t = x, re = /"&[0-9a-fA-F]+\$([A-Za-z0-9+\/_=-]+)"/g, m;
  while ((m = re.exec(x)) !== null) {
    try { t += ' ' + String.fromCharCode.apply(null, inflateZlib(b64bytes(m[1]))); } catch (e) { /* leave it as it is */ }
  }
  decodeCache[x] = t;
  return t;
}


// does the pick point at geometry made inside the preset? Yes if it mentions a ticked tool and no tool that is left out
// (a sketch region on a ticked tool's face mentions both: it is still the sketch's, so it stays an outside pick)
function isInner(x, includedFids, allFids) {
  var t = pickText(x);
  var hasIn = includedFids.some(function (fid) { return t.indexOf(fid) >= 0; });
  if (!hasIn) return false;
  var out = (allFids || []).some(function (fid) { return includedFids.indexOf(fid) < 0 && t.indexOf(fid) >= 0; });
  return !out;
}

// ---------- the model the page shows ----------
// rows for one feature: every entry classified. Query rows keep their elements; which are "external" (point outside the
// preset's own tools) is worked out in generate(), because it depends on which tools are ticked.
function buildRows(f, tables) {
  var rows = [];
  for (var i = 0; i < f.entries.length; i++) {
    var e = f.entries[i];
    if (e.raw || !e.key) continue;
    var cls = classify(e.value, f.qdefs);
    var row = { key: e.key, kind: cls.kind, text: e.value, cls: cls, expose: null, label: f.name + ' - ' + e.key, note: '' };
    // round 57: the dialog's own wording for this box, and whether it is an internal one (UIHint.ALWAYS_HIDDEN / READ_ONLY: set by the tool's
    // editing logic or a read-out; never an input the shop types)
    var dlg = tables && tables.dialog && f.fn && tables.dialog[f.fn] && tables.dialog[f.fn][e.key];
    if (dlg) {
      if (dlg.n) { row.niceName = dlg.n; row.label = f.name + ' - ' + dlg.n; }
      if (dlg.h || dlg.r) { row.internal = true; row.note = dlg.h ? 'internal: set by the tool, not an input' : 'read-out: worked out by the tool'; }
    }
    if (cls.kind === 'query') row.els = queryElements(cls.inl);
    else if (cls.kind === 'array') {
      var inner = e.value.trim().slice(1, -1);
      row.hasPicks = /qCompressed|qSketch|qCreatedBy|\w+_query/.test(inlineQueries(inner, f.qdefs));
      row.itemCount = splitTop(inner).filter(function (x) { return x.trim(); }).length;
      if (row.hasPicks) {
        row.kind = 'pickArray';
        row.arrQ = [];
        splitTop(inner).forEach(function (it) {
          it = it.trim();
          if (it[0] !== '{') return;
          parseMapEntries(it.slice(1, -1)).forEach(function (en) {
            if (!en.key) return;
            var c2 = classify(en.value, f.qdefs);
            if (c2.kind === 'query') row.arrQ.push({ key: en.key, els: queryElements(c2.inl) });
          });
        });
      }
    } else if (cls.kind === 'enum') {
      row.canExpose = !!(tables && tables.enums && tables.enums[cls.enumName]);
      if (!row.canExpose) row.note = 'enum not in my table: stays baked';
      var ml = row.canExpose && tables.enums[cls.enumName].filter(function (m) { return m.id === cls.member; })[0];
      if (ml && ml.label) row.valueShown = ml.label;
    }
    if (cls.kind !== 'query') setDefault(row, f, tables);
    if (row.kind === 'pickArray' || row.kind === 'array') itemRowsOf(f, row, tables);
    rows.push(row);
  }
  if (f.fn === 'assignVariable') variableRows(f, rows);
  markOffByToggle(f, rows, tables, null, !!(tables && tables.dialog && f.fn && tables.dialog[f.fn]));
  rows.forEach(function (r) { if (r.itemRows) markItemRows(f, r, tables); });
  if (f.sketchLike && f.sketch && f.sketch.body) sketchDimRows(f).forEach(function (r) { rows.push(r); });
  return rows;
}
// round 56: the dimensions of a kept sketch (lengths, distances, diameters, radii, angles) as rows the page can make Adjustable: the box starts at the
// saved value and the dimension in the preset's sketch reads it. A dimension tied to a variable ("#Height") follows that variable and has no box.
var SKETCH_DIM_NAMES = { LENGTH: 'Length', DISTANCE: 'Distance', DIAMETER: 'Diameter', RADIUS: 'Radius', ANGLE: 'Angle' };
function sketchDimRows(f) {
  var sk = f.sketch, calls = sizeCallsOf(sk.body), kindOf = {}, rows = [], count = {};
  calls.forEach(function (c) {
    var id = /^"((?:[^"\\]|\\.)*)"$/.exec(c.args[1] || '');
    if (!id) return;
    kindOf[id[1]] = { skLineSegment: 'line', skArc: 'arc', skCircle: 'circle', skPoint: 'point', skRectangle: 'rectangle', skEllipse: 'ellipse' }[c.fn] || null;
  });
  var what = function (ref) {
    if (!ref) return null;
    if (kindOf[ref]) return kindOf[ref];
    var m = /^(.*)\.(start|end|center|top|bottom|left|right)(?:\.(start|end))?$/.exec(ref);
    if (!m) return null;
    if (kindOf[m[1]] === 'rectangle') return 'rectangle ' + m[2] + (m[3] ? ' ' + m[3] : '');
    return (kindOf[m[1]] || 'item') + ' ' + m[2];
  };
  calls.forEach(function (c) {
    if (c.fn !== 'skConstraint') return;
    var mp = c.args[2] || '', ty = /ConstraintType\.([A-Z_]+)/.exec(mp), id = /^"((?:[^"\\]|\\.)*)"$/.exec(c.args[1] || '');
    if (!ty || !id || !SKETCH_DIM_NAMES[ty[1]]) return;
    var key = ty[1] === 'ANGLE' ? 'angle' : 'length', txt = entryOf(mp, key);
    if (txt === null) return;
    var dv = dimValueOf(txt), inner = dv.inner, expr = dv.expr, cls = classify(inner, {});
    var refs = ['localFirst', 'localSecond', 'localEntity1', 'localEntity2'].map(function (k) { var q = /^\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(entryOf(mp, k) || ''); return q ? what(q[1]) : null; }).filter(Boolean);
    if (/external/.test(mp)) refs.push('something outside the sketch');
    count[ty[1]] = (count[ty[1]] || 0) + 1;
    var lab = f.name + ' - ' + SKETCH_DIM_NAMES[ty[1]] + ' ' + count[ty[1]] + (refs.length ? ' (' + refs.join(' to ') + ')' : '');
    var row = { key: 'sketchDim:' + id[1], kind: cls.kind, text: inner, cls: cls, expose: null, label: lab, note: '', isSketchDim: true, dimType: ty[1], dimParam: key, isDefault: false, defText: null, defShown: '' };
    if (expr && /#/.test(expr)) { row.varDriven = expr; row.note = 'follows ' + expr + ' (set by the variable)'; }
    else if (cls.kind !== 'length' && cls.kind !== 'angle') { row.unreadable = true; row.note = 'value the page cannot read (' + inner + ')'; }
    rows.push(row);
  });
  return rows;
}
function sketchDimCanTick(row) { return !!(row && row.isSketchDim && !row.varDriven && !row.unreadable); }
// round 56: an Onshape dialog shows some values only when a switch is on (an extrude's second direction, draft, offset ...); the value is still in the
// code, but it does nothing. Those rows get offByToggle (not counted as changed, shown only with "Show all values"). tables.shownWhen[fn][key] =
// [[condition, ...], ...] (any list whose conditions all hold shows it), read from Onshape's std library; a condition the page cannot read counts as shown.
function markOffByToggle(f, rows, tables, when, custom) {
  var sw = when || (tables && tables.shownWhen && f.fn && tables.shownWhen[f.fn]);
  if (!sw) return;
  var keyOf = function (r) { return r.itemKey || r.key; };
  var vals = {};
  rows.forEach(function (r) {
    var c = r.cls || {};
    if (c.kind === 'bool') vals[keyOf(r)] = { t: 'bool', v: c.val };
    else if (c.kind === 'enum') vals[keyOf(r)] = { t: 'enum', v: c.member };
    else if (c.kind === 'length' || c.kind === 'angle' || c.kind === 'int' || c.kind === 'number') vals[keyOf(r)] = { t: 'num', v: c.q.num };
    else if (c.kind === 'string') vals[keyOf(r)] = { t: 'str', v: c.val };
    else vals[keyOf(r)] = { t: 'other' };
  });
  var preds = (tables && tables.shownPreds) || {};
  var held = {};
  rows.forEach(function (r) {
    var groups = sw[keyOf(r)];
    if (!groups || !groups.length) return;
    var ok = groups.filter(function (g) { return g.every(function (cond) { return showCond(cond, vals, preds) !== false; }); });
    if (!ok.length) { r.offByToggle = true; r.note = r.note || 'its switch is off in the dialog (does nothing)'; }
    else held[keyOf(r)] = groups.filter(function (g) { return g.every(function (cond) { return showCond(cond, vals, preds) === true; }); })[0] || null;
  });
  if (!custom) return;
  // round 57: an input that is switched on by a value you changed (a placement of "from bottom" turns on the opening size box) is in use even when
  // it still holds the tool's default (12 in): it is listed so it can be made Adjustable. Only the values you can see count as the switch:
  // the tool's internal ones (set by its editing logic when you pick) do not.
  var byKey = {};
  rows.forEach(function (r) { byKey[keyOf(r)] = r; });
  rows.forEach(function (r) {
    var g = held[keyOf(r)];
    if (!g || r.internal || r.offByToggle) return;
    var gates = [];
    g.forEach(function (cond) {
      var re = /definition\.(\w+)/g, m;
      while ((m = re.exec(cond)) !== null) {
        var gr = byKey[m[1]];
        if (gr && gr !== r && !gr.internal && !gr.offByToggle && isScalarRow(gr) && gr.isDefault === false && gates.indexOf(gr) < 0) gates.push(gr);
      }
    });
    if (gates.length) { r.activeInput = true; r.activeBy = gates.map(function (x) { return x.niceName || x.key; }); }
  });
}
// round 57: the boxes inside a list's items (More mid stiles / rails -> member 1, member 2 ...): every plain value in each item (not a pick) becomes a row
// of its own, compared with the list's item defaults. Lists tied to what the preset is built from stay locked as built, but these values can be
// listed and made Adjustable. The Job Settings rooms are never copied and the Interior items are found automatically, so they get no rows.
var ITEM_ROWS_SKIP = { 'cabinetJobSettings.rooms': 1, 'cabinetInterior.items': 1 };
function itemNoun(spec) { var n = (spec && spec.i) || 'item'; return n.charAt(0).toUpperCase() + n.slice(1); }
function itemRowsOf(f, row, tables) {
  var fn = f.fn, ak = row.key;
  if (!fn || !tables || ITEM_ROWS_SKIP[fn + '.' + ak]) return;
  var dd = tables.itemDefaults && tables.itemDefaults[fn] && tables.itemDefaults[fn][ak];
  var spec = tables.dialogItems && tables.dialogItems[fn] && tables.dialogItems[fn][ak];
  if (!dd) return;
  var items = splitTop(String(row.text).trim().slice(1, -1)).map(function (x) { return x.trim(); }).filter(Boolean);
  var out = [];
  items.forEach(function (it, ix) {
    if (it[0] !== '{') return;
    parseMapEntries(it.slice(1, -1)).forEach(function (en) {
      if (!en.key || !dd[en.key] || dd[en.key].t === 'query') return;
      var cls = classify(en.value, f.qdefs);
      if (!SCALAR_KINDS[cls.kind]) return;
      var pd = spec && spec.p && spec.p[en.key] || {}, noun = itemNoun(spec) + ' ' + (ix + 1);
      var r = { key: ak + '#' + (ix + 1) + '.' + en.key, itemRow: true, parentKey: ak, itemIndex: ix, itemKey: en.key, kind: cls.kind, text: en.value, cls: cls, expose: null, note: '',
        niceName: pd.n || en.key, label: f.name + ' - ' + noun + ' - ' + (pd.n || en.key), caption: noun + ' \u00b7 ' + (pd.n || en.key) };
      if (pd.h || pd.r) { r.internal = true; r.note = pd.h ? 'internal: set by the tool, not an input' : 'read-out: worked out by the tool'; }
      if (cls.kind === 'enum') {
        r.canExpose = !!(tables.enums && tables.enums[cls.enumName]);
        var ml = r.canExpose && tables.enums[cls.enumName].filter(function (m) { return m.id === cls.member; })[0];
        if (ml && ml.label) r.valueShown = ml.label;
      }
      defaultFromSpec(r, dd[en.key]);
      out.push(r);
    });
  });
  if (out.length) { row.itemRows = out; row.listName = String((spec && spec.n) || ak).replace(/\s*\(.*$/, ''); }
}
// the show-conditions of the list's boxes, member by member
function markItemRows(f, row, tables) {
  var sw = tables.shownWhenItems && tables.shownWhenItems[f.fn] && tables.shownWhenItems[f.fn][row.key];
  if (!sw) return;
  var byItem = {};
  row.itemRows.forEach(function (r) { (byItem[r.itemIndex] = byItem[r.itemIndex] || []).push(r); });
  Object.keys(byItem).forEach(function (ix) { markOffByToggle(f, byItem[ix], tables, sw, true); });
}
// one dialog condition ("definition.hasDraft == true", "!(definition.endBound == BoundingType.BLIND || ...)", "isSymmetricExtrude(definition)")
// -> true / false, or null when it cannot be read
function showCond(text, vals, preds, depth) {
  var toks = String(text).match(/\s*(==|!=|&&|\|\||!|\(|\)|[A-Za-z_][\w.:]*|-?\d+\.?\d*|"[^"]*")/g), k = 0;
  if (!toks || toks.join('').replace(/\s+/g, '') !== String(text).replace(/\s+/g, '')) return null;
  toks = toks.map(function (t) { return t.trim(); });
  if ((depth || 0) > 4) return null;
  function peek() { return toks[k]; }
  function or() { var a = and(); while (peek() === '||') { k++; var b = and(); a = (a === true || b === true) ? true : (a === null || b === null) ? null : false; } return a; }
  function and() { var a = not(); while (peek() === '&&') { k++; var b = not(); a = (a === false || b === false) ? false : (a === null || b === null) ? null : true; } return a; }
  function not() { if (peek() === '!') { k++; var a = not(); return a === null ? null : (typeof a === 'boolean' ? !a : null); } return cmp(); }
  function cmp() {
    var a = prim();
    if (peek() === '==' || peek() === '!=') {
      var op = toks[k++], b = prim();
      if (a === null || b === null || a === undefined && b === undefined) return a === undefined && b === undefined ? op === '==' : null;
      var eq = (a && a.enumM !== undefined && b && b.enumM !== undefined) ? a.enumM === b.enumM : (a && a.enumM !== undefined) || (b && b.enumM !== undefined) ? (a === undefined || b === undefined ? false : null) : a === b;
      if (eq === null) return null;
      return op === '==' ? eq : !eq;
    }
    if (a && a.enumM !== undefined) return null;
    return a;
  }
  function prim() {
    var t = toks[k++];
    if (t === undefined) return null;
    if (t === '(') { var a = or(); if (toks[k] !== ')') return null; k++; return a; }
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (t === 'undefined') return undefined;
    if (/^-?\d/.test(t)) return Number(t);
    if (/^definition\.\w+$/.test(t)) {
      var v = vals[t.slice(11)];
      if (!v) return undefined;
      if (v.t === 'enum') return { enumM: v.v };
      if (v.t === 'other') return null;
      return v.v;
    }
    if (toks[k] === '(' && preds[t]) { // a predicate of the std library: its body with "definition" as the argument
      var close = k, d = 0; for (; close < toks.length; close++) { if (toks[close] === '(') d++; else if (toks[close] === ')') { d--; if (d === 0) break; } }
      k = close + 1;
      return showCond(preds[t], vals, preds, (depth || 0) + 1);
    }
    var em = /^(?:\w+::)*\w+\.([A-Z_][A-Z0-9_]*)$/.exec(t);
    if (em) return { enumM: em[1] };
    return null;
  }
  var r = or();
  return k === toks.length ? r : null;
}
// round 54k_e: a Variable feature shows as its own NAME with just two rows: the name and the value. The value's box is labelled with the variable's
// name ("Height"), a box for the name itself starts with the old name, and every other field of the feature (angleValue, anyValue, row*, column*,
// conversionFactor ...) is hidden (it is still written out as it was).
function variableRows(f, rows) {
  var nameRow = null, valRow = null, typ = '';
  rows.forEach(function (r) { if (r.key === 'name') nameRow = r; if (r.key === 'variableType' && r.cls) typ = r.cls.member || ''; });
  var byType = { LENGTH: 'lengthValue', ANGLE: 'angleValue', NUMBER: 'numberValue', ANY: 'anyValue' };
  // the real Variable feature has one value field per type (lengthValue / angleValue / numberValue / anyValue) chosen by variableType; "value" is unused there
  if (typ && byType[typ]) rows.forEach(function (r) { if (r.key === byType[typ]) valRow = r; });
  if (!valRow) rows.forEach(function (r) { if (r.key === 'value') valRow = r; });
  var m = nameRow && nameRow.cls && nameRow.cls.kind === 'string' ? nameRow.cls.val : '';
  f.varName = m || null;
  if (m && /###|#name|#value/.test(f.name)) f.name = 'Variable ' + m;
  rows.forEach(function (r) {
    r.hidden = (r !== nameRow && r !== valRow);
    if (r === valRow) { r.label = m || 'Variable'; r.isDefault = false; r.isVarValue = true; }
    else if (r === nameRow) { r.label = (m || 'Variable') + ' (variable name)'; r.isDefault = false; }
  });
  if (nameRow) nameRow.hidden = false;
  if (valRow) f.varValueKey = valRow.key;
  // round 55vars: a Variable with a plain value (Height 40 in, Panel 30) comes through as a box on the preset that starts at the saved value; the
  // page's tick can turn it off. A formula (MidHeight = Panel==30 ? ...) stays a formula and follows the boxes it reads.
  var isVarFormula = valRow && /\blookup\(|\bgetVariable\(|\?/.test(valRow.raw || '');
  if (valRow && !isVarFormula && (valRow.kind === 'length' || valRow.kind === 'angle' || valRow.kind === 'number' || valRow.kind === 'int') && (valRow.expose === null || valRow.expose === undefined)) valRow.expose = true;
}
// the tool's own default for this value (from the tool's dialog spec): isDefault true / false / null (not known), defText = what to write to go back to it
function setDefault(row, f, tables) {
  var d = tables && tables.defaults && f.fn && tables.defaults[f.fn] && tables.defaults[f.fn][row.key];
  defaultFromSpec(row, d);
}
// round 57: the comparison itself, shared by a tool's own values and the values inside its lists (itemDefaults)
function defaultFromSpec(row, d) {
  row.isDefault = null; row.defText = null; row.defShown = '';
  if (!d) return;
  var c = row.cls;
  if (c.kind === 'length' && d.t === 'len') { row.isDefault = Math.abs(c.q.num - d.v) < 1e-5; row.defText = trim6(d.v) + ' * inch'; row.defShown = trim6(d.v) + ' in'; }
  else if (c.kind === 'angle' && d.t === 'ang') { row.isDefault = Math.abs(c.q.num - d.v) < 1e-5; row.defText = trim6(d.v) + ' * degree'; row.defShown = trim6(d.v) + ' deg'; }
  else if ((c.kind === 'int' || c.kind === 'number') && (d.t === 'int' || d.t === 'num')) { row.isDefault = Math.abs(c.q.num - d.v) < 1e-9; row.defText = trim6(d.v); row.defShown = trim6(d.v); }
  else if (c.kind === 'bool' && d.t === 'bool') { row.isDefault = c.val === d.v; row.defText = d.v ? 'true' : 'false'; row.defShown = row.defText; }
  else if (c.kind === 'string' && d.t === 'str') { row.isDefault = c.val === d.v; row.defText = jsq(d.v); row.defShown = d.v === '' ? '(empty)' : d.v; }
  else if (c.kind === 'enum' && d.t === 'enum') { row.isDefault = c.member === d.v; row.defText = (c.ns || '') + c.enumName + '.' + d.v; row.defShown = d.v; }
}
// what a query row means with the tools that are ticked: 'pick' (needs a pick in the new model), 'baked' (points at a
// tool inside the preset), 'empty'
function queryStatus(row, includedFids, allFids) {
  var ext = [], inn = [];
  (row.els || []).forEach(function (x) {
    (isInner(x, includedFids, allFids) ? inn : ext).push(x);
  });
  return { ext: ext, inn: inn, status: ext.length ? 'pick' : (inn.length ? 'baked' : 'empty') };
}
// a list with picks: 'inner' if any pick in it points at geometry made by a ticked tool (then the list stays locked as built),
// 'pick' if it has outside picks only, 'none' otherwise
function arrayStatus(row, includedFids, allFids) {
  var ext = 0, inn = 0;
  (row.arrQ || []).forEach(function (q) {
    q.els.forEach(function (x) { if (isInner(x, includedFids, allFids)) inn++; else ext++; });
  });
  return { ext: ext, inn: inn, status: inn ? 'inner' : (ext ? 'pick' : 'none') };
}
function isExposed(row, qs) {
  if (row.kind === 'query') { if (row.expose === null || row.expose === undefined) return qs.status === 'pick' && row.key !== 'roomRef'; return !!row.expose; }
  if (row.kind === 'pickArray') { if (qs && qs.status !== 'pick') return false; return row.expose === null || row.expose === undefined ? true : !!row.expose; }
  return !!row.expose;
}

// ---------- writing the Feature Studio ----------
function bakedValue(row, f) {
  var c = row.cls;
  if (c.kind === 'length') return trim6(c.q.num) + ' * inch';
  if (c.kind === 'angle') return trim6(c.q.num) + ' * degree';
  if (c.kind === 'int' || c.kind === 'number') return trim6(c.q.num);
  return inlineQueries(row.text, f.qdefs);
}
function trim6(x) { return String(Math.round(x * 1e6) / 1e6); }

// ---------- round 54: the plan outline of a redrawn sketch, and the offline "is everything filled" check ----------
// Cabinet Shape needs ONE closed sketch region for its outline. A pick copied from the Part Studio (a compressed "face" pick) did not find the
// region of the sketch the preset draws again (browser test: "Select the plan outline (a closed sketch region)." and 0 parts). So the preset asks
// the new sketch for its own regions at run time: qSketchRegion(id + "<sketch id>", true) (true = leave out regions inside other regions;
// Cabinet Shape then takes the biggest one, as it does for a sketch picked from the feature list).
var OUTLINE_KEY_OF = { TOP: 'plan', END: 'endSketch', FACE: 'faceSketch' };
var OUTLINE_LABEL = { plan: 'Plan outline', endSketch: 'End sketch', faceSketch: 'Face sketch' };
function shapeFromOf(rows) { // 'TOP' | 'END' | 'FACE' (the tool's default is TOP)
  for (var i = 0; i < rows.length; i++) if (rows[i].key === 'shapeFrom' && rows[i].cls && rows[i].cls.kind === 'enum') return rows[i].cls.member;
  return 'TOP';
}
// does the drawing code make at least one closed shape (a rectangle, circle, ellipse, or 3+ lines / arcs / a polyline)? A guess from the text.
function sketchHasClosedShape(sk) {
  if (!sk || !sk.body) return false;
  if (/\bsk(?:Rectangle|Circle|Ellipse|Polyline|Spline|Fit)\w*\s*\(/.test(sk.body)) return true;
  return (sk.body.match(/\bsk(?:LineSegment|Arc|EllipticalArc)\w*\s*\(/g) || []).length >= 3;
}
// the redrawn sketches (position in the ticked list < before) that a pick points at
function redrawnSketchesOf(els, inc, before) {
  var out = [];
  inc.forEach(function (x, ix) {
    if (ix >= before || !x.f.sketchLike) return;
    if (els.some(function (e) { return pickText(e).indexOf(x.f.fid) >= 0; })) out.push({ x: x, ix: ix });
  });
  return out;
}
// what each tool needs picked or it throws (from the tools' own "Select ..." / "Pick ..." errors); the check is on the code the preset writes
var NEEDS_PICK = {
  cabinetFaceFrame: [['face', 'Select the front face of a face frame blank']],
  cabinetMidSplit: [['splitEdges', 'Pick the opening edge']],
  cabinetObstacle: [['cabinet', 'Pick any part of the cabinet'], ['obstacle', 'Pick the obstacle']],
  cabinetPocketHole: [['pocketFace', 'Pick the faces the screws go into']],
  cabinetDxfToOrigin: [['originPoint', 'Click the corner that goes to the origin']]
};
function isEmptyValue(v) { return v === undefined || /^\s*(qNothing\s*\(\s*\)|qUnion\s*\(\s*\[\s*\]\s*\)|\[\s*\])\s*$/.test(v); }
// calls: [{ f, vals: {key: written text}, shapeFrom }] -> PROBLEM notes for every needed pick the preset leaves empty
function checkNeededPicks(calls) {
  var out = [];
  calls.forEach(function (c) {
    var need = (c.f.fn === 'cabinetShape') ? [[OUTLINE_KEY_OF[c.shapeFrom] || 'plan', 'Select the ' + (OUTLINE_LABEL[OUTLINE_KEY_OF[c.shapeFrom] || 'plan']).toLowerCase() + ' (a closed sketch region)']] : (NEEDS_PICK[c.f.fn] || []);
    need.forEach(function (n) {
      if (isEmptyValue(c.vals[n[0]]))
        out.push('PROBLEM: "' + c.f.name + '" needs "' + n[0] + '" (' + n[1] + ') but this preset leaves it empty, so it will stop with that error and make no parts. Tick the box for it in the details, or tick the sketch it comes from.');
    });
  });
  return out;
}


// Feature Studio cannot use Part Studio-only names (the Part Studio's "build" function, a PartStudioData pick, "lookup").
// Round 54b: Job Settings wrote earlierStudio : { "buildFunction" : build, "configuration" : {}, "partQuery" : qUnion([]) } as PartStudioData
// and Onshape rejected the Feature Studio with "Variable build not found". Those values are left out of the call so the tool default is used.
function isPartStudioBound(v) {
  return /\bas\s+PartStudioData\b/.test(v) || /"buildFunction"\s*:/.test(String(v));
}
function exprUndefinedNames(expr, knownEnums, extraKnown) {
  var stub = 'FeatureScript 3132;\nexport function _check(context is Context, id is Id, definition is map)\n{\n    const _v = ' + expr + ';\n}\n';
  return undefinedNames(stub, knownEnums, extraKnown).filter(function (u) { return u.name !== '_check' && u.name !== '_v'; });
}
function rewritePartStudioExpr(val) {
  // lookup('Panel') and #Panel work in a Part Studio Show, not in a Feature Studio. Use the variable of the same name.
  if (val == null) return val;
  var t = String(val);
  t = t.replace(/\blookup\s*\(\s*(['"])([^'"]+)\1\s*\)/g, 'getVariable(context, "$2")');
  // a #Name in an expression (not inside a string) is the Part Studio shorthand for that variable
  t = t.replace(/(['"])(?:\\.|[^\\])*?\1|#[A-Za-z_][A-Za-z0-9_]*/g, function (w) {
    if (w.charAt(0) === '#') return 'getVariable(context, ' + jsq(w.slice(1)) + ')';
    return w;
  });
  return t;
}
function unsafeCallValue(val, knownEnums, extraKnown) {
  if (val == null || String(val).trim() === '') return [];
  if (isPartStudioBound(val)) return [{ name: 'build', line: 1 }];
  if (/\blookup\s*\(/.test(String(val))) return [{ name: 'lookup', line: 1 }];
  return exprUndefinedNames(val, knownEnums, extraKnown);
}


// ---------- round 54d: edge picks that point at a redrawn sketch's lines (Cabinet Shape faces / ends / backs ...) ----------
// Onshape's saved query text spells a sketch line as: queryType SKETCH_ENTITY, operationId <sketch id>.wireOp, sketchEntityId <line id>. A string there is
// written as S<length>[.<length>...]$<text>: the lengths are those of the pieces between dots, the dots themselves are left out.
function readSavedString(text, fieldName) { // the string after the field name, dots put back; null if not found
  var i = text.indexOf('$' + fieldName);
  if (i < 0) return null;
  var rest = text.slice(i + 1 + fieldName.length);
  // the value follows the type tags: skip "B2$IdA1" style tags up to the first S<lengths>$
  var m = /S([0-9a-f]+(?:\.[0-9a-f]+)*)\$/.exec(rest);
  if (!m) return null;
  var pos = m.index + m[0].length, pieces = m[1].split('.'), out = [];
  for (var k = 0; k < pieces.length; k++) { var n = parseInt(pieces[k], 16); out.push(rest.substr(pos, n)); pos += n; }
  return out.join('.');
}
// -> { fid, entity } when the pick is one line of a sketch (id <fid>.wireOp), else null
function decodeSketchLinePick(pickText) {
  // a plain sketch-line pick holds exactly one query (a region or a derived pick nests more, and is not mapped)
  if (!/\$SKETCH_ENTITY/.test(pickText) || !/\$EDGE/.test(pickText) || (pickText.match(/\$queryType/g) || []).length !== 1 || /disambiguationData/.test(pickText)) return null;
  var op = readSavedString(pickText, 'operationId'), ent = readSavedString(pickText, 'sketchEntityId');
  if (!op || !ent) return null;
  var mm = /^(.+)\.wireOp$/.exec(op);
  if (!mm || mm[1].indexOf('.') >= 0) return null;
  return { fid: mm[1], entity: ent };
}
// round 54j: any plain pick of one sketch entity (an edge or a vertex), with the whole id of the sketch (it can have several parts: Face Frame
// opening markers are <face frame id>.openMark.op1). -> { comps: [id parts], fid: first part, entity, type: 'EDGE' | 'VERTEX' } or null
function decodeSketchEntityPick(pickText) {
  if (!/\$SKETCH_ENTITY/.test(pickText) || (pickText.match(/\$queryType/g) || []).length !== 1 || /disambiguationData/.test(pickText)) return null;
  var type = /\$VERTEX/.test(pickText) ? 'VERTEX' : (/\$EDGE/.test(pickText) ? 'EDGE' : null);
  var op = readSavedString(pickText, 'operationId'), ent = readSavedString(pickText, 'sketchEntityId');
  if (!type || !op || !ent) return null;
  var comps = op.split('.');
  if (comps.length < 2 || comps[comps.length - 1] !== 'wireOp') return null;
  comps.pop();
  return { comps: comps, fid: comps[0], entity: ent, type: type };
}
// the standard plane a saved plane pick names (Top / Front / Right), or ''
function planeNameOf(planeText) {
  var t = pickText(planeText), o = /\$DUMMY/.test(t) ? readSavedString(t, 'operationId') : null, m = o && /^(Top|Front|Right)\.planeOp$/.exec(o);
  return m ? m[1] : '';
}
// round 54j: the plane a sketch is drawn on when the Part Studio drew it on a mate connector made inside its own feature (Steps Sketch 5).
// round 54j_e: the mate connector tool is NOT run any more (it stopped inside Onshape with a bare "Execution error" and no reason). The plane is
// worked out directly from the same two picks with plain math (FN_mcPlane, see FS_MCPLANE): origin = the picked end point, Z = the picked line's own
// direction, Y = the normal of the plane the line's sketch is drawn on, X = Y x Z. Checked against Onshape's own answer for the Steps (read from the
// Testing "TEST steps preset" tab, round 54j_e): origin (-30, 0, 0) in, X = +X, Z = -Y; Sketch 5 plane = the same.
// Only the settings the math covers are accepted: origin ON a line with a POINT inference and the end point as second pick, no realign, no flip,
// secondary axis PLUS_X, no turn; a move (translationX / Y / Z) is applied along the mate connector's own X / Y / Z. Anything else -> not ok
// (the plane box stays required, with a plain note).
// opts: { who: 'Sketch 5', param: 'p2_plane' } (for the messages)
// -> { ok, lines (statements that leave the plane in <planeVar>), from: 'Sketch 4' } or { ok: false, why }
function mateConnectorCall(sub, inc, fi, tables, opts) {
  opts = opts || {};
  var who = opts.who || 'The sketch', param = opts.param || 'plane', planeVar = opts.planeVar || 'planeV';
  var rows = buildRows(sub, tables), pre = [], from = [], bad = '', V = {}, picks = {};
  var isZero = function (t) { return /^\s*0(\.0+)?\s*\*\s*\w+\s*$/.test(t) || /^\s*0(\.0+)?\s*$/.test(t); };
  rows.forEach(function (row) {
    if (bad) return;
    if (row.kind === 'query') {
      var els = row.els || [], outs = [], saved = [], names = [], types = [];
      els.forEach(function (el) {
        var d = decodeSketchEntityPick(pickText(el)), tg = null;
        if (d && d.comps.length === 1) inc.forEach(function (y, iy) { if (iy < fi && y.f.sketchLike && y.f.fid === d.fid) tg = y; });
        if (!tg) { bad = 'its "' + row.key + '" pick is not a line or point of a sketch the preset draws'; return; }
        if (from.indexOf(tg.f.name) < 0) from.push(tg.f.name);
        outs.push('FN_skEnt(context, id + ' + jsq(d.fid) + ', EntityType.' + d.type + ', ' + jsq(d.entity) + ')');
        saved.push(el); types.push(d.type);
        names.push((d.type === 'VERTEX' ? 'point ' : 'line ') + d.entity + ' of ' + tg.f.name);
      });
      if (bad) return;
      if (outs.length) {
        var mv = 'mc_' + row.key;
        pre.push('var ' + mv + ' = qUnion([' + outs.join(', ') + ']);',
                 'if (isQueryEmpty(context, ' + mv + '))',
                 '    ' + mv + ' = qUnion([' + saved.join(', ') + ']);',
                 'if (isQueryEmpty(context, ' + mv + '))',
                 '    throw regenError(' + jsq(who + ': the plane it is drawn on could not be worked out - its "' + row.key + '" pick (' + names.join(', ') + ') was not found in the sketch the preset drew. Pick a plane or mate connector for it.') + ', ["' + param + '"]);');
        picks[row.key] = { v: mv, types: types };
      }
    } else V[row.key] = bakedValue(row, sub);
  });
  if (bad) return { ok: false, why: bad };
  if (!from.length) return { ok: false, why: 'it is not placed on a sketch line the preset draws' };
  var need = function (k, re) { return V[k] !== undefined && re.test(V[k]); };
  if (!need('originType', /ON_ENTITY$/)) return { ok: false, why: 'its origin type is not "on entity"' };
  if (!need('entityInferenceType', /\.POINT$/)) return { ok: false, why: 'its inference is not "point"' };
  if (!picks.originQuery || picks.originQuery.types.length !== 1 || picks.originQuery.types[0] !== 'EDGE') return { ok: false, why: 'its origin is not one sketch line' };
  if (!picks.secondaryOriginQuery || picks.secondaryOriginQuery.types.length !== 1 || picks.secondaryOriginQuery.types[0] !== 'VERTEX') return { ok: false, why: 'its second pick is not one end point of that line' };
  if (V.realign !== 'false') return { ok: false, why: 'it is realigned' };
  if (V.flipPrimary !== 'false') return { ok: false, why: 'its primary axis is flipped' };
  if (!need('secondaryAxisType', /\.PLUS_X$/)) return { ok: false, why: 'its secondary axis is not +X' };
  if (V.specifyNormal === 'true') return { ok: false, why: 'it has a typed normal' };
  var tr = V.transform === 'true' ? ['translationX', 'translationY', 'translationZ'].map(function (k) { return V[k] || '0 * inch'; }) : ['0 * inch', '0 * inch', '0 * inch'];
  if (V.transform === 'true' && !isZero(V.rotation || '0 * degree')) return { ok: false, why: 'it is turned about an axis' };
  var out = pre.slice();
  out.push(planeVar + ' = FN_mcPlane(context, ' + picks.originQuery.v + ', ' + picks.secondaryOriginQuery.v + ', ' + tr.join(', ') + ', ' + jsq(who) + ', ["' + param + '"]);');
  return { ok: true, lines: out, from: from.join(' / ') };
}
// ---------- round 54f: list items from an older tool version ----------
// A tool reads every field of each list item (rooms, mid stile members, interior items ...). A Show code made with an OLDER version of the tool
// (e.g. the cabinet library's) can lack fields the current tool needs, and then the tool fails with a bare "Error regenerating". Each item gets the
// missing fields from the current tool's own defaults.
// ---------- round 54k: size variables ----------
// The sketches Cabinet Shape builds from (the plan, and the side profile) are drawn by the preset from explicit point positions that come from
// size variables. Every distinct X position and every distinct Y position of the sketch is a "level". The level nearest the sketch origin stays
// put (the anchor); the farthest is the overall size (plan: width / depth; side profile: height, and its width shares the plan's variable when the
// sizes match); the ones in between are numbered from the anchor (width1.., depth1.., height1.., run1..). At run time each one is read from a
// variable named <prefix><name> (a Variable feature above the preset, or a Variable Studio); one that is not there keeps the drawn size, and a
// level in between that is not there moves in proportion with its overall size. Line positions are then worked out from the levels, so lines
// stay straight and joined; the sketch's own dimensions and equal / parallel constraints are left out (the sizes come from the variables).
var SIZE_KEEP_CONSTRAINTS = { COINCIDENT: true, HORIZONTAL: true, VERTICAL: true };
function guessNumbers(sk) { // id -> [numbers] from the solver guesses copied from the paste
  var out = {};
  (sk.guessDecls || []).forEach(function (g) {
    var re = /"((?:[^"\\]|\\.)*)"\s*:\s*\[([^\]]*)\]/g, m;
    while ((m = re.exec(g.text)) !== null) {
      var nums = m[2].split(',').map(function (x) { return Number(x.trim()); });
      if (nums.every(function (x) { return isFinite(x); })) out[m[1]] = nums;
    }
  });
  return out;
}
function sizeCallsOf(body) { // every sk...( ... ); in the body -> { fn, s (start index), e (index after ;), args: [..], map }
  var out = [], k = 0, re = /^sk([A-Za-z]+)\s*\(/;
  while (k < body.length) {
    var ch = body[k];
    if (ch === '"' || ch === "'") { k = skipString(body, k); continue; }
    if (ch === '/' && body[k + 1] === '/') { var nl = body.indexOf('\n', k); k = nl < 0 ? body.length : nl; continue; }
    var m = (ch === 's' && (k === 0 || !/[\w.]/.test(body[k - 1]))) ? re.exec(body.slice(k, k + 60)) : null;
    if (!m) { k++; continue; }
    var open = k + m[0].length - 1, close = matchClose(body, open);
    if (close < 0) break;
    var e = close + 1;
    while (e < body.length && /[ \t]/.test(body[e])) e++;
    if (body[e] === ';') e++;
    var args = splitTop(body.slice(open + 1, close)).map(function (x) { return x.trim(); });
    out.push({ fn: 'sk' + m[1], s: k, e: e, args: args });
    k = e;
  }
  return out;
}
// round 56: a real Show code writes arcs and circles like lines: no positions, only the solver's starting guess (an array of numbers). Onshape does
// not publish the order of those numbers for an arc or circle (for a line it is point x, y, direction x, y, start, end), so each likely order is tried
// and one is used only when it is PROVEN by the sketch itself: an arc's two ends must land on the line ends / points they are joined to, a circle's
// size must match its own diameter / radius dimension and its center a point it is tied to (or a centered dimension). Otherwise nothing is guessed.
// -> { id: { kind: 'arc', s, m, e } | { kind: 'circle', c, r } }
function decodeSketchCurves(sk) {
  if (sk._curves) return sk._curves;
  var out = {}, gs = guessNumbers(sk), calls = sizeCallsOf(sk.body || ''), known = {}, coin = [], dims = {};
  var key = function (t) { var q = t && /^"((?:[^"\\]|\\.)*)"$/.exec(String(t).trim()); return q ? q[1] : null; };
  calls.forEach(function (c) {
    var id = key(c.args[1]), map = c.args[2] || '', g = id && gs[id];
    if (!id) return;
    if (c.fn === 'skLineSegment') {
      var a = readVec2(entryOf(map, 'start')), b = readVec2(entryOf(map, 'end'));
      if ((!a || !b) && g && g.length === 6) { a = [g[0] + g[4] * g[2], g[1] + g[4] * g[3]]; b = [g[0] + g[5] * g[2], g[1] + g[5] * g[3]]; }
      if (a && b) { known[id + '.start'] = a; known[id + '.end'] = b; }
    } else if (c.fn === 'skPoint') {
      var p = readVec2(entryOf(map, 'position')) || (g && g.length === 2 ? [g[0], g[1]] : null);
      if (p) known[id] = p;
    } else if (c.fn === 'skRectangle') {
      var r1 = readVec2(entryOf(map, 'firstCorner')), r2 = readVec2(entryOf(map, 'secondCorner'));
      if (r1 && r2) Object.keys(SHOWSK_RECT).forEach(function (nm) { var r = SHOWSK_RECT[nm], P = [r1, r2]; known[id + '.' + nm + '.start'] = [P[r[0]][0], P[r[1]][1]]; known[id + '.' + nm + '.end'] = [P[r[2]][0], P[r[3]][1]]; });
    } else if (c.fn === 'skConstraint') {
      var ty = /ConstraintType\.(\w+)/.exec(entryOf(map, 'constraintType') || ''), A = key(entryOf(map, 'localFirst') || entryOf(map, 'localEntity1')), B = key(entryOf(map, 'localSecond') || entryOf(map, 'localEntity2'));
      if (!ty) return;
      if ((ty[1] === 'COINCIDENT' || ty[1] === 'CONCENTRIC') && A && B) coin.push([A, B]);
      if ((ty[1] === 'DIAMETER' || ty[1] === 'RADIUS') && A) { var ln = entryOf(map, 'length'), v = ln === null ? null : numWithUnit(dimValueOf(ln).inner); if (v !== null) dims[A] = ty[1] === 'DIAMETER' ? v / 2 : v; }
    }
  });
  var near = function (p, q) { return p && q && Math.abs(p[0] - q[0]) < 1e-7 && Math.abs(p[1] - q[1]) < 1e-7; };
  var partners = function (ref) { var r = []; coin.forEach(function (c) { if (c[0] === ref && known[c[1]]) r.push(known[c[1]]); else if (c[1] === ref && known[c[0]]) r.push(known[c[0]]); }); return r; };
  var layouts = function (g) { // [center, x direction, radius, rest]
    var L = [];
    if (g.length >= 5) { L.push({ c: [g[0], g[1]], d: [g[2], g[3]], r: g[4], rest: g.slice(5) }); L.push({ c: [g[1], g[2]], d: [g[3], g[4]], r: g[0], rest: g.slice(5) }); L.push({ c: [g[0], g[1]], d: [g[3], g[4]], r: g[2], rest: g.slice(5) }); }
    return L.filter(function (l) { return l.r > 0 && Math.abs(Math.hypot(l.d[0], l.d[1]) - 1) < 1e-6; });
  };
  calls.forEach(function (c) {
    var id = key(c.args[1]), g = id && gs[id];
    if (!g || (c.fn !== 'skArc' && c.fn !== 'skCircle')) return;
    if (c.fn === 'skArc') {
      var ps = partners(id + '.start'), pe = partners(id + '.end');
      if (!ps.length || !pe.length) return;
      layouts(g).some(function (l) {
        var rest = l.rest, tries = [];
        if (rest.length >= 3 && (rest[0] === 0 || rest[0] === 1)) tries.push([rest[0] === 1, rest[1], rest[2]]);
        if (rest.length >= 2) { tries.push([false, rest[rest.length - 2], rest[rest.length - 1]]); tries.push([true, rest[rest.length - 2], rest[rest.length - 1]]); }
        return tries.some(function (t) {
          var ap = vsArcPoints({ xCenter: l.c[0], yCenter: l.c[1], radius: l.r, xDir: l.d[0], yDir: l.d[1], clockwise: t[0] }, t[1], t[2]);
          if (!ps.every(function (q) { return near(q, ap[1]); }) || !pe.every(function (q) { return near(q, ap[2]); })) return false;
          out[id] = { kind: 'arc', s: ap[1], m: vsArcMid(ap[0], ap[1], ap[2], ap[3]), e: ap[2] };
          return true;
        });
      });
    } else {
      var pc = partners(id + '.center').concat(partners(id));
      layouts(g).some(function (l) {
        var rOk = dims[id] !== undefined && Math.abs(dims[id] - l.r) < 1e-9, cOk = pc.length && pc.every(function (q) { return near(q, l.c); });
        if (!(rOk && (cOk || !pc.length)) && !(cOk && dims[id] === undefined)) return false;
        out[id] = { kind: 'circle', c: l.c, r: l.r };
        return true;
      });
    }
  });
  try { Object.defineProperty(sk, '_curves', { value: out, enumerable: false, configurable: true }); } catch (er) { /* frozen: no cache */ }
  return out;
}
// -> { ok, why, ents: [{ id, fn, pts: { start:[u,v], end:[u,v] } | { firstCorner, secondCorner } | { position } | {} (circle), arc: { mid }, circle: { center, r, rText } }] }
// The levels (sizes) are read from pts only: line / arc ends, rectangle corners and points; an arc's middle and a circle's center follow them.
function sizeEntities(sk) {
  var gs = guessNumbers(sk), ents = [], why = '';
  sizeCallsOf(sk.body).forEach(function (c) {
    if (why) return;
    if (c.fn === 'skConstraint' || c.fn === 'skSolve' || c.fn === 'skSetInitialGuess') return;
    var idm = /^"((?:[^"\\]|\\.)*)"$/.exec(c.args[1] || ''), map = c.args[2] || '';
    if (!idm) { why = 'a ' + c.fn + ' with no plain name'; return; }
    var id = idm[1], g = gs[id];
    if (c.fn === 'skLineSegment') {
      var s = readVec2(entryOf(map, 'start')), e = readVec2(entryOf(map, 'end'));
      if ((!s || !e) && g && g.length === 6) { s = [g[0] + g[4] * g[2], g[1] + g[4] * g[3]]; e = [g[0] + g[5] * g[2], g[1] + g[5] * g[3]]; }
      if (sk.solved && sk.solved.ends[id]) { s = sk.solved.ends[id][0]; e = sk.solved.ends[id][1]; } // round 55page: worked out at the saved variables
      if (!s || !e) { why = 'line ' + id + ' has no position'; return; }
      ents.push({ id: id, fn: c.fn, pts: { start: s, end: e }, construction: /"construction"\s*:\s*true/.test(map) });
    } else if (c.fn === 'skRectangle') {
      var a = readVec2(entryOf(map, 'firstCorner')), b = readVec2(entryOf(map, 'secondCorner'));
      if (sk.solved && sk.solved.ends[id + '.bottom'] && sk.solved.ends[id + '.top']) { a = sk.solved.ends[id + '.bottom'][0]; b = sk.solved.ends[id + '.top'][1]; } // round 55page
      if (!a || !b) { why = 'rectangle ' + id + ' has no corners'; return; }
      ents.push({ id: id, fn: c.fn, pts: { firstCorner: a, secondCorner: b } });
    } else if (c.fn === 'skPoint') {
      var p = readVec2(entryOf(map, 'position'));
      if (!p && g && g.length === 2) p = [g[0], g[1]];
      if (!p) { why = 'point ' + id + ' has no position'; return; }
      ents.push({ id: id, fn: c.fn, pts: { position: p } });
    } else if (c.fn === 'skArc') { // round 56: an arc keeps its ends on the sizes and its middle in between them (see arcMidAxis)
      var dc = decodeSketchCurves(sk)[id] || {};
      var as = readVec2(entryOf(map, 'start')), am = readVec2(entryOf(map, 'mid')), ae = readVec2(entryOf(map, 'end'));
      if ((!as || !am || !ae) && dc.kind === 'arc') { as = dc.s; am = dc.m; ae = dc.e; }
      if (sk.solved && sk.solved.ends[id] && sk.solved.arcs && sk.solved.arcs[id]) { as = sk.solved.ends[id][0]; ae = sk.solved.ends[id][1]; am = sk.solved.arcs[id].mid; }
      if (!as || !am || !ae) { why = 'arc ' + id + ' has no position (its start / middle / end are only in the solver\'s starting guess, in a form the page cannot read)'; return; }
      ents.push({ id: id, fn: c.fn, pts: { start: as, end: ae }, arc: { mid: am }, construction: /"construction"\s*:\s*true/.test(map) });
    } else if (c.fn === 'skCircle') { // round 56: a circle (a hole) keeps its size and its distance from the nearest size line
      var dk = decodeSketchCurves(sk)[id] || {};
      var cc = readVec2(entryOf(map, 'center')), rt = entryOf(map, 'radius'), rr = rt === null ? null : numWithUnit(rt);
      if ((!cc || rr === null) && dk.kind === 'circle') { cc = dk.c; rr = dk.r; rt = null; }
      if (sk.solved && sk.solved.circles && sk.solved.circles[id]) { cc = sk.solved.circles[id].center; rr = sk.solved.circles[id].radius; if (rt !== null && Math.abs(numWithUnit(rt) - rr) > 1e-9) rt = null; }
      if (!cc || rr === null) { why = 'circle ' + id + ' has no position (its center is only in the solver\'s starting guess, in a form the page cannot read)'; return; }
      ents.push({ id: id, fn: c.fn, pts: {}, circle: { center: cc, r: rr, rText: rt }, construction: /"construction"\s*:\s*true/.test(map) });
    } else why = 'it has a ' + c.fn.replace(/^sk/, '').toLowerCase() + ' (only lines, arcs, circles, rectangles and points can follow size variables)';
  });
  if (!why && !ents.length) why = 'it has no lines';
  return { ok: !why, why: why, ents: ents };
}
function levelsOf(vals) { // distinct positions (1/1000 mm), the anchor (end nearest 0) and the distances from it
  var u = [];
  vals.forEach(function (v) { if (!u.some(function (w) { return Math.abs(w - v) < 1e-6; })) u.push(v); });
  u.sort(function (a, b) { return a - b; });
  var lo = u[0], hi = u[u.length - 1], anchor = Math.abs(lo) <= Math.abs(hi) ? lo : hi, sign = anchor === lo ? 1 : -1;
  var d = u.map(function (v) { return Math.abs(v - anchor); }).sort(function (a, b) { return a - b; });
  return { anchor: anchor, sign: sign, d: d };
}
// ---------- round 55vars: sketches whose sizes come from variables (Height, MidHeight ...) ----------
// The features JSON keeps the lines of a sketch as they were last drawn. The sketch's own dimensions ("#Height") move them when a variable is set,
// so the saved drawing can be stale (Steps: drawn 33 in tall, Height 40 in). solveVariableSketches() reads the Variable features in order, works
// each sketch that has a dimension tied to a variable out again at the variables' saved values (a small constraint solver: lines, arcs, circles and
// points (round 56), with coincident / horizontal / vertical / parallel / perpendicular / equal / length / distance / angle / diameter / radius /
// tangent / concentric / midpoint; not ellipses, splines or other constraints), and works out how every size of the sketch follows each
// variable (a size model the preset uses when a variable's box is changed). Nothing it cannot work out is guessed: the sketch then stays as drawn.
var VS_UNIT = { 'in': 0.0254, inch: 0.0254, mm: 0.001, cm: 0.01, m: 1, ft: 0.3048, foot: 0.3048, yd: 0.9144, deg: Math.PI / 180, degree: Math.PI / 180, rad: 1 };
function vsEval(expr, env) { // Onshape expression text -> number (metres / radians / plain number) or null
  var s = String(expr == null ? '' : expr).trim();
  if (!s || /[^0-9A-Za-z_#.\s+\-*\/()?:=!<>&|]/.test(s) || /(^|[^=!<>])=([^=]|$)/.test(s)) return null;
  var js = s.replace(/#([A-Za-z_]\w*)/g, function (m, n) { return 'V(' + JSON.stringify(n) + ')'; })
    .replace(/\)\s*(in|inch|mm|cm|ft|foot|yd|deg|degree|rad|m)\b/g, function (m, u) { return ')*' + VS_UNIT[u]; }) // round 55page: "(11.125+4.75) in"
    .replace(/(^|[^\w."])(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+)\s*(in|inch|mm|cm|ft|foot|yd|deg|degree|rad|m)\b/g, function (m, pre, num, u) { return pre + '(' + num + '*' + VS_UNIT[u] + ')'; });
  if (/[A-Za-z_]/.test(js.replace(/V\("[^"]*"\)/g, '').replace(/\d[eE][-+]?\d/g, '0'))) return null;
  try {
    var r = new Function('V', '"use strict"; return (' + js + ');')(function (n) { var v = env[n]; if (typeof v !== 'number' || !isFinite(v)) throw new Error('unknown ' + n); return v; });
    return typeof r === 'number' && isFinite(r) ? r : null;
  } catch (er) { return null; }
}
function vsParam(feature, id) { var ps = feature.parameters || []; for (var i = 0; i < ps.length; i++) if (ps[i].parameterId === id) return ps[i]; return null; }
function vsVarOf(feature, env) { // an assignVariable feature -> { name, type, value } (value null when it cannot be worked out)
  var nm = vsParam(feature, 'name'), tp = vsParam(feature, 'variableType'), kind = (tp && tp.value) || 'LENGTH';
  if (!nm || typeof nm.value !== 'string') return null;
  var vp = vsParam(feature, { LENGTH: 'lengthValue', ANGLE: 'angleValue', NUMBER: 'numberValue', ANY: 'anyValue' }[kind] || 'anyValue');
  return { name: nm.value, type: kind, value: vp ? vsEval(vp.expression, env) : null };
}
function vsSolveLinear(A, b, n) { // Gaussian elimination with partial pivoting; A is n x n (rows are arrays)
  var M = A.map(function (r, i) { return r.slice().concat([b[i]]); });
  for (var c = 0; c < n; c++) {
    var p = c;
    for (var r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-300) return null;
    var t = M[c]; M[c] = M[p]; M[p] = t;
    for (var r2 = c + 1; r2 < n; r2++) { var f = M[r2][c] / M[c][c]; if (f) for (var k = c; k <= n; k++) M[r2][k] -= f * M[c][k]; }
  }
  var x = new Array(n);
  for (var i = n - 1; i >= 0; i--) { var s = M[i][n]; for (var j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / M[i][i]; }
  return x;
}
function vsLM(F, x0) { // Levenberg-Marquardt from x0: the solution nearest the drawing (the damping makes every step as small as it can be)
  var n = x0.length, x = x0.slice(), r = F(x), mu = 1e-6, norm = function (v) { return v.reduce(function (a, b) { return a + b * b; }, 0); }, c = norm(r);
  var worst = function (v) { return v.reduce(function (a, b) { return Math.max(a, Math.abs(b)); }, 0); };
  for (var it = 0; it < 300 && worst(r) > 1e-13; it++) {
    var J = [], h = 1e-7, j, i;
    for (j = 0; j < n; j++) { var xp = x.slice(); xp[j] += h; var rp = F(xp); J.push(rp.map(function (v, k) { return (v - r[k]) / h; })); } // J[j][k] = d r_k / d x_j
    var A = [], g = [];
    for (i = 0; i < n; i++) { A.push(new Array(n)); g.push(0); for (var k = 0; k < r.length; k++) g[i] -= J[i][k] * r[k]; }
    for (i = 0; i < n; i++) for (j = i; j < n; j++) { var s = 0; for (var k2 = 0; k2 < r.length; k2++) s += J[i][k2] * J[j][k2]; A[i][j] = s; A[j][i] = s; }
    var done = false;
    for (var tries = 0; tries < 30 && !done; tries++) {
      var B = A.map(function (row, ri) { var cp = row.slice(); cp[ri] += mu; return cp; }), d = vsSolveLinear(B, g, n);
      if (d) { var xn = x.map(function (v, q) { return v + d[q]; }), rn = F(xn), cn = norm(rn); if (cn < c) { x = xn; r = rn; c = cn; mu = Math.max(mu / 10, 1e-15); done = true; continue; } }
      mu *= 10;
    }
    if (!done) break;
  }
  return { x: x, ok: worst(r) < 1e-9 };
}
// one sketch feature (features JSON) -> { ok, why, ids, x0 (as drawn), build(env) -> { F, bad }, ends(x) } or { ok: false, why }
// round 56: the solver takes lines, arcs, circles and points. Each entity is a block of numbers in x:
//   line: start x, y, end x, y (4)      arc: center x, y, start x, y, end x, y (6; start and end stay the same distance from the center)
//   circle: center x, y, radius (3)     point: x, y (2)
// A point named in a constraint is "id.start" / "id.end" (line or arc ends), "id.center" (arc / circle center) or the id of a sketch point.
var VS_TYPES = ['COINCIDENT', 'HORIZONTAL', 'VERTICAL', 'PARALLEL', 'PERPENDICULAR', 'EQUAL', 'LENGTH', 'DISTANCE', 'ANGLE', 'DIAMETER', 'RADIUS', 'TANGENT', 'CONCENTRIC', 'MIDPOINT'];
function vsArcPoints(g, t0, t1) { // a BTCurveGeometryCircle arc -> [center, start, end, ccw]
  var sign = g.clockwise ? -1 : 1, a0 = Math.atan2(g.yDir == null ? 0 : g.yDir, g.xDir == null ? 1 : g.xDir);
  var at = function (t) { var a = a0 + sign * t; return [g.xCenter + g.radius * Math.cos(a), g.yCenter + g.radius * Math.sin(a)]; };
  return [[g.xCenter, g.yCenter], at(t0), at(t1), (sign > 0) === (t1 >= t0)];
}
function vsArcMid(c, s, e, ccw) { // the point half way along an arc from s to e around c (ccw = counter-clockwise from s to e)
  var r = Math.hypot(s[0] - c[0], s[1] - c[1]), as = Math.atan2(s[1] - c[1], s[0] - c[0]), ae = Math.atan2(e[1] - c[1], e[0] - c[0]), two = 2 * Math.PI;
  var d = ccw ? ((ae - as) % two + two) % two : ((as - ae) % two + two) % two;
  if (d < 1e-12) d = two;
  var am = as + (ccw ? d / 2 : -d / 2);
  return [c[0] + r * Math.cos(am), c[1] + r * Math.sin(am)];
}
function vsCircleOf3(s, m, e) { // circle through three points -> { c, r, ccw } (ccw: s -> m -> e turns counter-clockwise) or null
  var ax = s[0], ay = s[1], bx = m[0], by = m[1], cx = e[0], cy = e[1], d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-18) return null;
  var a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  var ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d, uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  return { c: [ux, uy], r: Math.hypot(ax - ux, ay - uy), ccw: ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) > 0 };
}
function vsProblem(feature) {
  var ents = [], byId = {}, x0 = [], why = '';
  (feature.entities || []).forEach(function (en) {
    if (why) return;
    var g = en.geometry || {}, bt = String(g.btType || ''), ebt = String(en.btType || ''), id = en.entityId, o = x0.length, it;
    if (bt.indexOf('BTCurveGeometryLine') === 0) {
      x0.push(g.pntX + g.dirX * en.startParam, g.pntY + g.dirY * en.startParam, g.pntX + g.dirX * en.endParam, g.pntY + g.dirY * en.endParam);
      it = { id: id, kind: 'line', o: o };
    } else if (bt.indexOf('BTCurveGeometryCircle') === 0) {
      var full = /^BTMSketchCurve-/.test(ebt) || en.startParam == null || en.endParam == null || Math.abs(Math.abs(en.endParam - en.startParam) - 2 * Math.PI) < 1e-9;
      if (full) { x0.push(g.xCenter, g.yCenter, g.radius); it = { id: id, kind: 'circle', o: o, center: en.centerId || id + '.center' }; }
      else { var ap = vsArcPoints(g, en.startParam, en.endParam); x0.push(ap[0][0], ap[0][1], ap[1][0], ap[1][1], ap[2][0], ap[2][1]); it = { id: id, kind: 'arc', o: o, ccw: ap[3], center: en.centerId || id + '.center' }; }
    } else if (/^BTMSketchPoint/.test(ebt) && typeof en.x === 'number' && typeof en.y === 'number') {
      x0.push(en.x, en.y); it = { id: id, kind: 'point', o: o };
    } else { why = 'it has ' + (/Ellipse|Spline|Bspline|Interpolated/i.test(bt + ebt) ? 'an ellipse or spline' : 'a curve it cannot read') + ' (lines, arcs, circles and points follow variables)'; return; }
    ents.push(it); byId[id] = it; if (it.center) byId[it.center] = { centerOf: it };
  });
  if (why) return { ok: false, why: why };
  if (!ents.length) return { ok: false, why: 'it has no lines' };
  if (ents.length > 150) return { ok: false, why: 'it has more than 150 lines / curves (too many to work out again)' };
  var PT = function (x, ref) { // -> [x, y] or null
    if (!ref) return null;
    var hit = byId[ref];
    if (hit && hit.centerOf) { var c = hit.centerOf; return [x[c.o], x[c.o + 1]]; }
    if (hit && hit.kind === 'point') return [x[hit.o], x[hit.o + 1]];
    var m = /^(.*)\.(start|end|center)$/.exec(ref), en = m && byId[m[1]];
    if (!en || en.centerOf) return null;
    if (m[2] === 'center') return en.kind === 'arc' || en.kind === 'circle' ? [x[en.o], x[en.o + 1]] : null;
    if (en.kind === 'line') return m[2] === 'start' ? [x[en.o], x[en.o + 1]] : [x[en.o + 2], x[en.o + 3]];
    if (en.kind === 'arc') return m[2] === 'start' ? [x[en.o + 2], x[en.o + 3]] : [x[en.o + 4], x[en.o + 5]];
    return null;
  };
  var LN = function (x, ref) { var en = byId[ref]; return en && en.kind === 'line' ? [x[en.o], x[en.o + 1], x[en.o + 2], x[en.o + 3]] : null; };
  var CR = function (x, ref) { // arc / circle -> { c, r }
    var en = byId[ref];
    if (!en || (en.kind !== 'arc' && en.kind !== 'circle')) return null;
    if (en.kind === 'circle') return { c: [x[en.o], x[en.o + 1]], r: x[en.o + 2] };
    return { c: [x[en.o], x[en.o + 1]], r: Math.hypot(x[en.o + 2] - x[en.o], x[en.o + 3] - x[en.o + 1]) };
  };
  var kindOf = function (ref) { if (PT(x0, ref)) return 'pt'; if (LN(x0, ref)) return 'line'; if (CR(x0, ref)) return 'curve'; return null; };
  var specs = [];
  (feature.constraints || []).forEach(function (c) {
    if (why) return;
    var pm = {}; (c.parameters || []).forEach(function (p) { pm[p.parameterId] = p; });
    var has = function (k) { return pm[k] && (pm[k].queries ? pm[k].queries.length > 0 : true); };
    var sv = function (k) { return pm[k] && typeof pm[k].value === 'string' ? pm[k].value : null; };
    var ty = c.constraintType, a = sv('localFirst') || sv('localEntity1'), b = sv('localSecond') || sv('localEntity2');
    var ext = has('externalFirst') || has('externalSecond') || has('externalEntity1') || has('externalEntity2');
    var dimP = ty === 'ANGLE' ? pm.angle : pm.length;
    var spec = { ty: ty, a: a, b: b, ext: ext, dim: dimP && dimP.expression != null ? dimP.expression : null, dir: pm.direction ? pm.direction.value : null };
    if (VS_TYPES.indexOf(ty) < 0) { why = 'a ' + String(ty).toLowerCase() + ' constraint is not handled'; return; }
    if (ty === 'DISTANCE' && pm.direction && pm.direction.value !== 'MINIMUM') { why = 'a distance dimension that is not the shortest distance is not handled'; return; }
    [a, b].forEach(function (r) { if (r && !kindOf(r)) why = why || 'it ties to something it cannot find (' + r + ')'; });
    if (why) return;
    spec.ka = a ? kindOf(a) : null; spec.kb = b ? kindOf(b) : null;
    var pair = [spec.ka, spec.kb].filter(Boolean).sort().join('+');
    if (ext) {
      if (!((ty === 'COINCIDENT' || ty === 'HORIZONTAL' || ty === 'VERTICAL' || ty === 'MIDPOINT') && (spec.ka === 'pt' || spec.kb === 'pt'))) { why = 'a ' + String(ty).toLowerCase() + ' constraint tied to something outside the sketch is not handled' + (spec.ka === 'pt' || spec.kb === 'pt' ? '' : ' (on a line or curve)'); return; }
      specs.push(spec); return;
    }
    var okPairs = {
      COINCIDENT: ['pt+pt', 'line+pt', 'curve+pt', 'line+line', 'curve+curve'], HORIZONTAL: ['line', 'pt+pt'], VERTICAL: ['line', 'pt+pt'],
      PARALLEL: ['line+line'], PERPENDICULAR: ['line+line'], EQUAL: ['line+line', 'curve+curve'], LENGTH: ['line'],
      DISTANCE: ['line+line', 'line+pt', 'pt+pt', 'curve+line', 'curve+pt', 'curve+curve'], ANGLE: ['line+line'], DIAMETER: ['curve'], RADIUS: ['curve'],
      TANGENT: ['curve+line', 'curve+curve'], CONCENTRIC: ['curve+curve', 'curve+pt'], MIDPOINT: ['line+pt']
    };
    if (okPairs[ty].indexOf(pair) < 0) { why = 'a ' + String(ty).toLowerCase() + ' constraint between a ' + pair.replace('pt', 'point').replace('+', ' and a ') + ' is not handled'; return; }
    specs.push(spec);
  });
  if (why) return { ok: false, why: why };
  // a distance to a circle or arc is measured to its center (Onshape's default for a dimension picked on a circle)
  var DP = function (x, ref, k) { if (k === 'curve') { var q = CR(x, ref); return q ? q.c : null; } return PT(x, ref); };
  var lineDist = function (l, p) { var dx = l[2] - l[0], dy = l[3] - l[1], len = Math.hypot(dx, dy) || 1e-12; return ((p[0] - l[0]) * dy - (p[1] - l[1]) * dx) / len; };
  var dist = function (s, x) { // signed distance used by DISTANCE
    var la = LN(x, s.a), lb = LN(x, s.b), pa = la ? null : DP(x, s.a, s.ka), pb = lb ? null : DP(x, s.b, s.kb);
    if (la && lb) return lineDist(la, [lb[0], lb[1]]);
    if (la && pb) return lineDist(la, pb);
    if (pa && lb) return lineDist(lb, pa);
    if (pa && pb) return Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
    return 0;
  };
  var ang = function (la, lb) { return Math.atan2((la[2] - la[0]) * (lb[3] - lb[1]) - (la[3] - la[1]) * (lb[2] - lb[0]), (la[2] - la[0]) * (lb[2] - lb[0]) + (la[3] - la[1]) * (lb[3] - lb[1])); };
  var wrap = function (a) { var two = 2 * Math.PI; a = ((a + Math.PI) % two + two) % two - Math.PI; return a; };
  specs.forEach(function (s) {
    if (s.ty === 'DISTANCE') { var d0 = dist(s, x0); s.iv = d0 < 0 ? -1 : 1; }
    if (s.ty === 'ANGLE') s.th0 = ang(LN(x0, s.a), LN(x0, s.b));
    if (s.ty === 'TANGENT' && s.ka === 'curve' && s.kb === 'curve') { var q1 = CR(x0, s.a), q2 = CR(x0, s.b), dd = Math.hypot(q1.c[0] - q2.c[0], q1.c[1] - q2.c[1]); s.outer = Math.abs(dd - (q1.r + q2.r)) <= Math.abs(dd - Math.abs(q1.r - q2.r)); }
  });
  function build(env) {
    var vals = [], bad = '';
    specs.forEach(function (s) {
      if (s.dim !== null && ['LENGTH', 'DISTANCE', 'ANGLE', 'DIAMETER', 'RADIUS'].indexOf(s.ty) >= 0) { var v = vsEval(s.dim, env); if (v === null) bad = bad || ('a dimension (' + s.dim + ') cannot be worked out'); vals.push(v); }
      else vals.push(null);
    });
    specs.forEach(function (s, si) { // an angle dimension: of the four ways the value can sit between the two lines, the one nearest the drawing
      if (s.ty !== 'ANGLE' || vals[si] === null) return;
      var v = Math.abs(vals[si]), cands = [v, -v, Math.PI - v, v - Math.PI], best = cands[0];
      cands.forEach(function (t) { if (Math.abs(wrap(t - s.th0)) < Math.abs(wrap(best - s.th0))) best = t; });
      s.target = best;
    });
    var F = function (x) {
      var r = [];
      ents.forEach(function (en) { if (en.kind === 'arc') r.push(Math.hypot(x[en.o + 2] - x[en.o], x[en.o + 3] - x[en.o + 1]) - Math.hypot(x[en.o + 4] - x[en.o], x[en.o + 5] - x[en.o + 1])); });
      specs.forEach(function (s, si) {
        var pa = PT(x, s.a), pb = PT(x, s.b), la = LN(x, s.a), lb = LN(x, s.b), ca = CR(x, s.a), cb = CR(x, s.b), val = vals[si] === null ? 0 : Math.abs(vals[si]);
        if (s.ext) { var q = pa || pb, q0 = pa ? PT(x0, s.a) : PT(x0, s.b), k = s.ty === 'HORIZONTAL' ? [1] : s.ty === 'VERTICAL' ? [0] : [0, 1]; k.forEach(function (i) { r.push(q[i] - q0[i]); }); return; }
        switch (s.ty) {
          case 'COINCIDENT':
            if (pa && pb) r.push(pa[0] - pb[0], pa[1] - pb[1]);
            else if ((pa && lb) || (la && pb)) r.push(lineDist(la || lb, pa || pb));
            else if ((pa && cb) || (ca && pb)) { var cc = ca || cb, pp = pa || pb; r.push(Math.hypot(pp[0] - cc.c[0], pp[1] - cc.c[1]) - cc.r); }
            else if (la && lb) r.push(lineDist(la, [lb[0], lb[1]]), lineDist(la, [lb[2], lb[3]]));
            else if (ca && cb) r.push(ca.c[0] - cb.c[0], ca.c[1] - cb.c[1], ca.r - cb.r);
            break;
          case 'HORIZONTAL': case 'VERTICAL': {
            var k2 = s.ty === 'HORIZONTAL' ? 1 : 0;
            if (la && !s.b) r.push(la[k2] - la[k2 + 2]); else if (pa && pb) r.push(pa[k2] - pb[k2]); else r.push(0);
            break; }
          case 'PARALLEL': r.push(Math.sin(ang(la, lb))); break;
          case 'PERPENDICULAR': r.push(Math.cos(ang(la, lb))); break;
          case 'EQUAL': if (la && lb) r.push(Math.hypot(la[2] - la[0], la[3] - la[1]) - Math.hypot(lb[2] - lb[0], lb[3] - lb[1])); else r.push(ca.r - cb.r); break;
          case 'LENGTH': r.push(Math.hypot(la[2] - la[0], la[3] - la[1]) - val); break;
          case 'DISTANCE': r.push((s.iv < 0 && (la || lb) ? -1 : 1) * dist(s, x) - val);
            if (la && lb) r.push(Math.sin(ang(la, lb))); // a distance from one line to another keeps them parallel (as Onshape does)
            break;
          case 'ANGLE': r.push(wrap(ang(la, lb) - (s.target === undefined ? s.th0 : s.target))); break;
          case 'DIAMETER': r.push(2 * (ca || cb).r - val); break;
          case 'RADIUS': r.push((ca || cb).r - val); break;
          case 'TANGENT':
            if (ca && cb) { var dd2 = Math.hypot(ca.c[0] - cb.c[0], ca.c[1] - cb.c[1]); r.push(s.outer ? dd2 - (ca.r + cb.r) : dd2 - Math.abs(ca.r - cb.r)); }
            else { var c3 = ca || cb, l3 = la || lb; r.push(Math.abs(lineDist(l3, c3.c)) - c3.r); }
            break;
          case 'CONCENTRIC': { var p1 = ca ? ca.c : pa, p2 = cb ? cb.c : pb; r.push(p1[0] - p2[0], p1[1] - p2[1]); break; }
          case 'MIDPOINT': { var lm = la || lb, pm2 = pa || pb; r.push(pm2[0] - (lm[0] + lm[2]) / 2, pm2[1] - (lm[1] + lm[3]) / 2); break; }
          default: break;
        }
      });
      return r;
    };
    return { F: F, bad: bad };
  }
  var hasVarDim = specs.some(function (s) { return s.dim !== null && /#/.test(s.dim); });
  var names = {};
  specs.forEach(function (s) { if (s.dim !== null) (String(s.dim).match(/#([A-Za-z_]\w*)/g) || []).forEach(function (m) { names[m.slice(1)] = true; }); });
  var levelPts = function (x) { // the positions the size plan reads levels from: line ends, arc ends, points (not centers, not arc middles)
    var us = [], vs = [];
    ents.forEach(function (en) {
      var pts = en.kind === 'line' ? [[x[en.o], x[en.o + 1]], [x[en.o + 2], x[en.o + 3]]] : en.kind === 'arc' ? [[x[en.o + 2], x[en.o + 3]], [x[en.o + 4], x[en.o + 5]]] : en.kind === 'point' ? [[x[en.o], x[en.o + 1]]] : [];
      pts.forEach(function (p) { us.push(p[0]); vs.push(p[1]); });
    });
    return { u: us, v: vs };
  };
  return { ok: true, ents: ents, ids: ents.map(function (e) { return e.id; }), x0: x0, build: build, hasVarDim: hasVarDim, varNames: Object.keys(names), levelPts: levelPts };
}
function vsLevelsOf(pr, x) { // [u levels, v levels] exactly as the size plan reads them
  var lp = pr.levelPts(x);
  return { u: levelsOf(lp.u), v: levelsOf(lp.v) };
}
// features JSON (array) -> { sketches: { featureId: { ok, why, changed, ends: { entityId: [[x, y], [x, y]] }, arcs: { id: { center, mid } },
//   circles: { id: { center, radius } }, points: { id: [x, y] }, model } }, vars: { name: value }, notes }
function solveVariableSketches(features) {
  var env = {}, types = {}, out = { sketches: {}, notes: [] };
  (features || []).forEach(function (f) {
    if (!f || f.suppressed) return;
    if (f.featureType === 'assignVariable') {
      var v = vsVarOf(f, env);
      if (v) { if (v.value === null) delete env[v.name]; else env[v.name] = v.value; types[v.name] = v.type; }
      return;
    }
    if (f.featureType !== 'newSketch' || !(f.constraints || []).length) return;
    var pr = vsProblem(f);
    if (!pr.ok) { if (/follow|handled|find|lines|work out/.test(pr.why) && (f.constraints || []).some(function (c) { return (c.parameters || []).some(function (p) { return /#/.test(p.expression || ''); }); })) out.notes.push(f.name + ': ' + pr.why + ', so it stays as drawn.'); return; }
    if (!pr.hasVarDim) return;
    var miss = pr.varNames.filter(function (n) { return env[n] === undefined; });
    if (miss.length) { out.notes.push(f.name + ': its size follows ' + miss.map(function (n) { return '#' + n; }).join(', ') + ', which is not set by a Variable feature above it, so it stays as drawn.'); return; }
    var base = pr.build(env);
    if (base.bad) { out.notes.push(f.name + ': ' + base.bad + ', so it stays as drawn.'); return; }
    var r0 = base.F(pr.x0), worst0 = r0.reduce(function (a, b) { return Math.max(a, Math.abs(b)); }, 0), x = pr.x0, changed = false;
    if (worst0 > 1e-9) {
      var sol = vsLM(base.F, pr.x0);
      if (!sol.ok) { out.notes.push(f.name + ': the sketch could not be worked out at the variables\' values, so it stays as drawn.'); return; }
      x = sol.x; changed = true;
    }
    // how each size follows each variable: solve again with the variable a little bigger (straight lines: exact; arcs / circles: the sizes are still
    // read only from line ends, arc ends and points, which move in a straight line with the variable for the small step)
    var lv0 = vsLevelsOf(pr, x), step = 0.001, okModel = true;
    var modelTerms = { x: lv0.u.d.map(function () { return []; }), y: lv0.v.d.map(function () { return []; }) };
    pr.varNames.forEach(function (n) {
      if (!okModel) return;
      if (types[n] === 'NUMBER' || types[n] === 'ANY') { okModel = false; out.notes.push(f.name + ': it follows the number variable #' + n + ' (a plain number, not a length); a size box for that one does not move its in-between sizes.'); return; }
      var env2 = {}; Object.keys(env).forEach(function (k) { env2[k] = env[k]; }); env2[n] = env[n] + step;
      var b2 = pr.build(env2), s2 = vsLM(b2.F, x);
      if (!s2.ok) { okModel = false; return; }
      var lv2 = vsLevelsOf(pr, s2.x);
      if (lv2.u.d.length !== lv0.u.d.length || lv2.v.d.length !== lv0.v.d.length) { okModel = false; return; }
      [['x', lv0.u, lv2.u], ['y', lv0.v, lv2.v]].forEach(function (ax) {
        ax[1].d.forEach(function (d, k) { var c = (ax[2].d[k] - d) / step; if (k > 0 && Math.abs(c) > 1e-7) modelTerms[ax[0]][k].push([n, Math.round(c * 1e9) / 1e9, env[n]]); });
      });
    });
    var ends = {}, arcs = {}, circles = {}, points = {};
    var snap = function (v) { return Math.round(v * 1e10) / 1e10 + 0; }; // 0.1 nanometre: no -3.9e-17 noise
    var P2 = function (i) { return [snap(x[i]), snap(x[i + 1])]; };
    pr.ents.forEach(function (en) {
      if (en.kind === 'line') ends[en.id] = [P2(en.o), P2(en.o + 2)];
      else if (en.kind === 'arc') { var c = [x[en.o], x[en.o + 1]], s = [x[en.o + 2], x[en.o + 3]], e = [x[en.o + 4], x[en.o + 5]], m = vsArcMid(c, s, e, en.ccw); ends[en.id] = [P2(en.o + 2), P2(en.o + 4)]; arcs[en.id] = { center: P2(en.o), mid: [snap(m[0]), snap(m[1])], ccw: en.ccw }; }
      else if (en.kind === 'circle') circles[en.id] = { center: P2(en.o), radius: snap(x[en.o + 2]) };
      else if (en.kind === 'point') points[en.id] = P2(en.o);
    });
    out.sketches[f.featureId] = { ok: true, changed: changed, ends: ends, arcs: arcs, circles: circles, points: points, model: okModel ? { x: lv0.u.d.map(function (d, k) { return { d: d, t: modelTerms.x[k] }; }), y: lv0.v.d.map(function (d, k) { return { d: d, t: modelTerms.y[k] }; }) } : null };
  });
  out.vars = env;
  return out;
}

// ---------- round 55page: the same smart sizing for pasted Show code ----------
// A pasted Show code keeps each sketch's lines (their last drawn place, or a solver guess) together with its dimensions and constraints, and Variable
// features with their saved expressions. The panel gets the same facts from the features JSON; here they are turned into the same shape and given to
// solveVariableSketches(), so the page and the panel work sizes out with ONE solver: the sketch is worked out at the saved variable values (sk.solved),
// and how each size follows each variable (sk.sizeModel) travels on to the size plan. Sketches the solver cannot take stay as drawn, with a note.
var SHOWSK_RECT = { bottom: [0, 0, 1, 0], right: [1, 0, 1, 1], top: [0, 1, 1, 1], left: [0, 0, 0, 1] }; // [startX, startY, endX, endY] as 0 = first corner, 1 = second
function showVarFeature(f) { // a parsed Variable feature -> a features-JSON assignVariable, or null
  if (f.callee == null || !/(^|::)assignVariable$/.test(f.callee) || f.suppressed) return null;
  var get = function (k) { var e = (f.entries || []).filter(function (en) { return en.key === k; })[0]; return e ? String(e.value).trim() : null; };
  var nm = get('name'), tp = get('variableType'), mt = nm && /^"((?:[^"\\]|\\.)*)"$/.exec(nm), kt = tp && /VariableType\.(\w+)/.exec(tp);
  if (!mt || !kt) return null;
  var key = { LENGTH: 'lengthValue', ANGLE: 'angleValue', NUMBER: 'numberValue', ANY: 'anyValue' }[kt[1]], raw = key ? get(key) : null;
  if (raw === null) return null;
  var ex = /'expression'\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw), expr = ex ? ex[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : (/^-?[\d.]+(?:[eE][-+]?\d+)?$/.test(raw) ? raw : null);
  if (expr === null) return null;
  return { featureType: 'assignVariable', featureId: f.fid, parameters: [{ parameterId: 'name', value: mt[1] }, { parameterId: 'variableType', value: kt[1] }, { parameterId: key, expression: expr }] };
}
function showSketchFeature(f, parsedNotes) { // a parsed sketch -> a features-JSON newSketch (lines, rectangles as four lines, constraints), or null
  var sk = f.sketch;
  if (!sk || !sk.body || sk.sizeModel) return null;
  var gs = guessNumbers(sk), ents = [], cons = [], bad = false, curveWhy = '';
  var lineGeom = function (id, s, e) { var dx = e[0] - s[0], dy = e[1] - s[1], len = Math.hypot(dx, dy); if (!(len > 0)) { bad = true; return; } ents.push({ entityId: id, geometry: { btType: 'BTCurveGeometryLine-117', pntX: s[0], pntY: s[1], dirX: dx / len, dirY: dy / len }, startParam: 0, endParam: len }); };
  sizeCallsOf(sk.body).forEach(function (c) {
    var idm = /^"((?:[^"\\]|\\.)*)"$/.exec(c.args[1] || ''), map = c.args[2] || '';
    if (c.fn === 'skSolve' || c.fn === 'skSetInitialGuess' || !idm) return;
    var id = idm[1], g = gs[id];
    if (c.fn === 'skLineSegment') {
      var s = readVec2(entryOf(map, 'start')), e = readVec2(entryOf(map, 'end'));
      if ((!s || !e) && g && g.length === 6) { s = [g[0] + g[4] * g[2], g[1] + g[4] * g[3]]; e = [g[0] + g[5] * g[2], g[1] + g[5] * g[3]]; }
      if (!s || !e) { bad = true; return; }
      lineGeom(id, s, e);
    } else if (c.fn === 'skRectangle') {
      var a = readVec2(entryOf(map, 'firstCorner')), b = readVec2(entryOf(map, 'secondCorner'));
      if (!a || !b) { bad = true; return; }
      Object.keys(SHOWSK_RECT).forEach(function (nm) { var r = SHOWSK_RECT[nm], P = [a, b]; lineGeom(id + '.' + nm, [P[r[0]][0], P[r[1]][1]], [P[r[2]][0], P[r[3]][1]]); });
    } else if (c.fn === 'skConstraint') {
      var ty = /ConstraintType\.(\w+)/.exec(entryOf(map, 'constraintType') || ''), ps = [];
      if (!ty) { bad = true; return; }
      ['localFirst', 'localSecond', 'localEntity1', 'localEntity2'].forEach(function (k) { var t = entryOf(map, k), q = t && /^"((?:[^"\\]|\\.)*)"$/.exec(t.trim()); if (q) ps.push({ parameterId: k, value: q[1] }); });
      ['externalFirst', 'externalSecond', 'externalEntity1', 'externalEntity2'].forEach(function (k) { if (entryOf(map, k) !== null) ps.push({ parameterId: k, queries: [{}] }); });
      ['length', 'angle'].forEach(function (k) { // round 56: angle dimensions too
        var ln = entryOf(map, k);
        if (ln === null) return;
        var dv = dimValueOf(ln), lv = numWithUnit(dv.inner), am = k === 'angle' && new RegExp('^(' + NUM + ')\\s*\\*\\s*(degree|radian)$').exec(dv.inner);
        ps.push({ parameterId: k, expression: dv.expr !== null ? dv.expr : am ? am[1] + (am[2] === 'degree' ? ' deg' : ' rad') : (lv === null ? null : lv + (k === 'angle' ? ' rad' : ' m')) });
      });
      var dr = /DimensionDirection\.(\w+)/.exec(entryOf(map, 'direction') || '');
      if (dr) ps.push({ parameterId: 'direction', value: dr[1] });
      cons.push({ constraintType: ty[1], parameters: ps });
    } else if (c.fn === 'skPoint') { // round 56
      var pp = readVec2(entryOf(map, 'position')) || (g && g.length === 2 ? [g[0], g[1]] : null);
      if (!pp) { bad = true; return; }
      ents.push({ entityId: id, btType: 'BTMSketchPoint-158', x: pp[0], y: pp[1] });
    } else if (c.fn === 'skArc') { // round 56: through its start, middle and end
      var dc = decodeSketchCurves(sk)[id] || {}, as = readVec2(entryOf(map, 'start')), am = readVec2(entryOf(map, 'mid')), ae = readVec2(entryOf(map, 'end'));
      if ((!as || !am || !ae) && dc.kind === 'arc') { as = dc.s; am = dc.m; ae = dc.e; }
      var cr = as && am && ae ? vsCircleOf3(as, am, ae) : null;
      if (!cr) { curveWhy = curveWhy || ('arc ' + id + ' has no position the page can read (only the solver\'s starting guess)'); return; }
      var a0 = Math.atan2(as[1] - cr.c[1], as[0] - cr.c[0]), a1 = Math.atan2(ae[1] - cr.c[1], ae[0] - cr.c[0]), two = 2 * Math.PI;
      var sw = cr.ccw ? ((a1 - a0) % two + two) % two : ((a0 - a1) % two + two) % two;
      ents.push({ entityId: id, btType: 'BTMSketchCurveSegment-155', geometry: { btType: 'BTCurveGeometryCircle-115', xCenter: cr.c[0], yCenter: cr.c[1], radius: cr.r, xDir: 1, yDir: 0, clockwise: !cr.ccw }, startParam: cr.ccw ? a0 : -a0, endParam: (cr.ccw ? a0 : -a0) + sw });
    } else if (c.fn === 'skCircle') {
      var dk = decodeSketchCurves(sk)[id] || {}, cc = readVec2(entryOf(map, 'center')), rt = entryOf(map, 'radius'), rr = rt === null ? null : numWithUnit(rt);
      if ((!cc || rr === null) && dk.kind === 'circle') { cc = dk.c; rr = dk.r; }
      if (!cc || rr === null) { curveWhy = curveWhy || ('circle ' + id + ' has no position the page can read (only the solver\'s starting guess)'); return; }
      ents.push({ entityId: id, btType: 'BTMSketchCurve-4', geometry: { btType: 'BTCurveGeometryCircle-115', xCenter: cc[0], yCenter: cc[1], radius: rr, xDir: 1, yDir: 0, clockwise: false } });
    } else ents.push({ entityId: id, btType: 'BTMSketchCurve-4', geometry: { btType: c.fn === 'skEllipse' ? 'BTCurveGeometryEllipse' : 'BTCurveGeometrySpline' } });
  });
  if (curveWhy && cons.some(function (cn) { return cn.parameters.some(function (p) { return /#/.test(p.expression || ''); }); })) { parsedNotes.push(f.name + ': ' + curveWhy + ', so it stays as drawn.'); return null; }
  if (bad || !ents.length || !cons.length) return null;
  return { featureType: 'newSketch', featureId: f.fid, name: f.name, entities: ents, constraints: cons };
}
// parsed Show code -> adds sk.solved ({ ends }) and sk.sizeModel to every sketch whose dimensions follow Variables
function attachSizeModels(parsed) {
  var pseudo = [], byId = {}, curveNotes = [];
  (parsed.features || []).forEach(function (f) {
    var v = showVarFeature(f);
    if (v) { pseudo.push(v); return; }
    if (!f.sketchLike) return;
    var s = showSketchFeature(f, curveNotes);
    if (s) { pseudo.push(s); byId[f.fid] = f; }
  });
  curveNotes.forEach(function (n) { parsed.notes.push('Sizes: ' + n); });
  if (!pseudo.length) return parsed;
  var res = solveVariableSketches(pseudo);
  Object.keys(res.sketches).forEach(function (fid) {
    var r = res.sketches[fid], f = byId[fid];
    if (!f || !r || !r.ok) return;
    f.sketch.solved = { ends: r.ends, arcs: r.arcs, circles: r.circles, points: r.points, changed: !!r.changed };
    if (r.model) f.sketch.sizeModel = r.model;
  });
  (res.notes || []).forEach(function (n) { parsed.notes.push('Sizes: ' + n); });
  return parsed;
}

// round 55vars: the saved value of a Variable feature as the expression text Onshape keeps ("40 in", "#Panel==30?16.25in:17.125in", "30"); null when not readable
function varExprOf(f) {
  var e = (f.entries || []).filter(function (en) { return en.key === f.varValueKey; })[0];
  if (!e) return null;
  var t = String(e.value).trim(), m = /'expression'\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(t);
  if (m) return m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  return /^-?[\d.]+(?:[eE][-+]?\d+)?$/.test(t) ? t : null;
}
function varIsLength(f) { var e = (f.entries || []).filter(function (en) { return en.key === 'variableType'; })[0]; return !!(e && /\bLENGTH\b/.test(e.value)); }
var FS_UNITNAME = { 'in': 'inch', inch: 'inch', mm: 'millimeter', cm: 'centimeter', m: 'meter', ft: 'foot', foot: 'foot', yd: 'yard', deg: 'degree', degree: 'degree', rad: 'radian' };
// an Onshape variable expression ("#Panel==30?16.25in:17.125in") -> FeatureScript text; resolve(name) gives the text for #name (or null: not known)
function vsToFs(expr, resolve) {
  var s = String(expr == null ? '' : expr).trim(), bad = false, refs = [];
  if (!s) return null;
  s = s.replace(/\blookup\s*\(\s*(['"])([A-Za-z_]\w*)\1\s*\)/g, '#$2');
  s = s.replace(/\bgetVariable\s*\(\s*context\s*,\s*(['"])([A-Za-z_]\w*)\1\s*\)/g, '#$2');
  if (/[^0-9A-Za-z_#.,\s+\-*\/()?:=!<>&|]/.test(s) || /(^|[^=!<>])=([^=]|$)/.test(s)) return null;
  var t = s.replace(/#([A-Za-z_]\w*)/g, function (m, n) { var r = resolve(n); if (r === null || r === undefined) bad = true; refs.push('(' + r + ')'); return '@' + (refs.length - 1) + '@'; });
  t = t.replace(/(^|[^\w."@])(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+)\s*(in|inch|mm|cm|ft|foot|yd|deg|degree|rad|m)\b/g, function (m, pre, num, u) { return pre + '(' + num + ' * ' + FS_UNITNAME[u] + ')'; });
  if (bad || /[A-Za-z_]/.test(t.replace(/@\d+@/g, '').replace(/\d[eE][-+]?\d/g, '0').replace(/\b(inch|millimeter|centimeter|foot|yard|degree|radian|meter|true|false|abs|min|max|floor|ceil|round|sqrt)\b/g, ''))) return null;
  return t.replace(/@(\d+)@/g, function (m, i) { return refs[Number(i)]; }).replace(/\s*(==|!=|<=|>=|&&|\|\|)\s*/g, ' $1 ').replace(/\s*\?\s*/g, ' ? ').replace(/\s*:\s*/g, ' : ');
}
// Step Wall fix (Dec 18, 2026): is the side profile tied to the plan sketch?
// - our saved Show code says so with the "// preset-sketch-ext-span" marker
// - real Onshape Show code has no marker: it writes the ties as constraints to something outside the sketch
//   ("externalSecond" : qUnion([X_query]) ...), and X_query points at the plan sketch; a preset copy may keep only the
//   query variables of those ties, which also point at the plan sketch
function profileTiedToPlan(profX, planX) {
  var f = profX && profX.f, sk = f && f.sketch, body = (sk && sk.body) || '';
  if (!body) return false;
  if (/preset-sketch-ext-span/.test(body)) return true;
  var planFid = planX && planX.f && planX.f.fid;
  var qdefs = {};
  body.split(/\r?\n/).forEach(function (ln) { var qm = /^\s*(?:var\s+)?([A-Za-z_]\w*_query)\s*=\s*([\s\S]*?);\s*$/.exec(ln); if (qm) qdefs[qm[1]] = qm[2].trim(); });
  Object.keys(f.qdefs || {}).forEach(function (k) { if (qdefs[k] === undefined) qdefs[k] = f.qdefs[k]; });
  var refsPlan = function (txt) {
    var t = inlineQueries(String(txt || ''), qdefs);
    if (!/qCompressed|qCreatedBy|wireOp|qSketch/.test(t)) return false;
    return planFid ? t.indexOf(planFid) >= 0 : true;
  };
  var tied = false, sawExternal = false;
  sizeCallsOf(body).forEach(function (c) {
    if (c.fn !== 'skConstraint') return;
    var mp = c.args[2] || '';
    ['externalFirst', 'externalSecond', 'externalEntity1', 'externalEntity2'].forEach(function (k) {
      var e = entryOf(mp, k);
      if (e === null) return;
      sawExternal = true;
      if (refsPlan(e)) tied = true;
    });
  });
  if (tied) return true;
  if (sawExternal) return false;
  return Object.keys(qdefs).some(function (k) { return refsPlan(qdefs[k]); });
}
// Step Wall fix (Dec 18, 2026): does a dimension of the side profile really measure run ri (or the overall span, ri = last)?
// Measured = a LENGTH on a horizontal line that runs from the anchor side (level 0) to level ri, or a horizontal DISTANCE between
// level 0 and level ri. A horizontal length that equals the vertical length of a line joined to it (a square notch, often with EQUAL)
// is the notch's own dimension, not a dimension of the run.
function runMeasuredByDim(prSk, body, ri) {
  var ax = prSk.ax, ay = prSk.ay;
  if (!ax || !ay || ri <= 0 || ri >= ax.d.length) return false;
  var lines = {};
  (prSk.ents || []).forEach(function (en) { if (en.fn === 'skLineSegment' && en.pts && en.pts.start && en.pts.end) lines[en.id] = en; });
  var lvl = function (x) { var v = (x - ax.anchor) * ax.sign; for (var k = 0; k < ax.d.length; k++) if (Math.abs(v - ax.d[k]) < 1e-5) return k; return -1; };
  var vlvl = function (y) { var v = (y - ay.anchor) * ay.sign; for (var k = 0; k < ay.d.length; k++) if (Math.abs(v - ay.d[k]) < 1e-5) return k; return -1; };
  var isHoriz = function (en) { return Math.abs(en.pts.start[1] - en.pts.end[1]) < 1e-6 && Math.abs(en.pts.start[0] - en.pts.end[0]) > 1e-6; };
  var isVert = function (en) { return Math.abs(en.pts.start[0] - en.pts.end[0]) < 1e-6 && Math.abs(en.pts.start[1] - en.pts.end[1]) > 1e-6; };
  var baseId = function (ref) { return String(ref || '').replace(/\.(start|end)$/, ''); };
  var lenOf = function (en) { return Math.hypot(en.pts.start[0] - en.pts.end[0], en.pts.start[1] - en.pts.end[1]); };
  var spans = function (a, b) { var la = lvl(a), lb = lvl(b); return (la === 0 && lb === ri) || (lb === 0 && la === ri); };
  var notchLike = function (en) {
    var L = lenOf(en);
    return Object.keys(lines).some(function (id) {
      var v = lines[id];
      if (id === en.id || !isVert(v) || Math.abs(lenOf(v) - L) > 1e-5) return false;
      return [v.pts.start, v.pts.end].some(function (p) { return [en.pts.start, en.pts.end].some(function (q) { return Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-5; }); });
    });
  };
  var found = false;
  sizeCallsOf(body || '').forEach(function (c) {
    if (found || c.fn !== 'skConstraint') return;
    var mp = c.args[2] || '', ty = /ConstraintType\.([A-Z_]+)/.exec(mp);
    if (!ty || (ty[1] !== 'LENGTH' && ty[1] !== 'DISTANCE')) return;
    var q1 = /^\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(entryOf(mp, 'localFirst') || ''), q2 = /^\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(entryOf(mp, 'localSecond') || '');
    if (ty[1] === 'LENGTH') {
      var en = q1 && lines[q1[1]];
      if (!en || !isHoriz(en)) return;
      if (!spans(en.pts.start[0], en.pts.end[0])) return;
      if (notchLike(en)) return;
      found = true;
      return;
    }
    // DISTANCE: horizontal only when both references sit on vertical levels and the two levels are level 0 and ri
    var refX = function (q) {
      if (!q) return null;
      var ref = q[1], b = baseId(ref), en = lines[b];
      if (!en) return null;
      if (/\.start$/.test(ref)) return en.pts.start[0];
      if (/\.end$/.test(ref)) return en.pts.end[0];
      return isVert(en) ? en.pts.start[0] : null;
    };
    var x1 = refX(q1), x2 = refX(q2);
    if (x1 === null || x2 === null) return;
    if (spans(x1, x2)) found = true;
  });
  return found;
}
// plan the variables for the plan sketch (and the side profile sketch, when there is one): { sketches: { fid: {...} }, groups: [...], notes }
// Dec 21, 2026 (Steps - 3 / Step Wall): read the side profile's dimensions and EQUAL constraints the way the sketch has them.
// A dimension can measure one segment between two levels (a step-to-step riser, not only a level from the floor), and EQUAL ties
// segments together (bottom riser = top riser, notch run = notch height, the treads equal). Levels that no dimension measures are
// worked out from those, so the dialog only asks for the dimensions that are really in the sketch.
// -> { ay: {boxes, derived, rules}, ax: {...} } or null when the sketch has no such constraints / the levels are not fully worked out.
function profileSegmentPlan(prSk, body) {
  var axR = prSk.ax, ayH = prSk.ay;
  if (!axR || !ayH || !axR.names || !ayH.names) return null;
  var lines = {};
  (prSk.ents || []).forEach(function (en) { if (en.fn === 'skLineSegment' && en.id && en.pts && en.pts.start && en.pts.end) lines[en.id] = en; });
  var isH = function (en) { return Math.abs(en.pts.start[1] - en.pts.end[1]) < 1e-6 && Math.abs(en.pts.start[0] - en.pts.end[0]) > 1e-6; };
  var isV = function (en) { return Math.abs(en.pts.start[0] - en.pts.end[0]) < 1e-6 && Math.abs(en.pts.start[1] - en.pts.end[1]) > 1e-6; };
  var lvlOf = function (ax, horiz, coord) {
    var v = (coord - ax.anchor) * ax.sign;
    for (var k = 0; k < ax.d.length; k++) if (Math.abs(v - ax.d[k]) < 1e-5) return k;
    return -1;
  };
  // the segment a line is on its own axis: a vertical line spans height levels, a horizontal line spans run levels
  var segOfLine = function (id) {
    var en = lines[id];
    if (!en) return null;
    if (isV(en)) { var a = lvlOf(ayH, false, en.pts.start[1]), b = lvlOf(ayH, false, en.pts.end[1]); if (a < 0 || b < 0 || a === b) return null; return { axis: 'y', a: Math.min(a, b), b: Math.max(a, b) }; }
    if (isH(en)) { var c = lvlOf(axR, true, en.pts.start[0]), d = lvlOf(axR, true, en.pts.end[0]); if (c < 0 || d < 0 || c === d) return null; return { axis: 'x', a: Math.min(c, d), b: Math.max(c, d) }; }
    return null;
  };
  var refOf = function (ref) {
    if (!ref) return null;
    var m = /^"((?:[^"\\]|\\.)*)"$/.exec(ref.trim());
    if (!m) return null;
    var r = m[1], mm = /^(.*)\.(start|end)$/.exec(r), en = lines[mm ? mm[1] : r];
    if (!en) return null;
    var p = mm ? (mm[2] === 'start' ? en.pts.start : en.pts.end) : null;
    return { en: en, p: p, line: !mm };
  };
  var levelOfRef = function (rf, axis) {
    if (!rf) return -1;
    if (rf.p) return axis === 'y' ? lvlOf(ayH, false, rf.p[1]) : lvlOf(axR, true, rf.p[0]);
    if (axis === 'y' && isH(rf.en)) return lvlOf(ayH, false, rf.en.pts.start[1]);
    if (axis === 'x' && isV(rf.en)) return lvlOf(axR, true, rf.en.pts.start[0]);
    return -1;
  };
  var dims = [], equals = [], sawEqual = false;
  sizeCallsOf(body || '').forEach(function (c) {
    if (c.fn !== 'skConstraint') return;
    var mp = c.args[2] || '', ty = /ConstraintType\.([A-Z_]+)/.exec(mp), idm = /^"((?:[^"\\]|\\.)*)"$/.exec(c.args[1] || '');
    if (!ty) return;
    var r1 = refOf(entryOf(mp, 'localFirst') || ''), r2 = refOf(entryOf(mp, 'localSecond') || '');
    if (ty[1] === 'EQUAL') {
      sawEqual = true;
      if (!r1 || !r2 || !r1.line || !r2.line) return;
      var s1 = segOfLine(r1.en.id), s2 = segOfLine(r2.en.id);
      if (s1 && s2) equals.push([s1, s2]);
      return;
    }
    if (ty[1] !== 'LENGTH' && ty[1] !== 'DISTANCE') return;
    var txt = entryOf(mp, 'length');
    if (txt === null) return;
    var dv = dimValueOf(txt), cls = classify(dv.inner, {});
    if (cls.kind !== 'length' || !cls.q || !isFinite(cls.q.num)) return;
    var seg = null;
    if (ty[1] === 'LENGTH') { if (r1 && r1.line) seg = segOfLine(r1.en.id); }
    else if (r1 && r2) {
      ['y', 'x'].some(function (axis) {
        var la = levelOfRef(r1, axis), lb = levelOfRef(r2, axis);
        if (la < 0 || lb < 0 || la === lb) return false;
        seg = { axis: axis, a: Math.min(la, lb), b: Math.max(la, lb) };
        return true;
      });
    }
    if (seg) dims.push({ seg: seg, id: idm ? idm[1] : '', inVal: cls.q.num });
  });
  // saved Show code keeps the dimensions but leaves the EQUAL constraints out: there, segments of the same length that the sketch
  // drew equal are taken as tied (only when the code has no EQUAL at all)
  if (!sawEqual) {
    var segs = [];
    Object.keys(lines).forEach(function (id) { var s = segOfLine(id); if (s) { s.len = s.axis === 'y' ? ayH.d[s.b] - ayH.d[s.a] : axR.d[s.b] - axR.d[s.a]; segs.push(s); } });
    for (var i = 0; i < segs.length; i++) for (var j = i + 1; j < segs.length; j++) {
      if (Math.abs(segs[i].len - segs[j].len) > 1e-6) continue;
      if (segs[i].axis === segs[j].axis && segs[i].a === segs[j].a && segs[i].b === segs[j].b) continue;
      equals.push([segs[i], segs[j]]);
    }
  }
  if (!dims.length) return null;
  // a relative dimension (a segment that does not start at level 0) or an EQUAL between two different segments is what the old boxes miss
  var interesting = dims.some(function (d) { return d.seg.a !== 0; }) || equals.some(function (e) { return !(e[0].axis === e[1].axis && e[0].a === e[1].a && e[0].b === e[1].b); });
  if (!interesting) return null;

  // unknowns: every level of both axes (level 0 = 0), the plan sizes, and one input per dimension
  var vars = [], vid = {};
  var V = function (k) { if (vid[k] === undefined) { vid[k] = vars.length; vars.push(k); } return vid[k]; };
  var yName = function (k) { return k === 0 ? null : ayH.names[k]; };
  var xName = function (k) { return k === 0 ? null : axR.names[k]; };
  var eqs = []; // { c: {var: coef}, rhs: number }
  var posTerm = function (axis, k) { var nm = axis === 'y' ? yName(k) : xName(k); return nm === null ? null : V(axis + ':' + nm); };
  var addEq = function (terms) { var c = {}; terms.forEach(function (t) { c[t[0]] = (c[t[0]] || 0) + t[1]; }); eqs.push(c); };
  dims.forEach(function (d, di) {
    d.key = 'D' + di;
    var t = [[V(d.key), -1]];
    var pb = posTerm(d.seg.axis, d.seg.b), pa = posTerm(d.seg.axis, d.seg.a);
    if (pb !== null) t.push([pb, 1]);
    if (pa !== null) t.push([pa, -1]);
    addEq(t);
  });
  equals.forEach(function (e) {
    var t = [];
    [[e[0], 1], [e[1], -1]].forEach(function (p) {
      var s = p[0], sg = p[1];
      var pb = posTerm(s.axis, s.b), pa = posTerm(s.axis, s.a);
      if (pb !== null) t.push([pb, sg]);
      if (pa !== null) t.push([pa, -sg]);
    });
    addEq(t);
  });
  // numeric values for the check: levels from the drawing, dimensions from their value
  var val = {};
  for (var k = 1; k < ayH.d.length; k++) val[V('y:' + ayH.names[k])] = ayH.d[k];
  for (var k2 = 1; k2 < axR.d.length; k2++) val[V('x:' + axR.names[k2])] = axR.d[k2];
  dims.forEach(function (d) { val[V(d.key)] = d.seg.axis === 'y' ? ayH.d[d.seg.b] - ayH.d[d.seg.a] : axR.d[d.seg.b] - axR.d[d.seg.a]; });
  // gaussian elimination over the rationals (floats), tracking expressions
  var n = vars.length;
  var M = eqs.map(function (c) { var row = new Array(n).fill(0); Object.keys(c).forEach(function (v) { row[+v] = c[v]; }); return row; });
  var piv = {}, r = 0;
  // eliminate the level variables first, so the reduced rows give each level in terms of the dimension inputs
  var colOrder = [];
  for (var c0 = 0; c0 < n; c0++) if (!/^D\d+$/.test(vars[c0])) colOrder.push(c0);
  for (var c1 = 0; c1 < n; c1++) if (/^D\d+$/.test(vars[c1])) colOrder.push(c1);
  for (var ci = 0; ci < colOrder.length && r < M.length; ci++) {
    var col = colOrder[ci];
    var pr = -1;
    for (var q = r; q < M.length; q++) if (Math.abs(M[q][col]) > 1e-9) { pr = q; break; }
    if (pr < 0) continue;
    var tmp = M[r]; M[r] = M[pr]; M[pr] = tmp;
    var pv = M[r][col];
    for (var cc = 0; cc < n; cc++) M[r][cc] /= pv;
    for (var q2 = 0; q2 < M.length; q2++) if (q2 !== r && Math.abs(M[q2][col]) > 1e-12) { var f = M[q2][col]; for (var c3 = 0; c3 < n; c3++) M[q2][c3] -= f * M[r][c3]; }
    piv[col] = r; r++;
  }
  var inputVars = {};
  dims.forEach(function (d) { inputVars[V(d.key)] = true; });
  // a level that a dimension measures from level 0 is an input too (its own box)
  var direct = {};
  dims.forEach(function (d) { if (d.seg.a === 0) { var t = posTerm(d.seg.axis, d.seg.b); if (t !== null) direct[t] = d; } });
  var res = { dims: dims, boxes: [], derived: [], ok: true };
  var exprOf = function (col, seen) {
    // express variable col through inputs
    if (inputVars[col]) return { t: [[col, 1]] };
    if (piv[col] === undefined) return null;
    var row = M[piv[col]], out = [];
    for (var c = 0; c < n; c++) {
      if (c === col || Math.abs(row[c]) < 1e-9) continue;
      if (inputVars[c]) out.push([c, -row[c]]);
      else return null; // depends on something that is not an input: not worked out
    }
    return { t: out };
  };
  var check = function (col, ex) {
    var s = 0; ex.t.forEach(function (p) { s += p[1] * val[p[0]]; });
    return Math.abs(s - val[col]) < 2e-5;
  };
  ['y', 'x'].forEach(function (axis) {
    var ax = axis === 'y' ? ayH : axR;
    for (var k = 1; k < ax.d.length; k++) {
      var nm = ax.names[k], col = V(axis + ':' + nm);
      if (nm === 'width' || nm === 'depth' || nm === 'profileWidth') { res.plan = res.plan || {}; res.plan[nm] = true; continue; }
      if (direct[col]) { res.boxes.push({ axis: axis, name: nm, dim: direct[col], level: true }); continue; }
      var ex = exprOf(col);
      if (ex && check(col, ex)) { res.derived.push({ axis: axis, name: nm, ex: ex }); continue; }
      // not worked out from the sketch: a segment dimension ending at this level becomes its box, else keep the old box
      var sd = dims.filter(function (d) { return d.seg.axis === axis && d.seg.b === k && d.seg.a !== 0; })[0];
      if (sd) { res.boxes.push({ axis: axis, name: nm, dim: sd, level: false }); res.derived.push({ axis: axis, name: nm, segBox: sd }); continue; }
      res.boxes.push({ axis: axis, name: nm, old: true });
    }
  });
  // segment dimensions that are not a level from 0 and are not used as a stand-in box get their own box
  dims.forEach(function (d) {
    if (d.seg.a === 0) return;
    if (res.boxes.some(function (b) { return b.dim === d; })) return;
    res.boxes.push({ axis: d.seg.axis, name: null, dim: d, level: false, segment: true });
  });
  res.vars = vars; res.V = V;
  return res;
}
function planSizeVars(planX, profX) {
  var res = { sketches: {}, groups: [], notes: [] };
  function axis(lv, overall, inner, mdl) {
    var names = lv.d.map(function (x, i) { return i === 0 ? null : (i === lv.d.length - 1 ? overall : inner + i); });
    // round 55vars: how each size follows the variables (worked out when the cabinet was saved), when it matches the levels read here
    var dep = null;
    if (mdl && mdl.length === lv.d.length && mdl.every(function (m, i) { return Math.abs(m.d - lv.d[i]) < 1e-6; })) {
      dep = mdl.map(function (m, i) { return i === 0 || i === lv.d.length - 1 ? [] : (m.t || []); });
      // round 55fix2: a size in between with no variable behind it is FIXED (the Part Studio's own dimension holds it), so the dep list is kept when the model is there
      // and the cabinet has a size in between (an overall-only axis, like poo's, has nothing to follow: no dep, the preset text stays as it was)
      if (lv.d.length < 3) dep = null;
    }
    return { anchor: lv.anchor, sign: lv.sign, d: lv.d, names: names, dep: dep };
  }
  function addGroup(ax) {
    if (ax.d.length < 2) return;
    var g = { names: ax.names.slice(1), base: ax.d.slice(1) };
    if (ax.dep) g.dep = ax.dep.slice(1);
    res.groups.push(g);
  }
  function prep(x) {
    var se = sizeEntities(x.f.sketch);
    if (se.ok && !se.ents.some(function (en) { return Object.keys(en.pts).length; })) se = { ok: false, why: 'it has only circles (nothing for the sizes to move)' };
    if (!se.ok) { res.notes.push(x.f.name + ': it is drawn as in the Part Studio, the size variables do not change it (' + se.why + ').'); return null; }
    var us = [], vs = [];
    se.ents.forEach(function (en) { Object.keys(en.pts).forEach(function (k) { us.push(en.pts[k][0]); vs.push(en.pts[k][1]); }); });
    return { se: se, lu: levelsOf(us), lv: levelsOf(vs) };
  }
  var pl = planX ? prep(planX) : null, planW = null, planD = null;
  if (pl) {
    var plM = planX.f.sketch.sizeModel, ax = axis(pl.lu, 'width', 'width', plM && plM.x), ay = axis(pl.lv, 'depth', 'depth', plM && plM.y);
    planW = ax.d[ax.d.length - 1]; planD = ay.d[ay.d.length - 1];
    addGroup(ax); addGroup(ay);
    res.sketches[planX.f.fid] = { x: planX, ents: pl.se.ents, ax: ax, ay: ay, role: 'plan' };
  }
  var pr = profX ? prep(profX) : null;
  if (pr) {
    var wu = pr.lu.d[pr.lu.d.length - 1], over = 'profileWidth', followPlan = null;
    // Step Wall fix (Dec 18, 2026): tied to the plan = saved-show marker, or the real Show code's own constraints to something outside the sketch
    var tiedToPlan = profileTiedToPlan(profX, planX);
    if (planW !== null && Math.abs(wu - planW) < 1e-6) over = 'width';
    else if (planD !== null && Math.abs(wu - planD) < 1e-6) over = 'depth';
    else if (tiedToPlan && (planD !== null || planW !== null)) {
      // tied, but the drawn span is not the plan size: each end keeps its place against its plan corner, so the span keeps
      // its drawn size on the saved plan and grows / shrinks by the same amount as the plan (and gets no "Side profile width" box)
    }
    var prM = profX.f.sketch.sizeModel, bx = axis(pr.lu, over, 'run', prM && prM.x), by = axis(pr.lv, 'height', 'height', prM && prM.y);
    addGroup(bx); addGroup(by);
    if (tiedToPlan && over === 'profileWidth' && (planD !== null || planW !== null)) {
      var mcT = (profX.f.subs || []).map(function (sb) { return sb.raw || ''; }).join(' ');
      if (/\.(top|bottom)\b/i.test(mcT) && planD !== null) followPlan = 'depth';
      else if (/\.(left|right)\b/i.test(mcT) && planW !== null) followPlan = 'width';
      else followPlan = (planD !== null && (planW === null || Math.abs(wu - planD) <= Math.abs(wu - planW))) ? 'depth' : 'width';
    }
    res.sketches[profX.f.fid] = { x: profX, ents: pr.se.ents, ax: bx, ay: by, role: 'profile', shares: over, tiedToPlan: tiedToPlan, followPlan: followPlan, followBase: followPlan === 'depth' ? planD : (followPlan === 'width' ? planW : null) };
  }
  return res;
}
// round 54k_j: the corners / points of a saved sketch, from its line ends in the preset's own code, with plain names
function sketchRefPoints(block, groups) {
  var S = {};
  (groups || []).forEach(function (g) { g.names.forEach(function (n, i) { S[n] = g.base[i]; }); });
  function grab(t, from) { var d = 0, i = from; for (; i < t.length; i++) { var ch = t[i]; if (ch === '(' || ch === '[') d++; else if (ch === ')' || ch === ']') { if (d === 0) break; d--; } else if ((ch === ',' || ch === '}') && d === 0) break; } return t.slice(from, i).trim(); }
  function clean(e) { var m = /^\(\w+ == undefined \? (vector\([\s\S]*\)) : \w+\[[\s\S]*\]\[\d\]\)$/.exec(e); return m ? m[1] : e; }
  function num(e) { try { var js = e.replace(/presetSizes\[("[^"]+")\]/g, 'S[$1]').replace(/\binch\b/g, '0.0254').replace(/\bmeter\b/g, '1').replace(/\bvector\(/g, 'V('); var V = function (a, b) { return [a, b]; }; var r = eval(js); return Array.isArray(r) && isFinite(r[0]) && isFinite(r[1]) ? r : null; } catch (er) { return null; } }
  var pts = [], seen = {};
  var re = /skLineSegment\(sketch, "[^"]+", \{/g, m;
  while ((m = re.exec(block))) {
    ['"start" : ', '"end" : '].forEach(function (k) {
      var at = block.indexOf(k, m.index); if (at < 0) return;
      var e = clean(grab(block, at + k.length)), v = num(e);
      if (!v) return;
      var key = v[0].toFixed(5) + ',' + v[1].toFixed(5);
      if (!seen[key]) { seen[key] = true; pts.push({ expr: e, x: v[0], y: v[1] }); }
    });
  }
  if (!pts.length) return [];
  var xs = pts.map(function (q) { return q.x; }), ys = pts.map(function (q) { return q.y; });
  var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys), eps = 1e-6;
  var inch = function (v) { return String(Math.round(v / 0.0254 * 100) / 100); };
  pts.forEach(function (q) {
    var lr = Math.abs(q.x - x0) < eps ? 'left' : Math.abs(q.x - x1) < eps ? 'right' : null;
    var fb = Math.abs(q.y - y0) < eps ? 'front' : Math.abs(q.y - y1) < eps ? 'back' : null;
    q.rank = (fb === 'front' ? 0 : fb === 'back' ? 2 : 4) + (lr === 'left' ? 0 : lr === 'right' ? 1 : 1.5);
    if (lr && fb) q.label = fb.charAt(0).toUpperCase() + fb.slice(1) + ' ' + lr + ' corner';
    else q.label = 'Point ' + inch(q.x - x0) + ' in from the left, ' + inch(q.y - y0) + ' in from the front';
  });
  pts.sort(function (a, b) { return a.rank - b.rank; });
  return pts;
}
// round 54k_l: one expression from a call's map text (up to the comma / brace at its own depth)
function grabExpr(t, from) { var d = 0, i = from; for (; i < t.length; i++) { var ch = t[i]; if (ch === '(' || ch === '[' || ch === '{') d++; else if (ch === ')' || ch === ']' || ch === '}') { if (d === 0) break; d--; } else if (ch === ',' && d === 0) break; } return t.slice(from, i).trim(); }
// round 54k_l: the lines of a redrawn sketch block, worked out at the drawn sizes: [{ id, a: [x, y], b: [x, y] }] (metres)
function sketchLinesOf(block, groups) {
  var S = {};
  (groups || []).forEach(function (g) { g.names.forEach(function (n, i) { S[n] = g.base[i]; }); });
  function clean(e) { var m = /^\(\w+ == undefined \? (vector\([\s\S]*\)) : \w+\[[\s\S]*\]\[\d\]\)$/.exec(e); return m ? m[1] : e; }
  function num(e) { try { var js = e.replace(/presetSizes\[("[^"]+")\]/g, 'S[$1]').replace(/\binch\b/g, '0.0254').replace(/\bmeter\b/g, '1').replace(/\bvector\(/g, 'V('); var V = function (a, b) { return [a, b]; }; var r = eval(js); return Array.isArray(r) && isFinite(r[0]) && isFinite(r[1]) ? r : null; } catch (er) { return null; } }
  var out = [], re = /skLineSegment\(sketch, "((?:[^"\\]|\\.)*)", \{/g, m;
  while ((m = re.exec(block))) {
    var end = block.indexOf('\n', m.index), seg = block.slice(m.index, end < 0 ? undefined : end);
    var ka = seg.indexOf('"start" : '), kb = seg.indexOf('"end" : ');
    if (ka < 0 || kb < 0 || /"isConstruction" : true/.test(seg)) continue;
    var a = num(clean(grabExpr(seg, ka + 10))), b = num(clean(grabExpr(seg, kb + 8)));
    if (a && b) out.push({ id: m[1], a: a, b: b });
  }
  return out;
}
// round 54k_l: every point of the sketch calls in a block wrapped (used for the mirror); the reference point is left as it is
function wrapSketchPoints(block, wrap) {
  return block.split('\n').map(function (l) {
    if (!/\bsk(LineSegment|Arc|Circle|Point|Rectangle|Ellipse)\(sketch, /.test(l) || l.indexOf('presetRefPoint') >= 0) return l;
    var out = '', at = 0, re = /"(start|end|mid|center|position|firstCorner|secondCorner)" : /g, m;
    while ((m = re.exec(l))) { var from = m.index + m[0].length, e = grabExpr(l, from); out += l.slice(at, from) + wrap(e); at = from + e.length; re.lastIndex = at; }
    return out + l.slice(at);
  }).join('\n');
}
function inchTxt(v) { return String(Math.round(v / 0.0254 * 100) / 100); }
// plain names for the lines of the saved plan (front = low y, as the corner names)
function planLineLabels(lines) {
  if (!lines.length) return [];
  var xs = [], ys = [], eps = 1e-6, seen = {};
  lines.forEach(function (l) { xs.push(l.a[0], l.b[0]); ys.push(l.a[1], l.b[1]); });
  var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
  return lines.map(function (l) {
    var dx = l.b[0] - l.a[0], dy = l.b[1] - l.a[1], n;
    if (Math.abs(dy) < eps) n = Math.abs(l.a[1] - y1) < eps ? 'Back' : Math.abs(l.a[1] - y0) < eps ? 'Front' : 'Inside line (across)';
    else if (Math.abs(dx) < eps) n = Math.abs(l.a[0] - x0) < eps ? 'Left end' : Math.abs(l.a[0] - x1) < eps ? 'Right end' : 'Inside line (front to back)';
    else n = 'Angled line';
    seen[n] = (seen[n] || 0) + 1; if (seen[n] > 1) n += ' ' + seen[n];
    return 'Plan line: ' + n + ' (' + inchTxt(Math.sqrt(dx * dx + dy * dy)) + ' in)';
  });
}
// plain names for the lines of the saved side profile (heights from its bottom; the front is the end its step faces are at)
function profLineLabels(lines, faceIds) {
  if (!lines.length) return [];
  var xs = [], ys = [], eps = 1e-6, fx = [];
  lines.forEach(function (l) { xs.push(l.a[0], l.b[0]); ys.push(l.a[1], l.b[1]); if (faceIds[l.id]) fx.push((l.a[0] + l.b[0]) / 2); });
  var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys);
  var frontMin = !fx.length || fx.reduce(function (a, b) { return a + b; }, 0) / fx.length <= (x0 + x1) / 2;
  var ff = function (v) { return frontMin ? v - x0 : x1 - v; };
  return lines.map(function (l) {
    var dx = l.b[0] - l.a[0], dy = l.b[1] - l.a[1];
    if (Math.abs(dx) < eps) return 'Profile line: upright, ' + inchTxt(Math.min(l.a[1], l.b[1]) - y0) + ' to ' + inchTxt(Math.max(l.a[1], l.b[1]) - y0) + ' in high, ' + inchTxt(ff(l.a[0])) + ' in from the front';
    if (Math.abs(dy) < eps) return 'Profile line: flat at ' + inchTxt(l.a[1] - y0) + ' in high, ' + inchTxt(Math.min(ff(l.a[0]), ff(l.b[0]))) + ' to ' + inchTxt(Math.max(ff(l.a[0]), ff(l.b[0]))) + ' in from the front';
    return 'Profile line: sloped, ' + inchTxt(Math.sqrt(dx * dx + dy * dy)) + ' in long';
  });
}
function lenText(m) { var i = m / 0.0254, r = Math.round(i * 1e6) / 1e6; return Math.abs(i - r) < 1e-9 ? trim6(i) + ' * inch' : String(m) + ' * meter'; } // exact: inches when clean, else metres
// round 56: an arc's middle, one direction at a time: in between its two ends in proportion (so it stays on the arc's side and in its place along it),
// or, when both ends are at the same place in that direction (an arc across a finished end: a scribe, a bump), the same distance out from them,
// so the arc keeps its bulge when the sizes change.
// round 56: the constraints of a sketch body as { ty, refs: [local names], len: Onshape expression text or null }, plus the converter's tie comment
function sketchTieList(sk, calls) {
  var out = [];
  (calls || sizeCallsOf(sk.body || '')).forEach(function (c) {
    if (c.fn !== 'skConstraint') return;
    var mp = c.args[2] || '', ty = /ConstraintType\.([A-Z_]+)/.exec(mp);
    if (!ty) return;
    var refs = ['localFirst', 'localSecond', 'localEntity1', 'localEntity2'].map(function (k) { var q = /^\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(entryOf(mp, k) || ''); return q ? q[1] : null; }).filter(Boolean);
    var ln = entryOf(mp, 'length'), len = null;
    if (ln !== null) { var dv = dimValueOf(ln), lv = numWithUnit(dv.inner); len = dv.expr !== null ? dv.expr : (lv === null ? null : lv + ' m'); }
    out.push({ ty: ty[1], refs: refs, len: len });
  });
  (sk.ties || []).forEach(function (t) { if (Array.isArray(t) && typeof t[0] === 'string' && Array.isArray(t[1])) out.push({ ty: t[0], refs: t[1].map(String), len: t[2] == null ? null : String(t[2]) }); });
  return out;
}
function sizedCountText(ents) { // "4 line(s), 1 arc(s)" (round 56)
  var n = {}; ents.forEach(function (en) { var k = { skLineSegment: 'line(s)', skRectangle: 'rectangle(s)', skPoint: 'point(s)', skArc: 'arc(s)', skCircle: 'circle(s)' }[en.fn] || 'item(s)'; n[k] = (n[k] || 0) + 1; });
  return Object.keys(n).map(function (k) { return n[k] + ' ' + k; }).join(', ');
}
// With a fixed radius R (its own dimension) and the arc's ends straight across from each other, the bulge is R - sqrt(R^2 - (chord / 2)^2) at any size,
// as Onshape's own solver would bend it.
function arcMidAxis(plan, en, i, R) { // i: 0 = across (plan.ax), 1 = up (plan.ay)
  var ax = i === 0 ? plan.ax : plan.ay, oax = i === 0 ? plan.ay : plan.ax, s = en.pts.start[i], e = en.pts.end[i], m = en.arc.mid[i], S = sizeExpr(ax, s), E = sizeExpr(ax, e), j = 1 - i;
  if (Math.abs(e - s) < 1e-9 && R && Math.abs(m - s) > 1e-12 && Math.abs(en.pts.end[j] - en.pts.start[j]) > 1e-9) {
    var half = oax ? '((' + sizeExpr(oax, en.pts.end[j]) + ' - ' + sizeExpr(oax, en.pts.start[j]) + ') / 2)' : null;
    var chord = Math.abs(en.pts.end[j] - en.pts.start[j]), sag = R - Math.sqrt(Math.max(R * R - chord * chord / 4, 0));
    var big = Math.abs(Math.abs(m - s) - sag) > 1e-7; // the long way round (more than half a circle): R + sqrt(...)
    if (half) return '(' + S + (m > s ? ' + ' : ' - ') + '(' + lenText(R) + (big ? ' + ' : ' - ') + 'sqrt(' + lenText(R) + ' * ' + lenText(R) + ' - ' + half + ' * ' + half + ')))';
  }
  if (Math.abs(e - s) < 1e-9) return Math.abs(m - s) < 1e-12 ? S : '(' + S + (m > s ? ' + ' : ' - ') + lenText(Math.abs(m - s)) + ')';
  var t = Math.round((m - s) / (e - s) * 1e12) / 1e12;
  if (S === E) return '(' + S + (m > s ? ' + ' : ' - ') + lenText(Math.abs(m - s)) + ')';
  return '(' + S + ' + ' + String(t) + ' * (' + E + ' - ' + S + '))';
}
// round 56: a circle's center, one direction at a time: the same distance from the nearest size line (a hole keeps its place next to its edge)
function nearLevelExpr(ax, v, tied) { // tied: positions of the lines / points the circle is dimensioned to (used first when they are size lines)
  var best = null, lv = ax.d.map(function (d) { return ax.anchor + ax.sign * d; });
  var pool = (tied || []).filter(function (t) { return lv.some(function (p) { return Math.abs(p - t) < 1e-6; }); });
  (pool.length ? pool : lv).forEach(function (p) { if (best === null || Math.abs(v - p) < Math.abs(v - best)) best = p; });
  var S = sizeExpr(ax, best), off = v - best;
  return Math.abs(off) < 1e-12 ? S : '(' + S + (off > 0 ? ' + ' : ' - ') + lenText(Math.abs(off)) + ')';
}
function sizeExpr(ax, v) { // a position -> FeatureScript length text
  var dd = Math.abs(v - ax.anchor), k = -1;
  ax.d.forEach(function (x, i) { if (k < 0 && Math.abs(x - dd) < 1e-6) k = i; });
  var a = lenText(ax.anchor);
  if (k <= 0) return a;
  return '(' + a + (ax.sign > 0 ? ' + ' : ' - ') + 'presetSizes[' + jsq(ax.names[k]) + '])';
}
// the sketch body with every position worked out from the sizes; dimensions / equal / parallel constraints left out
function sizedSketchBody(sk, plan, userVar, planBoxForExt) { // userVar (round 54k_b): name of the map of positions read from your own side profile
  var body = sk.body, calls = sizeCallsOf(body), byId = {}, out = '', at = 0, dropped = 0;
  plan.ents.forEach(function (en) { byId[en.id] = en; });
  function ptOf(ref) { // "abc.start" -> [u, v]
    var m = /^"((?:[^"\\]|\\.)*)\.(start|end)"$/.exec(ref || '');
    if (m && byId[m[1]] && byId[m[1]].pts[m[2]]) return byId[m[1]].pts[m[2]];
    var p = /^"((?:[^"\\]|\\.)*)"$/.exec(ref || '');
    if (p && byId[p[1]] && byId[p[1]].pts.position) return byId[p[1]].pts.position;
    return null;
  }
  function vec(p) { return 'vector(' + sizeExpr(plan.ax, p[0]) + ', ' + sizeExpr(plan.ay, p[1]) + ')'; }
  var tieList = sketchTieList(sk, calls), fixedR = {}; // round 56: arcs with a fixed radius / diameter dimension (not tied to a variable): their bulge is worked out from that radius
  tieList.forEach(function (t) {
    if ((t.ty !== 'RADIUS' && t.ty !== 'DIAMETER') || !t.refs[0] || t.len === null || /#/.test(t.len)) return;
    var v = vsEval(t.len, {});
    if (v !== null && v > 0) fixedR[t.refs[0]] = t.ty === 'DIAMETER' ? v / 2 : v;
  });
  // round 56: the lines / points a circle is dimensioned or tied to: its center keeps its distance from those (else from the nearest size line)
  var ties = {};
  tieList.forEach(function (tc) {
    var refs = tc.refs;
    refs.forEach(function (r) {
      var cid = r.replace(/\.center$/, ''), en = byId[cid];
      if (!en || en.fn !== 'skCircle') return;
      refs.forEach(function (o) {
        if (o === r) return;
        var ln = byId[o], pt = ptOf('"' + o + '"');
        var t = ties[cid] = ties[cid] || [[], []];
        if (ln && ln.pts.start && ln.pts.end) { [0, 1].forEach(function (i) { if (Math.abs(ln.pts.start[i] - ln.pts.end[i]) < 1e-9) t[i].push(ln.pts.start[i]); }); }
        else if (pt) { t[0].push(pt[0]); t[1].push(pt[1]); }
      });
    });
  });
  function tiedLevels(id, i) { return ties[id] ? ties[id][i] : []; }
  calls.forEach(function (c) {
    var rep = null;
    if (c.fn === 'skSetInitialGuess') rep = '';
    else if (c.fn === 'skArc' || c.fn === 'skCircle') { // round 56
      var idc = /^"((?:[^"\\]|\\.)*)"$/.exec(c.args[1] || ''), ec = idc && byId[idc[1]];
      if (ec) {
        var own = c.fn === 'skArc' ? ['start', 'mid', 'end'] : ['center', 'radius'];
        var keepE = parseMapEntries((c.args[2] || '{}').trim().slice(1, -1)).filter(function (e) { return e.key && own.indexOf(e.key) < 0; });
        var its = keepE.map(function (e) { return jsq(e.key) + ' : ' + e.value; });
        if (c.fn === 'skArc') its.push('"start" : ' + vec(ec.pts.start), '"mid" : vector(' + arcMidAxis(plan, ec, 0, fixedR[ec.id]) + ', ' + arcMidAxis(plan, ec, 1, fixedR[ec.id]) + ')', '"end" : ' + vec(ec.pts.end));
        else its.push('"center" : vector(' + nearLevelExpr(plan.ax, ec.circle.center[0], tiedLevels(ec.id, 0)) + ', ' + nearLevelExpr(plan.ay, ec.circle.center[1], tiedLevels(ec.id, 1)) + ')', '"radius" : ' + (ec.circle.rText !== null && ec.circle.rText !== undefined ? ec.circle.rText : lenText(ec.circle.r)));
        rep = c.fn + '(' + c.args[0] + ', ' + c.args[1] + ', { ' + its.join(', ') + ' });';
      }
    }
    else if (c.fn === 'skLineSegment' || c.fn === 'skRectangle' || c.fn === 'skPoint') {
      var idm = /^"((?:[^"\\]|\\.)*)"$/.exec(c.args[1] || ''), en = idm && byId[idm[1]];
      if (en) {
        var mapTxt = c.args[2] || '{}', ents = parseMapEntries(mapTxt.trim().slice(1, -1)).filter(function (e) { return e.key && !(e.key in en.pts); });
        var items = ents.map(function (e) { return jsq(e.key) + ' : ' + e.value; }).concat(Object.keys(en.pts).map(function (k) {
          if (userVar && c.fn === 'skLineSegment' && !en.construction) return jsq(k) + ' : (' + userVar + ' == undefined ? ' + vec(en.pts[k]) + ' : ' + userVar + '[' + jsq(en.id) + '][' + (k === 'start' ? 0 : 1) + '])';
          return jsq(k) + ' : ' + vec(en.pts[k]);
        }));
        rep = c.fn + '(' + c.args[0] + ', ' + c.args[1] + ', { ' + items.join(', ') + ' });';
      }
    } else if (c.fn === 'skConstraint') {
      var mp = c.args[2] || '', ty = /ConstraintType\.([A-Z_]+)/.exec(mp), keep = !!(ty && SIZE_KEEP_CONSTRAINTS[ty[1]]);

      var isExtC = /"external(First|Second|Entity1|Entity2)"/.test(mp);
      if (keep && /"external(First|Second)"/.test(mp)) {
        // tied to something outside the sketch: kept only when the sketch's own point is at the anchor (it never moves)
        var lp = ptOf(entryOf(mp, 'localFirst') || entryOf(mp, 'localSecond'));
        keep = !!(lp && Math.abs(lp[0] - plan.ax.anchor) < 1e-6 && Math.abs(lp[1] - plan.ay.anchor) < 1e-6);
      }
      if (!keep) { rep = ''; dropped++; }
      else if (isExtC && planBoxForExt) rep = 'if (isQueryEmpty(context, definition.' + planBoxForExt + ')) { ' + body.slice(c.s, c.e).trim() + ' }';
      else if (userVar && ty && ty[1] !== 'COINCIDENT') rep = 'if (' + userVar + ' == undefined) { ' + body.slice(c.s, c.e).trim() + ' }'; // your own lines may not be exactly level / plumb
    }
    if (rep === null) return;
    out += body.slice(at, c.s) + rep; at = c.e;
  });
  out += body.slice(at);
  out = stripUnusedQueryVars(out);
  return { body: out, dropped: dropped };
}

// round 54k_b: the preset's side profile lines in walking order (counter-clockwise in the sketch), for matching your own side profile.
// -> [{ id, a, b, flip }] (a / b = walking-order ends in metres; flip = the line runs b -> a) or null when the lines are not one plain loop
function profileLoopSpec(ents) {
  var ls = ents.filter(function (e) { return e.fn === 'skLineSegment' && !e.construction; });
  if (ls.length < 3 || ls.length !== ents.length) return null;
  var key = function (q) { return Math.round(q[0] / 1e-7) + ',' + Math.round(q[1] / 1e-7); }, cnt = {};
  ls.forEach(function (l) { [l.pts.start, l.pts.end].forEach(function (q) { cnt[key(q)] = (cnt[key(q)] || 0) + 1; }); });
  if (Object.keys(cnt).some(function (k) { return cnt[k] !== 2; })) return null;
  var walk = [{ l: ls[0], a: ls[0].pts.start, b: ls[0].pts.end, flip: false }], used = {}; used[ls[0].id] = true;
  while (walk.length < ls.length) {
    var cur = walk[walk.length - 1], nx = null;
    ls.forEach(function (l) {
      if (nx || used[l.id]) return;
      if (key(l.pts.start) === key(cur.b)) nx = { l: l, a: l.pts.start, b: l.pts.end, flip: false };
      else if (key(l.pts.end) === key(cur.b)) nx = { l: l, a: l.pts.end, b: l.pts.start, flip: true };
    });
    if (!nx) return null;
    used[nx.l.id] = true; walk.push(nx);
  }
  if (key(walk[walk.length - 1].b) !== key(walk[0].a)) return null;
  var area = 0; walk.forEach(function (w) { area += w.a[0] * w.b[1] - w.b[0] * w.a[1]; });
  if (area < 0) walk = walk.reverse().map(function (w) { return { l: w.l, a: w.b, b: w.a, flip: !w.flip }; });
  return walk.map(function (w) { return { id: w.l.id, a: w.a, b: w.b, flip: w.flip }; });
}
// round 54k_b: a sketch drawn on the plan's plane that is not a size sketch (the Steps obstacle, Sketch 1) keeps its size and moves with the
// lines around it: along each direction its middle keeps its place between the two plan / step lines it sits between (in proportion), or its
// distance from the nearest one when it sits outside them. levels: [{ v: position at drawn size, e: FeatureScript text at the new size }]
function followShift(levels, c) {
  var L = levels.slice().sort(function (a, b) { return a.v - b.v; });
  if (!L.length) return null;
  var i;
  if (c <= L[0].v) return { e: '(' + L[0].e + ' - ' + lenText(L[0].v - c) + ')', how: 'stays ' + trim6((L[0].v - c) / 0.0254) + ' in from the line at ' + trim6(L[0].v / 0.0254) };
  if (c >= L[L.length - 1].v) { var z = L[L.length - 1]; return { e: '(' + z.e + ' + ' + lenText(c - z.v) + ')', how: 'stays ' + trim6((c - z.v) / 0.0254) + ' in from the line at ' + trim6(z.v / 0.0254) }; }
  for (i = 0; i + 1 < L.length; i++) if (c >= L[i].v && c <= L[i + 1].v) break;
  var f = (c - L[i].v) / (L[i + 1].v - L[i].v);
  return { e: '(' + L[i].e + ' + ' + String(f) + ' * (' + L[i + 1].e + ' - ' + L[i].e + '))', how: 'stays ' + Math.round(f * 100) + '% of the way from the line at ' + trim6(L[i].v / 0.0254) + ' to the line at ' + trim6(L[i + 1].v / 0.0254) };
}
function followPlan(sk, plan, mc) {
  var se = sizeEntities(sk);
  if (!se.ok) return { ok: false, why: se.why };
  var xs = [], ys = [];
  se.ents.forEach(function (en) { Object.keys(en.pts).forEach(function (k) { xs.push(en.pts[k][0]); ys.push(en.pts[k][1]); }); if (en.arc) { xs.push(en.arc.mid[0]); ys.push(en.arc.mid[1]); } if (en.circle) { xs.push(en.circle.center[0] - en.circle.r, en.circle.center[0] + en.circle.r); ys.push(en.circle.center[1] - en.circle.r, en.circle.center[1] + en.circle.r); } });
  var cx = (Math.min.apply(null, xs) + Math.max.apply(null, xs)) / 2, cy = (Math.min.apply(null, ys) + Math.max.apply(null, ys)) / 2;
  var LX = axisLevels(plan.ax), LY = axisLevels(plan.ay);
  if (mc && mc.planFid === plan.x.f.fid) { // the side profile's run lines, seen from the top
    var ln = plan.ents.filter(function (e) { return e.id === mc.line; })[0];
    if (ln) {
      var O = mc.vertex && /\.start$/.test(mc.vertex) ? ln.pts.start : ln.pts.end;
      var zx = ln.pts.end[0] - ln.pts.start[0], zy = ln.pts.end[1] - ln.pts.start[1], zl = Math.sqrt(zx * zx + zy * zy) || 1, xa = [-zy / zl, zx / zl];
      var pu = axisLevels(mc.sk.ax);
      [[0, LX, plan.ax], [1, LY, plan.ay]].forEach(function (t) {
        var c = xa[t[0]];
        if (Math.abs(c) < 0.999) return;
        var oE = sizeExpr(t[2], O[t[0]]);
        pu.forEach(function (u) { addLevel(t[1], O[t[0]] + u.v * c, '(' + oE + (c > 0 ? ' + ' : ' - ') + u.e + ')'); });
      });
    }
  }
  var fx = followShift(LX, cx), fy = followShift(LY, cy);
  if (!fx || !fy) return { ok: false, why: 'no plan lines to follow' };
  return { ok: true, cx: cx, cy: cy, ex: fx.e, ey: fy.e, howX: fx.how, howY: fy.how };
}
function axisLevels(ax) { return ax.d.map(function (d) { var v = ax.anchor + ax.sign * d; return { v: v, e: sizeExpr(ax, v) }; }); }
function addLevel(list, v, e) { if (!list.some(function (x) { return Math.abs(x.v - v) < 1e-6; })) list.push({ v: v, e: e }); }

function itemDefaultText(d) {
  if (d.t === 'query') return 'qNothing()';
  if (d.t === 'bool') return d.v ? 'true' : 'false';
  if (d.t === 'str') return jsq(d.v);
  if (d.t === 'len') return d.v + ' * inch';
  if (d.t === 'ang') return d.v + ' * degree';
  if (d.t === 'enum') return d.e ? d.e + '.' + d.v : null;
  return String(d.v); // int / num
}
function completeItems(text, tool, key, tables, notes, label) {
  var spec = tables && tables.itemDefaults && tables.itemDefaults[tool] && tables.itemDefaults[tool][key];
  if (!spec || typeof text !== 'string' || !/^\s*\[\s*\{/.test(text)) return text;
  var out = '', i = 0, n = text.length, depth = 0, itemN = 0, filled = [];
  function skipStr(j) { var q = text[j]; j++; while (j < n && text[j] !== q) { if (text[j] === '\\') j++; j++; } return j; }
  // walk the text; items are the maps at depth 1 inside the first [ ]
  while (i < n) {
    var ch = text[i];
    if (ch === '"' || ch === "'") { var e = skipStr(i); out += text.slice(i, e + 1); i = e + 1; continue; }
    if (ch === '[' || ch === '(') { depth++; out += ch; i++; continue; }
    if (ch === ']' || ch === ')') { depth--; out += ch; i++; continue; }
    if (ch === '{' && depth === 1) {
      // an item: find its end, collect its top-level keys
      var j = i + 1, d2 = 1, keys = {};
      while (j < n && d2 > 0) {
        var c2 = text[j];
        if (c2 === '"' || c2 === "'") {
          var e2 = skipStr(j), strv = text.slice(j + 1, e2);
          if (d2 === 1 && /^\s*:(?!:)/.test(text.slice(e2 + 1, e2 + 4)) && c2 === '"') keys[strv] = true;
          j = e2 + 1; continue;
        }
        if (c2 === '{' || c2 === '[' || c2 === '(') d2++;
        else if (c2 === '}' || c2 === ']' || c2 === ')') d2--;
        j++;
      }
      var item = text.slice(i, j - 1), add = [], names = [];
      itemN++;
      Object.keys(spec).forEach(function (f) { if (!keys[f]) { var tx = itemDefaultText(spec[f]); if (tx !== null) { add.push(jsq(f) + ' : ' + tx); names.push(f); } } });
      if (add.length) { out += item.replace(/\s*$/, '') + ', ' + add.join(', ') + ' }'; filled.push('item ' + itemN + ': ' + names.length); }
      else out += item + '}';
      i = j; continue;
    }
    out += ch; i++;
  }
  if (filled.length) notes.push(label + ': the pasted code is from an older version of this tool, so its list items lacked ' + filled.map(function (x) { return x.replace(/^item \d+: /, ''); }).join(' / ') + ' field(s) the current tool needs. They were filled with the tool\'s own defaults (' + filled.length + ' item' + (filled.length > 1 ? 's' : '') + '). Without them the tool stops with a bare "Error regenerating".');
  return out;
}
// round 54g: FeatureScript helpers written into a preset (FN_ becomes the preset's own name prefix)
var FS_MOVE = [
 "function FN_xy(origin is Vector, ax is Vector, ay is Vector, p is Vector) returns array",
 "{",
 "    const d = p - origin;",
 "    return [dot(d, ax) / meter, dot(d, ay) / meter];",
 "}",
 "",
 "function FN_dist(a is array, b is array) returns number",
 "{",
 "    return sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]));",
 "}",
 "",
 "// the sides of a region in walking order, counter-clockwise on the plan. Each side: the edge, its two ends (numbers in meters) and its middle.",
 "function FN_loop(context is Context, region is Query, origin is Vector, ax is Vector, ay is Vector) returns array",
 "{",
 "    var raw = [];",
 "    for (var e in evaluateQuery(context, qAdjacent(region, AdjacencyType.EDGE, EntityType.EDGE)))",
 "    {",
 "        const a = FN_xy(origin, ax, ay, evEdgeTangentLine(context, { \"edge\" : e, \"parameter\" : 0 }).origin);",
 "        const b = FN_xy(origin, ax, ay, evEdgeTangentLine(context, { \"edge\" : e, \"parameter\" : 1 }).origin);",
 "        const m3 = evEdgeTangentLine(context, { \"edge\" : e, \"parameter\" : 0.5 }).origin;",
 "        raw = append(raw, { \"q\" : e, \"a\" : a, \"b\" : b, \"m3\" : m3 });",
 "    }",
 "    if (size(raw) == 0)",
 "        return [];",
 "    var done = makeArray(size(raw), false);",
 "    var walk = [raw[0]];",
 "    done[0] = true;",
 "    var cur = raw[0];",
 "    for (var step = 1; step < size(raw); step += 1)",
 "    {",
 "        var found = -1;",
 "        var flip = false;",
 "        for (var i = 0; i < size(raw); i += 1)",
 "        {",
 "            if (done[i])",
 "                continue;",
 "            if (FN_dist(raw[i].a, cur.b) < 1e-4)",
 "            {",
 "                found = i;",
 "                break;",
 "            }",
 "            if (FN_dist(raw[i].b, cur.b) < 1e-4)",
 "            {",
 "                found = i;",
 "                flip = true;",
 "                break;",
 "            }",
 "        }",
 "        if (found < 0)",
 "            break;",
 "        var nxt = raw[found];",
 "        if (flip)",
 "            nxt = { \"q\" : nxt.q, \"a\" : nxt.b, \"b\" : nxt.a, \"m3\" : nxt.m3 };",
 "        done[found] = true;",
 "        walk = append(walk, nxt);",
 "        cur = nxt;",
 "    }",
 "    for (var i = 0; i < size(raw); i += 1)",
 "    {",
 "        if (!done[i])",
 "            walk = append(walk, raw[i]);",
 "    }",
 "    var signedArea = 0;",
 "    for (var s in walk)",
 "        signedArea += s.a[0] * s.b[1] - s.b[0] * s.a[1];",
 "    if (signedArea < 0)",
 "    {",
 "        var back = [];",
 "        for (var i = size(walk) - 1; i >= 0; i -= 1)",
 "            back = append(back, { \"q\" : walk[i].q, \"a\" : walk[i].b, \"b\" : walk[i].a, \"m3\" : walk[i].m3 });",
 "        walk = back;",
 "    }",
 "    return walk;",
 "}",
 "",
 "// the side's outward direction (the right-hand side of a counter-clockwise walk), length 1",
 "function FN_normal(s is map) returns array",
 "{",
 "    const dx = s.b[0] - s.a[0];",
 "    const dy = s.b[1] - s.a[1];",
 "    const ln = max(sqrt(dx * dx + dy * dy), 1e-12);",
 "    return [dy / ln, -dx / ln];",
 "}",
 "",
 "// For each side of the preset's own outline, the side of the picked outline that takes its place (or -1).",
 "//  - the front: the side you picked as the Front line; with none picked, the side whose outward direction best matches the preset's front",
 "//    (the front faces left / -X in the preset's sketch). A front is always given when the preset has one.",
 "//  - with a Front line picked and the same number of sides: the other sides follow around the outline in the same order as in the preset.",
 "//  - otherwise: the outline is turned so the two fronts face the same way, and each remaining side takes the unused side facing nearest the same way.",
 "function FN_assign(own is array, user is array, ownFront is number, userFront is number, picked is boolean) returns array",
 "{",
 "    const nO = size(own);",
 "    const nU = size(user);",
 "    var res = makeArray(nO, -1);",
 "    if (nO == 0 || nU == 0)",
 "        return res;",
 "    var usedU = makeArray(nU, false);",
 "    var doneO = makeArray(nO, false);",
 "    var cs = 1;",
 "    var sn = 0;",
 "    if (ownFront >= 0)",
 "    {",
 "        const nf = FN_normal(own[ownFront]);",
 "        var uf = userFront;",
 "        if (uf < 0)",
 "        {",
 "            var bestD = -1e9;",
 "            for (var j = 0; j < nU; j += 1)",
 "            {",
 "                const nj = FN_normal(user[j]);",
 "                const d = nj[0] * nf[0] + nj[1] * nf[1];",
 "                if (d > bestD + 1e-9)",
 "                {",
 "                    bestD = d;",
 "                    uf = j;",
 "                }",
 "            }",
 "        }",
 "        const nu = FN_normal(user[uf]);",
 "        cs = nf[0] * nu[0] + nf[1] * nu[1];",
 "        sn = nf[0] * nu[1] - nf[1] * nu[0];",
 "        res[ownFront] = uf;",
 "        usedU[uf] = true;",
 "        doneO[ownFront] = true;",
 "        if (picked && nO == nU)",
 "        {",
 "            for (var k = 1; k < nO; k += 1)",
 "                res[(ownFront + k) % nO] = (uf + k) % nU;",
 "            return res;",
 "        }",
 "    }",
 "    for (var pass = 0; pass < nO; pass += 1)",
 "    {",
 "        var bi = -1;",
 "        var bj = -1;",
 "        var bc = 1e9;",
 "        for (var i = 0; i < nO; i += 1)",
 "        {",
 "            if (doneO[i])",
 "                continue;",
 "            const ni = FN_normal(own[i]);",
 "            const rx = cs * ni[0] - sn * ni[1];",
 "            const ry = sn * ni[0] + cs * ni[1];",
 "            for (var j = 0; j < nU; j += 1)",
 "            {",
 "                if (usedU[j])",
 "                    continue;",
 "                const nj = FN_normal(user[j]);",
 "                const cost = 1 - (rx * nj[0] + ry * nj[1]);",
 "                if (cost < bc - 1e-9)",
 "                {",
 "                    bc = cost;",
 "                    bi = i;",
 "                    bj = j;",
 "                }",
 "            }",
 "        }",
 "        if (bi < 0)",
 "            break;",
 "        res[bi] = bj;",
 "        doneO[bi] = true;",
 "        usedU[bj] = true;",
 "    }",
 "    return res;",
 "}",
 "",
 "// Match the preset's own outline (own) to the outline picked in the box (user). Throws a plain sentence when it cannot.",
 "function FN_match(context is Context, own is Query, user is Query, frontPick is Query, ownFaces is Query) returns map",
 "{",
 "    const plO = evPlane(context, { \"face\" : qNthElement(own, 0) });",
 "    const plU = evPlane(context, { \"face\" : qNthElement(user, 0) });",
 "    if (abs(dot(plO.normal, plU.normal)) < 0.999)",
 "        throw \"the outline you picked is not flat the same way as the sketch the preset draws\";",
 "    const ax = plO.x;",
 "    const ay = cross(plO.normal, plO.x);",
 "    const lo = FN_loop(context, own, plO.origin, ax, ay);",
 "    const lu = FN_loop(context, user, plO.origin, ax, ay);",
 "    if (size(lo) == 0 || size(lu) == 0)",
 "        throw \"the plan outline has no sides\";",
 "    var ownFront = -1;",
 "    if (!isQueryEmpty(context, ownFaces))",
 "    {",
 "        const firstFace = qNthElement(ownFaces, 0);",
 "        for (var i = 0; i < size(lo); i += 1)",
 "        {",
 "            if (evDistance(context, { \"side0\" : lo[i].m3, \"side1\" : firstFace }).distance < 1e-4 * meter)",
 "            {",
 "                ownFront = i;",
 "                break;",
 "            }",
 "        }",
 "        if (ownFront < 0)",
 "        {",
 "            for (var i = 0; i < size(lo); i += 1)",
 "            {",
 "                if (evDistance(context, { \"side0\" : lo[i].m3, \"side1\" : ownFaces }).distance < 1e-4 * meter)",
 "                {",
 "                    ownFront = i;",
 "                    break;",
 "                }",
 "            }",
 "        }",
 "        if (ownFront < 0)",
 "        {",
 "            var savedFront = try(getVariable(context, \"presetOwnFrontEdge\"));",
 "            if (savedFront is Query && !isQueryEmpty(context, savedFront))",
 "            {",
 "                for (var i = 0; i < size(lo); i += 1)",
 "                {",
 "                    if (evDistance(context, { \"side0\" : lo[i].m3, \"side1\" : savedFront }).distance < 1e-4 * meter)",
 "                    {",
 "                        ownFront = i;",
 "                        break;",
 "                    }",
 "                }",
 "            }",
 "        }",
 "        if (ownFront < 0)",
 "        {",
 "            var onUserLoop = false;",
 "            for (var j = 0; j < size(lu); j += 1)",
 "            {",
 "                if (evDistance(context, { \"side0\" : lu[j].m3, \"side1\" : ownFaces }).distance < 1e-4 * meter)",
 "                {",
 "                    onUserLoop = true;",
 "                    break;",
 "                }",
 "            }",
 "            if (!onUserLoop)",
 "            {",
 "                var bestD = 1e9;",
 "                var bestI = -1;",
 "                for (var i = 0; i < size(lo); i += 1)",
 "                {",
 "                    const d = evDistance(context, { \"side0\" : lo[i].q, \"side1\" : ownFaces }).distance / meter;",
 "                    if (d < bestD)",
 "                    {",
 "                        bestD = d;",
 "                        bestI = i;",
 "                    }",
 "                }",
 "                if (bestI >= 0 && bestD < 0.005)",
 "                    ownFront = bestI;",
 "            }",
 "        }",
 "    }",
 "    var userFront = -1;",
 "    var picked = false;",
 "    if (!isQueryEmpty(context, frontPick))",
 "    {",
 "        const pm = evEdgeTangentLine(context, { \"edge\" : qNthElement(frontPick, 0), \"parameter\" : 0.5 }).origin;",
 "        var bd = 1e9;",
 "        for (var j = 0; j < size(lu); j += 1)",
 "        {",
 "            const dj = evDistance(context, { \"side0\" : pm, \"side1\" : lu[j].q }).distance / meter;",
 "            if (dj < bd)",
 "            {",
 "                bd = dj;",
 "                userFront = j;",
 "            }",
 "        }",
 "        picked = userFront >= 0 && bd < 0.001;",
 "        if (!picked)",
 "            userFront = -1;",
 "    }",
 "    const res = FN_assign(lo, lu, ownFront, userFront, picked);",
 "    return { \"lo\" : lo, \"lu\" : lu, \"res\" : res, \"ownFront\" : ownFront, \"userFront\" : userFront, \"picked\" : picked, \"origin\" : plO.origin, \"ax\" : ax, \"ay\" : ay };",
 "}",
 "",
 "// A plan outline was picked in the box: the line picks (front / ends / backs ...) belong to the sketch the preset draws, not to that outline.",
 "// Each picked line moves to the side of the picked outline that takes its place (see FN_assign). One side takes one role.",
 "function FN_moveRoles(context is Context, id is Id, userPlan is boolean, own is Query, user is Query, frontPick is Query, ownFaces is Query, roles is map) returns map",
 "{",
 "    if (!userPlan)",
 "        return roles;",
 "    var out = {};",
 "    for (var k in keys(roles))",
 "        out[k] = qNothing();",
 "    try",
 "    {",
 "        const m = FN_match(context, own, user, frontPick, ownFaces);",
 "        FN_savePlanXform(context, own, m);",
 "        for (var key in keys(roles))",
 "        {",
 "            const rq = roles[key];",
 "            if (!(rq is Query) || isQueryEmpty(context, rq))",
 "                continue;",
 "            var got = [];",
 "            var usedIdx = makeArray(size(m.lu), false);",
 "            for (var pe in evaluateQuery(context, rq))",
 "            {",
 "                for (var i = 0; i < size(m.lo); i += 1)",
 "                {",
 "                    if (m.res[i] < 0 || usedIdx[m.res[i]])",
 "                        continue;",
 "                    if (evDistance(context, { \"side0\" : m.lo[i].m3, \"side1\" : pe }).distance > 1e-4 * meter)",
 "                        continue;",
 "                    got = append(got, m.lu[m.res[i]].q);",
 "                    usedIdx[m.res[i]] = true;",
 "                    break;",
 "                }",
 "            }",
 "            if (size(got) == 0)",
 "            {",
 "                // round 54k: a pick that already lies on a side of your outline (Sketch 5 worked out on your plan) takes that side",
 "                for (var j = 0; j < size(m.lu); j += 1)",
 "                {",
 "                    if (evDistance(context, { \"side0\" : m.lu[j].m3, \"side1\" : rq }).distance < 1e-4 * meter)",
 "                        got = append(got, m.lu[j].q);",
 "                }",
 "            }",
 "            if (key == \"faces\" && size(got) == 0)",
 "            {",
 "                if (m.picked && m.userFront >= 0)",
 "                    got = [m.lu[m.userFront].q];",
 "                else if (m.ownFront >= 0 && m.res[m.ownFront] >= 0)",
 "                    got = [m.lu[m.res[m.ownFront]].q];",
 "                else if (!isQueryEmpty(context, frontPick))",
 "                    got = [frontPick];",
 "                else if (size(m.lu) > 0)",
 "                    got = [m.lu[0].q];",
 "            }",
 "            out[key] = size(got) == 0 ? qNothing() : qUnion(got);",
 "        }",
 "        if (m.ownFront >= 0 && (!(out[\"faces\"] is Query) || isQueryEmpty(context, out[\"faces\"])))",
 "            throw \"no side of the plan outline could take the front line\";",
 "        if (m.picked)",
 "            FN_note(context, \"Front line picked: that side of your outline is the front; the ends and backs follow around the outline (\" ~ size(m.lo) ~ \" sides in the preset, \" ~ size(m.lu) ~ \" in your outline).\");",
 "        else if (m.ownFront >= 0)",
 "            FN_note(context, \"No Front line picked: the side of your outline that faces the same way as the preset's front (the left, as the preset's sketch sits) is the front. Pick the Front line to choose another side.\");",
 "    }",
 "    catch (err)",
 "    {",
 "        throw regenError(\"The front / end / back lines could not be moved onto the plan outline you picked: \" ~ FN_why(context, err, undefined), []);",
 "    }",
 "    return out;",
 "}",
 "",
 "// The mitered corner overrides name corner points of the sketch the preset draws. With a plan outline picked, each one moves to the corner",
 "// shared by the two sides that took the place of the corner's two sides. A corner with no such corner is dropped with a warning.",
 "function FN_moveCorners(context is Context, id is Id, userPlan is boolean, own is Query, user is Query, frontPick is Query, ownFaces is Query, items is array) returns array",
 "{",
 "    if (!userPlan || size(items) == 0)",
 "        return items;",
 "    var out = [];",
 "    try",
 "    {",
 "        const m = FN_match(context, own, user, frontPick, ownFaces);",
 "        const uv = evaluateQuery(context, qAdjacent(user, AdjacencyType.VERTEX, EntityType.VERTEX));",
 "        var upts = [];",
 "        for (var v in uv)",
 "            upts = append(upts, FN_xy(m.origin, m.ax, m.ay, evVertexPoint(context, { \"vertex\" : v })));",
 "        var dropped = 0;",
 "        for (var cj in items)",
 "        {",
 "            var moved = cj;",
 "            if (cj.cjCorner is Query && !isQueryEmpty(context, cj.cjCorner))",
 "            {",
 "                const p = FN_xy(m.origin, m.ax, m.ay, evVertexPoint(context, { \"vertex\" : qNthElement(cj.cjCorner, 0) }));",
 "                var ci = -1;",
 "                for (var i = 0; i < size(m.lo); i += 1)",
 "                {",
 "                    if (FN_dist(m.lo[i].b, p) < 1e-4)",
 "                    {",
 "                        ci = i;",
 "                        break;",
 "                    }",
 "                }",
 "                var found = -1;",
 "                if (ci >= 0)",
 "                {",
 "                    const si = m.res[ci];",
 "                    const sj = m.res[(ci + 1) % size(m.lo)];",
 "                    if (si >= 0 && sj >= 0)",
 "                    {",
 "                        const ua = m.lu[si];",
 "                        const ub = m.lu[sj];",
 "                        for (var k = 0; k < size(uv); k += 1)",
 "                        {",
 "                            const onA = FN_dist(upts[k], ua.a) < 1e-4 || FN_dist(upts[k], ua.b) < 1e-4;",
 "                            const onB = FN_dist(upts[k], ub.a) < 1e-4 || FN_dist(upts[k], ub.b) < 1e-4;",
 "                            if (onA && onB)",
 "                            {",
 "                                found = k;",
 "                                break;",
 "                            }",
 "                        }",
 "                    }",
 "                }",
 "                if (found < 0)",
 "                {",
 "                    dropped += 1;",
 "                    continue;",
 "                }",
 "                moved.cjCorner = qUnion([uv[found]]);",
 "            }",
 "            out = append(out, moved);",
 "        }",
 "        if (dropped > 0)",
 "            FN_note(context, dropped ~ \" mitered corner override(s) found no matching corner on the plan outline you picked and were left out.\");",
 "    }",
 "    catch (err)",
 "    {",
 "        throw regenError(\"The mitered corner overrides could not be moved onto the plan outline you picked: \" ~ FN_why(context, err, undefined), []);",
 "    }",
 "",
 "// v2.19: square-up unfinished end / back rows. With a plan outline picked, sqEdge (and sqRef when on the preset sketch) moves to the matching side of the picked outline.",
 "function FN_moveSquares(context is Context, id is Id, userPlan is boolean, own is Query, user is Query, frontPick is Query, ownFaces is Query, items is array) returns array",
 "{",
 "    if (!userPlan || size(items) == 0)",
 "        return items;",
 "    var out = [];",
 "    try",
 "    {",
 "        const m = FN_match(context, own, user, frontPick, ownFaces);",
 "        var dropped = 0;",
 "        for (var sq in items)",
 "        {",
 "            var moved = sq;",
 "            if (sq.sqEdge is Query && !isQueryEmpty(context, sq.sqEdge))",
 "            {",
 "                const oi = FN_ownEdgeIdx(context, m, qNthElement(sq.sqEdge, 0));",
 "                if (oi < 0 || m.res[oi] < 0)",
 "                {",
 "                    dropped += 1;",
 "                    continue;",
 "                }",
 "                moved.sqEdge = qUnion([m.lu[m.res[oi]].q]);",
 "            }",
 "            if (sq.sqRef is Query && !isQueryEmpty(context, sq.sqRef))",
 "            {",
 "                const ri = FN_ownEdgeIdx(context, m, qNthElement(sq.sqRef, 0));",
 "                if (ri >= 0 && m.res[ri] >= 0)",
 "                    moved.sqRef = qUnion([m.lu[m.res[ri]].q]);",
 "            }",
 "            out = append(out, moved);",
 "        }",
 "        if (dropped > 0)",
 "            FN_note(context, dropped ~ \" square-up row(s) found no matching side on the plan outline you picked and were left out.\");",
 "    }",
 "    catch (err)",
 "    {",
 "        throw regenError(\"The square-up edges could not be moved onto the plan outline you picked: \" ~ FN_why(context, err, undefined), []);",
 "    }",
 "    return out;",
 "}",
 "function FN_ownEdgeIdx(context is Context, m is map, edge is Query) returns number",
 "{",
 "    try silent",
 "    {",
 "        const mid = FN_xy(m.origin, m.ax, m.ay, evEdgeTangentLine(context, { \"edge\" : edge, \"parameter\" : 0.5 }).origin);",
 "        for (var i = 0; i < size(m.lo); i += 1)",
 "        {",
 "            const om = [(m.lo[i].a[0] + m.lo[i].b[0]) / 2, (m.lo[i].a[1] + m.lo[i].b[1]) / 2];",
 "            if (FN_dist(om, mid) < 1e-4)",
 "                return i;",
 "        }",
 "    }",
 "    return -1;",
 "}",
 "",
 "// v2.10: adjustable line scribes list. Saved sketch uses saved line(s) when pick is empty (and follows moved/rotated/resized saved sketch); My own sketch skips empty picks cleanly.",
 "function FN_moveScribes(context is Context, id is Id, userPlan is boolean, own is Query, user is Query, frontPick is Query, ownFaces is Query, savedItems is array, userItems is array) returns array",
 "{",
 "    var out = [];",
 "    if (!(userItems is array))",
 "        return out;",
 "    for (var k = 0; k < size(userItems); k += 1)",
 "    {",
 "        const u = userItems[k];",
 "        const amt = u.lsAmount is ValueWithUnits ? u.lsAmount : (u.amount is ValueWithUnits ? u.amount : 0 * inch);",
 "        const picked = u.lsEdges is Query ? u.lsEdges : (u.edges is Query ? u.edges : qNothing());",
 "        if (!isQueryEmpty(context, picked))",
 "        {",
 "            out = append(out, { \"edges\" : picked, \"amount\" : amt });",
 "        }",
 "        else if (!userPlan && k < size(savedItems))",
 "        {",
 "            const se = savedItems[k].edges;",
 "            if (se is Query && !isQueryEmpty(context, se))",
 "                out = append(out, { \"edges\" : se, \"amount\" : amt });",
 "        }",
 "    }",
 "    return out;",
 "}",
 "",
 "// Save the rigid 3D transform from the preset's own plan outline to the user's picked outline so secondary sketches on cabinet faces move and rotate with the cabinet.",
 "function FN_savePlanXform(context is Context, own is Query, m is map)",
 "{",
 "    try silent",
 "    {",
 "        const oi = m.ownFront >= 0 ? m.ownFront : 0;",
 "        if (oi >= size(m.lo))",
 "            return;",
 "        const ui = m.res[oi];",
 "        if (ui < 0 || ui >= size(m.lu))",
 "            return;",
 "        const sO = m.lo[oi];",
 "        const sU = m.lu[ui];",
 "        const dxO = sO.b[0] - sO.a[0];",
 "        const dyO = sO.b[1] - sO.a[1];",
 "        const lO = max(sqrt(dxO * dxO + dyO * dyO), 1e-12);",
 "        const dxU = sU.b[0] - sU.a[0];",
 "        const dyU = sU.b[1] - sU.a[1];",
 "        const lU = max(sqrt(dxU * dxU + dyU * dyU), 1e-12);",
 "        const uOx = dxO / lO;",
 "        const uOy = dyO / lO;",
 "        const uUx = dxU / lU;",
 "        const uUy = dyU / lU;",
 "        const cs = uOx * uUx + uOy * uUy;",
 "        const sn = uOx * uUy - uOy * uUx;",
 "        const ang = atan2(sn, cs);",
 "        const plO = evPlane(context, { \"face\" : qNthElement(own, 0) });",
 "        const rot = rotationAround(line(vector(0, 0, 0) * meter, plO.normal), ang);",
 "        const t = sU.m3 - rot.linear * sO.m3;",
 "        if (abs(ang) < 1e-6 * radian && norm(t) < 1e-6 * meter)",
 "            return;",
 "        const xf = transform(rot.linear, t);",
 "        setVariable(context, \"presetPlanXform\", { \"xform\" : xf, \"planN\" : plO.normal });",
 "    }",
 "}",
 "",
 "// For a secondary sketch drawn on a cabinet face with saved 2D coordinates, build a sketch Plane on that face whose origin and axes moved/rotated with the user's plan.",
 "function FN_movedSketchPlane(context is Context, faceQ is Query)",
 "{",
 "    var info;",
 "    try silent { info = getVariable(context, \"presetPlanXform\"); }",
 "    if (!(info is map) || !(info.xform is Transform))",
 "        return undefined;",
 "    try silent",
 "    {",
 "        const f0 = qNthElement(faceQ, 0);",
 "        if (isQueryEmpty(context, f0))",
 "            return undefined;",
 "        const plNow = evPlane(context, { \"face\" : f0 });",
 "        const xf = info.xform;",
 "        const invT = inverse(xf);",
 "        const origN = normalize(invT.linear * plNow.normal);",
 "        const origPt = invT * plNow.origin;",
 "        const origOrigin = dot(origPt, origN) * origN;",
 "        const newOrigin = xf * origOrigin;",
 "        const snapOrigin = newOrigin + dot(plNow.origin - newOrigin, plNow.normal) * plNow.normal;",
 "        const isHoriz = abs(dot(plNow.normal, info.planN)) > 0.999;",
 "        const newX = isHoriz ? normalize(xf.linear * plNow.x) : plNow.x;",
 "        return plane(snapOrigin, plNow.normal, newX);",
 "    }",
 "    return undefined;",
 "}"
];
var FS_OPENEDGE = [
  "function FN_openEdge(context is Context, sketchId is Id, name is string, saved is Query, who is string) returns Query",
  "{",
  "    var q = FN_skEnt(context, sketchId, EntityType.EDGE, name);",
  "    if (isQueryEmpty(context, q))",
  "        q = saved;",
  "    if (isQueryEmpty(context, q))",
  "        throw regenError(who ~ \": the opening edge \\\"\" ~ name ~ \"\\\" was not found where the Face Frame puts it (\" ~ toString(sketchId) ~ \"). That tool made \" ~ size(evaluateQuery(context, qCreatedBy(sketchId, EntityType.EDGE))) ~ \" edge(s) there. Most likely the cabinet under it was built differently from the Part Studio: check the sketch planes and the plan outline.\", []);",
  "    return q;",
  "}"
];
var FS_NEEDFACES = [
  "function FN_needFaces(context is Context, faces is Query, wanted is number, who is string) returns Query",
  "{",
  "    const found = size(evaluateQuery(context, faces));",
  "    if (found < wanted)",
  "        throw regenError(who ~ \": the Part Studio put it on \" ~ wanted ~ \" faces of the cabinet but only \" ~ found ~ \" were found in the cabinet the preset built. Those faces come from the lines of the side profile sketch and the plan sketch the preset draws (for the Steps: Sketch 5 and Sketch 4). If you picked your own side profile or plan outline, check it has the same steps as the preset's (same number of lines, steps rising toward the same end, toe kick at the same end), is drawn facing the same way (the side profile on the front, the plan on the top), and is as wide as the plan. Otherwise check the sketch plane boxes (leave them empty to use the Part Studio's planes).\", []);",
  "    return faces;",
  "}"
];
var FS_JOB = [
 "// Job Settings may already be in this Part Studio (another cabinet preset above, or your own Job Settings). A second one would stop with",
 "// \"already set up\". Returns whether one exists and the room names it holds.",
 "function FN_jobNow(context is Context) returns map",
 "{",
 "    var exists = false;",
 "    var names = \"\";",
 "    try silent",
 "    {",
 "        const jn = getVariable(context, \"jobName\");",
 "        exists = true;",
 "    }",
 "    try silent",
 "    {",
 "        const rv = getVariable(context, \"cabRooms\");",
 "        if (rv is map)",
 "        {",
 "            for (var k in keys(rv))",
 "                names = names == \"\" ? k : names ~ \", \" ~ k;",
 "            if (names != \"\")",
 "                exists = true;",
 "        }",
 "    }",
 "    return { \"exists\" : exists, \"rooms\" : names };",
 "}"
];
var FS_NOTE = [
 "// Notes for the user. Warnings turn the feature red in Onshape (even though it still builds), so nothing here is a warning: every note",
 "// from the preset and from the tools it runs is collected and shown as ONE blue info message at the end. Only a real stop is red.",
 "function FN_note(context is Context, message is string)",
 "{",
 "    var noteList = [];",
 "    try silent",
 "    {",
 "        const got = getVariable(context, \"presetNotes\");",
 "        if (got is array)",
 "            noteList = got;",
 "    }",
 "    noteList = append(noteList, message);",
 "    setVariable(context, \"presetNotes\", noteList);",
 "}",
 "",
 "function FN_noteReset(context is Context)",
 "{",
 "    setVariable(context, \"presetNotes\", []);",
 "    setVariable(context, \"presetParts\", []);",
 "}",
 "",
 "// after each tool: what the tool itself said (its own status), and how many solid parts it added (O(1) qCreatedBy, no full-studio qEverything)",
 "function FN_collect(context is Context, toolId is Id, toolName is string)",
 "{",
 "    var collectOn = false;",
 "    try silent { collectOn = getVariable(context, \"presetCollectOn\") == true; }",
 "    if (!collectOn)",
 "        return;",
 "    try silent",
 "    {",
 "        const st = getFeatureStatus(context, toolId);",
 "        // the status kind (OK / INFO / WARNING / ERROR) is an internal Onshape name, so it is compared as text",
 "        if (st != undefined && toString(st.statusType) != \"OK\")",
 "        {",
 "            var said = \"\";",
 "            if (st.statusMsg is string && st.statusMsg != \"\")",
 "                said = st.statusMsg;",
 "            else if (st.statusEnum != undefined)",
 "                said = toString(st.statusEnum);",
 "            if (said != \"\")",
 "                FN_note(context, toolName ~ \" said: \" ~ said);",
 "        }",
 "    }",
 "    try silent",
 "    {",
 "        const addedCount = size(evaluateQuery(context, qBodyType(qCreatedBy(toolId, EntityType.BODY), BodyType.SOLID)));",
 "        var partsList = [];",
 "        try silent",
 "        {",
 "            partsList = getVariable(context, \"presetParts\");",
 "        }",
 "        partsList = append(partsList, toolName ~ \" +\" ~ addedCount);",
 "        setVariable(context, \"presetParts\", partsList);",
 "    }",
 "}",
 "",
 "// one blue info message with everything; nothing is shown when there is nothing to say",
 "function FN_noteFlush(context is Context, id is Id)",
 "{",
 "    var noteList = [];",
 "    var partsList = [];",
 "    try silent",
 "    {",
 "        noteList = getVariable(context, \"presetNotes\");",
 "        partsList = getVariable(context, \"presetParts\");",
 "    }",
 "    if (size(noteList) == 0)",
 "        return;",
 "    var joined = \"\";",
 "    for (var i = 0; i < size(noteList); i += 1)",
 "        joined = i == 0 ? noteList[i] : joined ~ \"  |  \" ~ noteList[i];",
 "    var made = \"\";",
 "    for (var i = 0; i < size(partsList); i += 1)",
 "        made = i == 0 ? partsList[i] : made ~ \", \" ~ partsList[i];",
 "    reportFeatureInfo(context, id, joined ~ (made == \"\" ? \"\" : \"  |  Parts added by step: \" ~ made));",
 "}"
];
var FS_WHY = [
 "// the reason text of whatever a tool threw. Onshape's own errors keep their text in \"customMessage\" (the \"message\" is only the word",
 "// CUSTOM_ERROR). A tool called from inside the preset that fails only throws the bare word \"Execution error\"; its real reason is on that tool's",
 "// own status line, so the failing tool's id (stageId: one id, or a list of ids) is asked for it. Whatever text the error itself carried is",
 "// always added at the end, so nothing is hidden.",
 "function FN_why(context is Context, e, stageId) returns string",
 "{",
 "    return FN_whyStep(context, e, stageId, \"\", undefined);",
 "}",
 "",
 "function FN_whyStep(context is Context, e, stageId, toolFn is string, callDef) returns string",
 "{",
 "    if (e is map && e.customMessage is string && e.customMessage != \"\")",
 "        return e.customMessage;",
 "    var raw = \"\";",
 "    if (e is string)",
 "        raw = e;",
 "    else if (e is map)",
 "    {",
 "        if (e.message is string && e.message != \"CUSTOM_ERROR\")",
 "            raw = e.message;",
 "        else if (e.message != undefined && toString(e.message) != \"CUSTOM_ERROR\")",
 "            raw = toString(e.message);",
 "    }",
 "    else if (e != undefined)",
 "    {",
 "        try silent",
 "        {",
 "            raw = toString(e);",
 "        }",
 "    }",
 "    var ids = [];",
 "    if (stageId is Id)",
 "        ids = [stageId];",
 "    else if (stageId is array)",
 "        ids = stageId;",
 "    var got = \"\";",
 "    for (var sid in ids)",
 "    {",
 "        if (!(sid is Id))",
 "            continue;",
 "        try silent",
 "        {",
 "            const g = getFeatureError(context, sid);",
 "            if (g is string && g != \"\" && g != \"CUSTOM_ERROR\")",
 "                got = g;",
 "            else if (g != undefined && !(g is string) && toString(g) != \"CUSTOM_ERROR\")",
 "                got = toString(g);",
 "        }",
 "        if (got == \"\")",
 "        {",
 "            try silent",
 "            {",
 "                const st = getFeatureStatus(context, sid);",
 "                if (st != undefined && st.statusMsg is string && st.statusMsg != \"\")",
 "                    got = st.statusMsg;",
 "            }",
 "        }",
 "        if (got != \"\")",
 "            break;",
 "    }",
 "    // the whole caught error, printed as text (some internal operations give no status at all, only \"Execution error\")",
 "    var detail = \"\";",
 "    try silent",
 "    {",
 "        detail = toString(e);",
 "        if (size(detail) > 500)",
 "            detail = substring(detail, 0, 500) ~ \"...\";",
 "    }",
 "    var outOfDateHint = \"\";",
 "    const allErr = got ~ \" \" ~ raw ~ \" \" ~ detail;",
 "    const defMatch = match(allErr, \".*definition\\\\.([A-Za-z0-9_]+).*\");",
 "    const gotStr = toString(got);",
 "    const looksOutOfDate = (stageId != undefined) && ((gotStr == \"\" || gotStr == \"REGEN_ERROR\") || defMatch.hasMatch || match(allErr, \".*[Pp]recondition.*\").hasMatch);",
 "    if (looksOutOfDate)",
 "    {",
 "        const missingText = FN_missingSettings(toolFn, callDef);",
 "        if (missingText != \"\")",
 "            outOfDateHint = \" — Out of date with the cabinet tools: missing setting(s): \" ~ missingText ~ \". Paste this preset's code into Outback Preset Maker (Update an existing preset) to update it.\";",
 "        else if (defMatch.hasMatch)",
 "            outOfDateHint = \" — Out of date with the cabinet tools (setting: \" ~ defMatch.captures[1] ~ \"): this step's call was rejected before the tool could run. Paste this preset's code into Outback Preset Maker (Update an existing preset) to update it.\";",
 "        else",
 "            outOfDateHint = \" — Out of date with the cabinet tools: this step's call was rejected before the tool could run (a tool update added a new setting or changed one that this preset is missing). Paste this preset's code into Outback Preset Maker (Update an existing preset) to see the exact missing settings and update it.\";",
 "    }",
 "    if (got != \"\")",
 "        return got ~ ((raw != \"\" && raw != got) ? \" (Onshape also said: \" ~ raw ~ \")\" : \"\") ~ ((detail != \"\" && detail != raw && detail != got) ? \" [caught error: \" ~ detail ~ \"]\" : \"\") ~ outOfDateHint;",
 "    if (raw != \"\")",
 "        return raw ~ \" (that is all Onshape reported for this step)\" ~ ((detail != \"\" && detail != raw) ? \" [caught error: \" ~ detail ~ \"]\" : \"\") ~ outOfDateHint;",
 "    if (detail != \"\")",
 "        return \"the tool stopped with an error that has no text [caught error: \" ~ detail ~ \"]\" ~ outOfDateHint;",
 "    return \"Onshape gave no reason (a value a tool needs is missing or of the wrong kind)\" ~ outOfDateHint;",
 "}"
];
function buildExpectedSettingsFs(fnName, toolFns, tables) {
  var defAll = (tables && tables.defaults) || {};
  var dlgAll = (tables && tables.dialog) || {};
  var seen = {}, list = [];
  (toolFns || []).forEach(function (fn) {
    if (!fn || seen[fn] || !/^cabinet[A-Za-z0-9_]*$/.test(fn) || !defAll[fn]) return;
    seen[fn] = true;
    list.push(fn);
  });
  var lines = [
    'function ' + fnName + '_expectedSettings(toolFn is string) returns array',
    '{'
  ];
  list.forEach(function (fn) {
    var defs = defAll[fn] || {};
    var dlgs = dlgAll[fn] || {};
    var keys = Object.keys(defs);
    if (!keys.length) return;
    lines.push('    if (toolFn == ' + jsq(fn) + ')');
    lines.push('        return [');
    keys.forEach(function (k, ki) {
      var lab = (dlgs[k] && dlgs[k].n) ? dlgs[k].n : k;
      lines.push('            { "k" : ' + jsq(k) + ', "n" : ' + jsq(lab) + ' }' + (ki < keys.length - 1 ? ',' : ''));
    });
    lines.push('        ];');
  });
  lines.push('    return [];');
  lines.push('}');
  lines.push('');
  lines.push('function ' + fnName + '_missingSettings(toolFn is string, callDef) returns string');
  lines.push('{');
  lines.push('    if (toolFn == "" || !(callDef is map))');
  lines.push('        return "";');
  lines.push('    const expected = ' + fnName + '_expectedSettings(toolFn);');
  lines.push('    var missing = [];');
  lines.push('    for (var item in expected)');
  lines.push('    {');
  lines.push('        if (callDef[item.k] == undefined)');
  lines.push('            missing = append(missing, item.n != item.k ? (item.n ~ " (" ~ item.k ~ ")") : item.k);');
  lines.push('    }');
  lines.push('    if (size(missing) == 0)');
  lines.push('        return "";');
  lines.push('    var out = "";');
  lines.push('    for (var i = 0; i < size(missing); i += 1)');
  lines.push('        out = i == 0 ? missing[i] : out ~ ", " ~ missing[i];');
  lines.push('    return out;');
  lines.push('}');
  return lines.join('\n');
}
// round 54j_d: a named line / point of a sketch. Onshape keeps a sketch's lines and points on the sketch's "wireOp" step (that is how every saved pick
// spells them, and how the standard library asks for them); the plain sketch id is the second try. Empty answer = nothing found (the caller decides).
var FS_MCPLANE = [
 "// round 54j_e: the plane the Part Studio's mate connector stood on, worked out directly (no mate connector tool is run; it stopped with a bare",
 "// \"Execution error\"). The mate connector sat ON a line of a sketch, at one end point of it. Its axes (checked against Onshape's own answer for the",
 "// Steps: origin (-30, 0, 0) in, X = +X, Z = -Y, on a line running along -Y in a sketch on the Top plane):",
 "//   origin = the end point;  Z = the line's own direction;  Y = the normal of the plane the line's sketch is drawn on;  X = Y x Z.",
 "// A move (X / Y / Z) is applied along those axes. The plane has origin, normal = Z and x = X, which is how the sketch is drawn on it.",
 "function FN_mcPlane(context is Context, edge is Query, vertex is Query, moveX is ValueWithUnits, moveY is ValueWithUnits, moveZ is ValueWithUnits, who is string, faulty is array) returns Plane",
 "{",
 "    var owner;",
 "    var point;",
 "    var lineStart;",
 "    var lineEnd;",
 "    var readError = \"\";",
 "    try",
 "    {",
 "        owner = evOwnerSketchPlane(context, { \"entity\" : edge });",
 "        point = evVertexPoint(context, { \"vertex\" : vertex });",
 "        lineStart = evEdgeTangentLine(context, { \"edge\" : edge, \"parameter\" : 0 });",
 "        lineEnd = evEdgeTangentLine(context, { \"edge\" : edge, \"parameter\" : 1 });",
 "    }",
 "    catch (readErr)",
 "    {",
 "        readError = \" [\" ~ toString(readErr) ~ \"]\";",
 "    }",
 "    if (owner == undefined || point == undefined || lineStart == undefined || lineEnd == undefined)",
 "        throw regenError(who ~ \": the plane it is drawn on could not be worked out - the sketch plane, the end point or the direction of its line could not be read\" ~ readError ~ \". Pick a plane or mate connector for it.\", faulty);",
 "    const dStart = norm(point - lineStart.origin);",
 "    const dEnd = norm(point - lineEnd.origin);",
 "    if ((dStart < dEnd ? dStart : dEnd) > 0.001 * inch)",
 "        throw regenError(who ~ \": the plane it is drawn on could not be worked out - the picked point is not at an end of the picked line. Pick a plane or mate connector for it.\", faulty);",
 "    const z = normalize(lineStart.direction);",
 "    var refX = abs(dot(z, vector(1, 0, 0))) > 0.999 ? vector(0, 1, 0) : vector(1, 0, 0);",
 "    var xRaw = refX - dot(refX, z) * z;",
 "    if (norm(xRaw) < 1e-6)",
 "        xRaw = cross(owner.normal, z);",
 "    if (norm(xRaw) < 1e-6)",
 "        throw regenError(who ~ \": the plane it is drawn on could not be worked out - the picked line runs along the normal of its sketch plane. Pick a plane or mate connector for it.\", faulty);",
 "    const x = normalize(xRaw);",
 "    const y = cross(z, x);",
 "    return plane(point + moveX * x + moveY * y + moveZ * z, z, x);",
 "}",
 "",
 "// round 54k_g: a plane picked for a sketch that was drawn on a mate connector. The sketch lands ON the picked plane (its location), not on the",
 "// worked-out plane at the saved end of the cabinet. When the pick is parallel (e.g. the Right plane for the side profile), the saved axes are",
 "// kept (so it is not mirrored). A plane that is not parallel is used exactly as picked. An empty plane box still uses the worked-out plane.",
 "function FN_mcPlaneLike(context is Context, q is Query, ref)",
 "{",
 "    if (!(ref is Plane))",
 "        return undefined;",
 "    var pl = undefined;",
 "    try silent",
 "    {",
 "        pl = evPlane(context, { \"face\" : q });",
 "    }",
 "    if (!(pl is Plane))",
 "    {",
 "        try silent",
 "        {",
 "            pl = plane(evMateConnector(context, { \"mateConnector\" : q }));",
 "        }",
 "    }",
 "    if (!(pl is Plane))",
 "        return undefined;",
 "    return abs(dot(pl.normal, ref.normal)) > 0.999 ? plane(pl.origin, ref.normal, ref.x) : undefined;",
 "}"
];
// ---- round 54k helpers (sources: app/r54k_work/fs_*.fs) ----
var FS_SIZES = [
 "// round 54k: size variables. Each size is read from a variable named <prefix><name> (a Variable feature above this preset, or a Variable",
 "// Studio); one that is not there keeps the size drawn in the Part Studio, and a size in between that is not there moves in proportion with its",
 "// overall size. Every size used is set again as a variable with the same name, so features after the preset can use #<prefix><name> too.",
 "function FN_sizeVar(context is Context, name is string)",
 "{",
 "    var v = undefined;",
 "    try silent",
 "    {",
 "        v = getVariable(context, name);",
 "    }",
 "    return v;",
 "}",
 "",
 "function FN_inch(v is ValueWithUnits) returns string",
 "{",
 "    return roundToPrecision(v / inch, 4) ~ \" in\";",
 "}",
 "",
 "function FN_sizeRead(context is Context, name is string)",
 "{",
 "    const v = FN_sizeVar(context, name);",
 "    if (v == undefined)",
 "        return undefined;",
 "    if (!isLength(v))",
 "        throw regenError(\"Size variable \" ~ name ~ \" has to be a length (for example 36 in); it is \" ~ toString(v) ~ \".\", [\"sizePrefix\"]);",
 "    if (v <= 0 * meter)",
 "        throw regenError(\"Size variable \" ~ name ~ \" has to be more than 0 (it is \" ~ FN_inch(v) ~ \").\", [\"sizePrefix\"]);",
 "    return v;",
 "}",
 "",
 "function FN_sizes(context is Context, prefix is string, groups is array, over is map) returns map",
 "{",
 "    if (prefix != \"\" && !match(prefix, \"^[A-Za-z][A-Za-z0-9_]*$\").hasMatch)",
 "        throw regenError(\"Size variables: the start of the names (\\\"\" ~ prefix ~ \"\\\") may only use letters, numbers and _, and must start with a letter.\", [\"sizePrefix\"]);",
 "    var out = {};",
 "    var said = [];",
 "    // overall sizes first (the plan's width can be shared by the side profile)",
 "    for (var g in groups)",
 "    {",
 "        const last = size(g.names) - 1;",
 "        const n = g.names[last];",
 "        if (out[n] != undefined)",
 "            continue;",
 "        const v = over[n] != undefined ? over[n] : FN_sizeRead(context, prefix ~ n);",
 "        out[n] = v == undefined ? g.base[last] : v;",
 "        said = append(said, prefix ~ n ~ \" = \" ~ FN_inch(out[n]) ~ (v == undefined ? \" (drawn size)\" : \" (variable)\"));",
 "    }",
 "    for (var g in groups)",
 "    {",
 "        const last = size(g.names) - 1;",
 "        const whole = g.names[last];",
 "        const ratio = out[whole] / g.base[last];",
 "        var prev = 0 * meter;",
 "        var prevName = \"0\";",
 "        for (var i = 0; i < last; i += 1)",
 "        {",
 "            const n = g.names[i];",
 "            const v = over[n] != undefined ? over[n] : FN_sizeRead(context, prefix ~ n);",
 "            const val = v == undefined ? g.base[i] * ratio : v;",
 "            if (val <= prev + 1e-5 * meter || val >= out[whole] - 1e-5 * meter)",
 "                throw regenError(\"Size variables: \" ~ prefix ~ n ~ \" (\" ~ FN_inch(val) ~ \") has to be more than \" ~ prevName ~ \" and less than \" ~ prefix ~ whole ~ \" (\" ~ FN_inch(out[whole]) ~ \"). Change it, or the overall size.\", [\"sizePrefix\"]);",
 "            out[n] = val;",
 "            prev = val;",
 "            prevName = prefix ~ n ~ \" (\" ~ FN_inch(val) ~ \")\";",
 "            said = append(said, prefix ~ n ~ \" = \" ~ FN_inch(val) ~ (v == undefined ? (abs(ratio - 1) < 1e-9 ? \" (drawn size)\" : \" (in proportion)\") : \" (variable)\"));",
 "        }",
 "    }",
 "    for (var n in keys(out))",
 "        setVariable(context, prefix ~ n, out[n]);",
 "    var joined = \"\";",
 "    for (var i = 0; i < size(said); i += 1)",
 "        joined = i == 0 ? said[i] : joined ~ \", \" ~ said[i];",
 "    FN_note(context, \"Sizes: \" ~ joined);",
 "    return out;",
 "}"
];
// round 55vars: the same helpers, with sizes in between that follow variables (used only when the saved sketch's dimensions tie them to one)
var FS_SIZES_DEP = (function () {
  var out = [];
  FS_SIZES.forEach(function (l) {
    if (l.indexOf('function FN_sizes(') === 0) {
      out.push('// round 55vars: a size in between that follows variables: its drawn size plus how far each variable has moved from its saved value',
        '// (g.dep[i] = [[name, lower-case name, factor, saved value]]). A variable that is also a size (Height) is read from the sizes (out); any other',
        '// formula variable is worked out by FN_varValue from the boxes it reads (round 55fix: plain if / else, no lambdas, no map-element calls).',
        'function FN_sizeDep(g is map, i is number, out is map, definition is map) returns ValueWithUnits',
        '{',
        '    var val = g.base[i];',
        '    for (var t in g.dep[i])',
        '    {',
        '        var cur = out[t[1]];',
        '        if (cur == undefined)',
        '            cur = FN_varValue(t[0], out, definition);',
        '        if (cur == undefined)',
        '            throw regenError("Size variables: there is no value for " ~ t[0] ~ ".", ["sizePrefix"]);',
        '        val += t[2] * (cur - t[3]);',
        '    }',
        '    return val;',
        '}',
        '');
      out.push(l.replace('over is map)', 'over is map, definition is map)'));
    } else if (l.indexOf('const val = v == undefined ? g.base[i] * ratio : v;') >= 0) {
      out.push('            const follows = v == undefined && g.dep != undefined && size(g.dep[i]) > 0;',
        '            const val = v != undefined ? v : (follows ? FN_sizeDep(g, i, out, definition) : (g.dep != undefined ? g.base[i] : g.base[i] * ratio));');
    } else if (l.indexOf('(v == undefined ? (abs(ratio - 1) < 1e-9 ? " (drawn size)" : " (in proportion)") : " (variable)")') >= 0) {
      out.push(l.replace('(v == undefined ? (abs(ratio - 1) < 1e-9 ? " (drawn size)" : " (in proportion)") : " (variable)")', '(v == undefined ? (follows ? " (follows the variables)" : ((g.dep != undefined || abs(ratio - 1) < 1e-9) ? " (drawn size)" : " (in proportion)")) : " (variable)")'));
    } else out.push(l);
  });
  return out;
})();

var FS_PROFILE = [
 "// round 54k: your own side profile picked in the box. Its sides are walked in order (counter-clockwise, as the preset's profile sits); the",
 "// preset's profile and yours must have the same number of sides, each facing the same way; when more than one start fits, the one where the",
 "// sides sit nearest the same spots (each profile scaled to its own size) is used. Then the profile region and its line picks move onto yours.",
 "function FN_box(lp is array) returns array",
 "{",
 "    var b = [1e9, 1e9, -1e9, -1e9];",
 "    for (var s in lp)",
 "    {",
 "        for (var p in [s.a, s.b])",
 "        {",
 "            b[0] = min(b[0], p[0]);",
 "            b[1] = min(b[1], p[1]);",
 "            b[2] = max(b[2], p[0]);",
 "            b[3] = max(b[3], p[1]);",
 "        }",
 "    }",
 "    return b;",
 "}",
 "",
 "function FN_rel(b is array, s is map) returns array",
 "{",
 "    const w = max(b[2] - b[0], 1e-9);",
 "    const h = max(b[3] - b[1], 1e-9);",
 "    return [((s.a[0] + s.b[0]) / 2 - b[0]) / w, ((s.a[1] + s.b[1]) / 2 - b[1]) / h];",
 "}",
 "",
 "// the start on your profile where every line faces the same way as its match; when more than one fits, the one where the lines sit nearest",
 "// the same spots (each profile scaled to its own size). -1 = none fits.",
 "function FN_bestShift(lo is array, lu is array) returns number",
 "{",
 "    const nO = size(lo);",
 "    const nU = size(lu);",
 "    const bo = FN_box(lo);",
 "    const bu = FN_box(lu);",
 "    var best = -1;",
 "    var bestCost = 1e9;",
 "    for (var k = 0; k < nU; k += 1)",
 "    {",
 "        var fits = true;",
 "        var cost = 0;",
 "        for (var i = 0; i < nO; i += 1)",
 "        {",
 "            const a = FN_normal(lo[i]);",
 "            const b = FN_normal(lu[(i + k) % nU]);",
 "            if (a[0] * b[0] + a[1] * b[1] < 0.9)",
 "            {",
 "                fits = false;",
 "                break;",
 "            }",
 "            cost += FN_dist(FN_rel(bo, lo[i]), FN_rel(bu, lu[(i + k) % nU]));",
 "        }",
 "        if (fits && cost < bestCost - 1e-9)",
 "        {",
 "            bestCost = cost;",
 "            best = k;",
 "        }",
 "    }",
 "    return best;",
 "}",
 "",
 "function FN_matchProfile(context is Context, own is Query, user is Query) returns map",
 "{",
 "    const plO = evPlane(context, { \"face\" : qNthElement(own, 0) });",
 "    const plU = evPlane(context, { \"face\" : qNthElement(user, 0) });",
 "    if (abs(dot(plO.normal, plU.normal)) < 0.999)",
 "        throw \"the side profile you picked is not drawn on a plane facing the same way as the one the preset draws\";",
 "    const ax = plO.x;",
 "    const ay = cross(plO.normal, plO.x);",
 "    const lo = FN_loop(context, own, plO.origin, ax, ay);",
 "    const lu = FN_loop(context, user, plO.origin, ax, ay);",
 "    const nO = size(lo);",
 "    const nU = size(lu);",
 "    if (nO == 0 || nU == 0)",
 "        throw \"the side profile has no sides\";",
 "    if (nO != nU)",
 "        throw \"the side profile you picked has \" ~ nU ~ \" lines around it and the preset's has \" ~ nO ~ \"; draw it with the same steps (same number of lines, turning the same way)\";",
 "    const best = FN_bestShift(lo, lu);",
 "    if (best < 0)",
 "        throw \"the lines of the side profile you picked do not turn the same way as the preset's (going around, each line has to face the same way as its match)\";",
 "    var res = [];",
 "    for (var i = 0; i < nO; i += 1)",
 "        res = append(res, (i + best) % nU);",
 "    return { \"lo\" : lo, \"lu\" : lu, \"res\" : res };",
 "}",
 "",
 "function FN_moveProfiles(context is Context, userPicked is boolean, user is Query, items is array, faulty is array) returns array",
 "{",
 "    if (!userPicked || size(items) == 0)",
 "        return items;",
 "    var out = [];",
 "    try",
 "    {",
 "        for (var it in items)",
 "        {",
 "            var moved = it;",
 "            const own = it[\"pRegion\"];",
 "            if (own is Query && !isQueryEmpty(context, own))",
 "            {",
 "                const m = FN_matchProfile(context, own, user);",
 "                for (var key in keys(it))",
 "                {",
 "                    const q = it[key];",
 "                    if (!(q is Query) || isQueryEmpty(context, q))",
 "                        continue;",
 "                    var got = [];",
 "                    if (!isQueryEmpty(context, qEntityFilter(q, EntityType.FACE)))",
 "                        got = append(got, user);",
 "                    const edges = qEntityFilter(q, EntityType.EDGE);",
 "                    if (!isQueryEmpty(context, edges))",
 "                    {",
 "                        for (var i = 0; i < size(m.lo); i += 1)",
 "                        {",
 "                            if (evDistance(context, { \"side0\" : m.lo[i].m3, \"side1\" : edges }).distance < 1e-4 * meter)",
 "                                got = append(got, m.lu[m.res[i]].q);",
 "                        }",
 "                    }",
 "                    moved[key] = size(got) == 0 ? qNothing() : qUnion(got);",
 "                }",
 "                FN_note(context, \"Your side profile is used (\" ~ size(m.lo) ~ \" lines, matched to the preset's in the same order).\");",
 "            }",
 "            out = append(out, moved);",
 "        }",
 "    }",
 "    catch (err)",
 "    {",
 "        throw regenError(\"Your side profile could not be used: \" ~ FN_why(context, err, undefined) ~ \". Leave its box empty to use the one the preset draws.\", faulty);",
 "    }",
 "    return out;",
 "}",
 "",
 "// round 54k_b: your own side profile picked in the box. The preset's own side profile sketch is drawn again ON YOUR LINES (same line names,",
 "// your positions, on your sketch's plane), so every pick that names a line of it (Cabinet Shape's profile, the Face Frame faces, the",
 "// Pocket Hole face, Remove / Split, Obstacle) still finds its line. spec = the preset's lines in walking order (counter-clockwise in its sketch),",
 "// each { id, a, b, flip }. ownPlane = the plane the preset would draw it on (for the directions), or undefined.",
 "function FN_userProfile(context is Context, user is Query, ownPlane, spec is array, who is string, faulty is array) returns map",
 "{",
 "    var plU;",
 "    try silent",
 "    {",
 "        plU = evPlane(context, { \"face\" : qNthElement(user, 0) });",
 "    }",
 "    if (!(plU is Plane))",
 "        throw regenError(who ~ \": pick the closed region (the flat face) of your side profile sketch in the \\\"your own side profile\\\" box.\", faulty);",
 "    var P = plU;",
 "    if (ownPlane is Plane)",
 "    {",
 "        if (abs(dot(ownPlane.normal, plU.normal)) < 0.999)",
 "            throw regenError(who ~ \": your side profile is not drawn on a plane facing the same way as the preset's (it has to be parallel to the cabinet side the profile is on - for the Steps that is the front, the Front plane). Draw it there, or leave the box empty.\", faulty);",
 "        P = plane(ownPlane.origin - dot(ownPlane.origin - plU.origin, plU.normal) * plU.normal, ownPlane.normal, ownPlane.x);",
 "    }",
 "    const ay = cross(P.normal, P.x);",
 "    const lu = FN_loop(context, user, P.origin, P.x, ay);",
 "    const nO = size(spec);",
 "    const nU = size(lu);",
 "    if (nU != nO)",
 "        throw regenError(who ~ \": your side profile has \" ~ nU ~ \" lines around it and the preset's has \" ~ nO ~ \". Draw it with the same steps (same number of lines, turning the same way, any size), or leave the box empty.\", faulty);",
 "    const best = FN_bestShift(spec, lu);",
 "    if (best < 0)",
 "        throw regenError(who ~ \": the lines of your side profile do not turn the same way as the preset's (going around, each line has to face the same way as its match: steps rising toward the same end, toe kick at the same end). Redraw it, or leave the box empty.\", faulty);",
 "    var pos = {};",
 "    for (var i = 0; i < nO; i += 1)",
 "    {",
 "        const u = lu[(i + best) % nU];",
 "        const pa = vector(u.a[0], u.a[1]) * meter;",
 "        const pb = vector(u.b[0], u.b[1]) * meter;",
 "        pos[spec[i].id] = spec[i].flip ? [pb, pa] : [pa, pb];",
 "    }",
 "    FN_note(context, who ~ \" is drawn on your side profile (\" ~ nO ~ \" lines, matched in order around it).\");",
 "    return { \"pos\" : pos, \"plane\" : P };",
 "}",
 "// round 54k_i: does your side profile have the preset's steps (same number of lines, turning the same way)? If not, Cabinet Shape uses it as you drew it",
 "function FN_profileFits(context is Context, user is Query, ownPlane, spec is array) returns boolean",
 "{",
 "    var plU;",
 "    try silent",
 "    {",
 "        plU = evPlane(context, { \"face\" : qNthElement(user, 0) });",
 "    }",
 "    if (!(plU is Plane))",
 "        return true;",
 "    var P = plU;",
 "    if (ownPlane is Plane)",
 "    {",
 "        if (abs(dot(ownPlane.normal, plU.normal)) < 0.999)",
 "            return false;",
 "        P = plane(ownPlane.origin - dot(ownPlane.origin - plU.origin, plU.normal) * plU.normal, ownPlane.normal, ownPlane.x);",
 "    }",
 "    const ay = cross(P.normal, P.x);",
 "    const lu = FN_loop(context, user, P.origin, P.x, ay);",
 "    if (size(lu) != size(spec))",
 "        return false;",
 "    return FN_bestShift(spec, lu) >= 0;",
 "}",
 "",
 "// round 54k_i: your side profile used as you drew it (any number of steps): its region, and its step lines that face the front (front-most first)",
 "// as the Face Frame faces. The front is the way from the middle of your plan out through the front line you picked; with no front line, the end",
 "// of the profile that is lower. The front direction is kept for the Face Frames (presetFrontDir).",
 "function FN_freeProfiles(context is Context, user is Query, front is Query, plan is Query, rows is array, who is string, faulty is array) returns array",
 "{",
 "    const face = qNthElement(user, 0);",
 "    var pl;",
 "    try silent",
 "    {",
 "        pl = evPlane(context, { \"face\" : face });",
 "    }",
 "    if (!(pl is Plane))",
 "        throw regenError(who ~ \": pick the closed region (the flat face) of your side profile sketch.\", faulty);",
 "    var lines = [];",
 "    var skId;",
 "    try silent",
 "    {",
 "        skId = lastModifyingOperationId(context, face);",
 "    }",
 "    var cand = skId is Id ? qSubtraction(qCreatedBy(skId, EntityType.EDGE), qOwnedByBody(qOwnerBody(face), EntityType.EDGE)) : qNothing();",
 "    // round 54k_k: always add the region's own edges; with more than one region in the sketch the other regions' edges are also in cand (dropped below as not on this face)",
 "    cand = qUnion([cand, qAdjacent(face, AdjacencyType.EDGE, EntityType.EDGE)]);",
 "    const tol = 1e-5 * meter;",
 "    for (var e in evaluateQuery(context, qGeometry(cand, GeometryType.LINE)))",
 "    {",
 "        const ln = evLine(context, { \"edge\" : e });",
 "        const m = evEdgeTangentLine(context, { \"edge\" : e, \"parameter\" : 0.5 }).origin;",
 "        if (evDistance(context, { \"side0\" : face, \"side1\" : m }).distance > tol)",
 "            continue;",
 "        lines = append(lines, { \"e\" : e, \"m\" : m, \"d\" : ln.direction });",
 "    }",
 "    var F;",
 "    if (!isQueryEmpty(context, front) && !isQueryEmpty(context, plan))",
 "    {",
 "        var d = evApproximateCentroid(context, { \"entities\" : front }) - evApproximateCentroid(context, { \"entities\" : plan });",
 "        d = d - dot(d, pl.normal) * pl.normal;",
 "        if (norm(d) > tol)",
 "            F = d / norm(d);",
 "    }",
 "    if (F == undefined)",
 "    {",
 "        // no front line: the end of the profile whose outermost upright line is lower is the front",
 "        var h = cross(vector(0, 0, 1), pl.normal);",
 "        if (norm(h) < 1e-6)",
 "            h = pl.x;",
 "        h = normalize(h);",
 "        var lo;",
 "        var hi;",
 "        for (var l in lines)",
 "        {",
 "            if (abs(dot(l.d, h)) > 0.01)",
 "                continue;",
 "            const s = dot(l.m - pl.origin, h);",
 "            if (lo == undefined || s < lo.s)",
 "                lo = { \"s\" : s, \"z\" : l.m[2] };",
 "            if (hi == undefined || s > hi.s)",
 "                hi = { \"s\" : s, \"z\" : l.m[2] };",
 "        }",
 "        F = (lo != undefined && hi != undefined && hi.z < lo.z) ? h : -h;",
 "    }",
 "    var faces = [];",
 "    for (var l in lines)",
 "    {",
 "        if (abs(dot(l.d, F)) > 0.01)",
 "            continue;",
 "        const outD = evDistance(context, { \"side0\" : face, \"side1\" : l.m + F * (0.001 * meter) }).distance;",
 "        const inD = evDistance(context, { \"side0\" : face, \"side1\" : l.m - F * (0.001 * meter) }).distance;",
 "        if (outD > 0.0005 * meter && inD < tol)",
 "            faces = append(faces, { \"e\" : l.e, \"k\" : dot(l.m, F) / meter });",
 "    }",
 "    if (size(faces) == 0)",
 "        throw regenError(who ~ \": no line of your side profile faces the front of the cabinet (the step faces). Check the profile and the front line.\", faulty);",
 "    faces = sort(faces, function(a, b) { return b.k - a.k; });",
 "    // round 54k_k: a front-facing line that sits behind a step and lower than its top is a recess (a toe kick or a notch), not a step face: skip it",
 "    var up = cross(F, pl.normal);",
 "    if (up[2] < 0)",
 "        up = -up;",
 "    var fq = [];",
 "    var topSoFar;",
 "    for (var f in faces)",
 "    {",
 "        const a = dot(evEdgeTangentLine(context, { \"edge\" : f.e, \"parameter\" : 0 }).origin, up);",
 "        const b = dot(evEdgeTangentLine(context, { \"edge\" : f.e, \"parameter\" : 1 }).origin, up);",
 "        if (topSoFar != undefined && min(a, b) < topSoFar - tol)",
 "            continue;",
 "        fq = append(fq, f.e);",
 "        topSoFar = topSoFar == undefined ? max(a, b) : max(topSoFar, max(a, b));",
 "    }",
 "    setVariable(context, \"presetFrontDir\", F);",
 "    var row = size(rows) > 0 ? rows[0] : {};",
 "    row.pRegion = user;",
 "    row.pFace = qUnion(fq);",
 "    for (var k in [\"pEnd\", \"pFinEnd\", \"pTop\", \"pBottom\", \"pBack\", \"pFinBack\", \"pApplied\", \"pNone\"])",
 "        row[k] = qUnion([]);",
 "    FN_note(context, who ~ \": your side profile is used as you drew it (\" ~ size(lines) ~ \" lines, \" ~ size(fq) ~ \" step face(s) facing the front\" ~ (size(fq) < size(faces) ? \", \" ~ (size(faces) - size(fq)) ~ \" recess line(s) such as a toe kick left as they are\" : \"\") ~ \").\");",
 "    return [row];",
 "}"
];
var FS_MCMOVED = [
 "// round 54k / revamp: move the saved side-profile plane rigidly onto the matching side of YOUR plan outline, preserving inward/upward orientation.",
 "function FN_mcPlaneMoved(context is Context, userPlan is boolean, own is Query, user is Query, frontPick is Query, ownFaces is Query, edge is Query, vertex is Query, moveX is ValueWithUnits, moveY is ValueWithUnits, moveZ is ValueWithUnits, who is string, faulty is array) returns Plane",
 "{",
 "    const origPl = FN_mcPlane(context, edge, vertex, 0 * meter, 0 * meter, 0 * meter, who, faulty);",
 "    if (!userPlan)",
 "        return FN_mcPlane(context, edge, vertex, moveX, moveY, moveZ, who, faulty);",
 "    var useOwnFront = ownFaces;",
 "    if (isQueryEmpty(context, useOwnFront) && !isQueryEmpty(context, frontPick))",
 "    {",
 "        try silent",
 "        {",
 "            const pl0 = evPlane(context, { \"face\" : qNthElement(own, 0) });",
 "            const lo0 = FN_loop(context, own, pl0.origin, pl0.x, cross(pl0.normal, pl0.x));",
 "            var ei = -1;",
 "            for (var k = 0; k < size(lo0); k += 1)",
 "                if (evDistance(context, { \"side0\" : lo0[k].m3, \"side1\" : edge }).distance < 1e-4 * meter) { ei = k; break; }",
 "            const vPt0 = evVertexPoint(context, { \"vertex\" : vertex });",
 "            var adjFront = -1;",
 "            for (var k = 0; k < size(lo0); k += 1)",
 "            {",
 "                if (k == ei)",
 "                    continue;",
 "                if (evDistance(context, { \"side0\" : vPt0, \"side1\" : lo0[k].q }).distance < 1e-4 * meter)",
 "                {",
 "                    adjFront = k;",
 "                    break;",
 "                }",
 "            }",
 "            if (adjFront >= 0)",
 "                useOwnFront = lo0[adjFront].q;",
 "            else if (ei >= 0 && size(lo0) >= 4)",
 "                useOwnFront = lo0[(ei + 1) % size(lo0)].q;",
 "        }",
 "    }",
 "    if (!isQueryEmpty(context, useOwnFront))",
 "        try silent { setVariable(context, \"presetOwnFrontEdge\", useOwnFront); }",
 "    var m;",
 "    try",
 "    {",
 "        m = FN_match(context, own, user, frontPick, useOwnFront);",
 "    }",
 "    catch (err)",
 "    {",
 "        throw regenError(who ~ \": the plane it is drawn on could not be moved onto the plan outline you picked: \" ~ FN_why(context, err, undefined) ~ \". Pick a plane or mate connector for it.\", faulty);",
 "    }",
 "    const owner = evOwnerSketchPlane(context, { \"entity\" : edge });",
 "    const plU = evPlane(context, { \"face\" : qNthElement(user, 0) });",
 "    const point = evVertexPoint(context, { \"vertex\" : vertex });",
 "    var si = -1;",
 "    for (var i = 0; i < size(m.lo); i += 1)",
 "    {",
 "        if (evDistance(context, { \"side0\" : m.lo[i].m3, \"side1\" : edge }).distance < 1e-4 * meter)",
 "        {",
 "            si = i;",
 "            break;",
 "        }",
 "    }",
 "    if (si < 0 || m.res[si] < 0)",
 "        throw regenError(who ~ \": the line its plane stands on (a side of the preset's plan) has no matching side on the plan outline you picked. Pick a plane or mate connector for it.\", faulty);",
 "    const so = m.lo[si];",
 "    const su = m.lu[m.res[si]];",
 "    const oa = m.origin + so.a[0] * meter * m.ax + so.a[1] * meter * m.ay;",
 "    const ob = m.origin + so.b[0] * meter * m.ax + so.b[1] * meter * m.ay;",
 "    const zShift = dot(plU.origin - m.origin, owner.normal) * owner.normal;",
 "    const ua = m.origin + su.a[0] * meter * m.ax + su.a[1] * meter * m.ay + zShift;",
 "    const ub = m.origin + su.b[0] * meter * m.ax + su.b[1] * meter * m.ay + zShift;",
 "    const atB = norm(point - ob) < norm(point - oa);",
 "    const soDir = normalize(ob - oa);",
 "    const soIn = normalize(cross(owner.normal, soDir));",
 "    const suDir = normalize(ub - ua);",
 "    const suIn = normalize(cross(owner.normal, suDir));",
 "    const cz = dot(origPl.normal, soDir);",
 "    const z = normalize(cz >= 0 ? suDir : -suDir);",
 "    const cxIn = dot(origPl.x, soIn);",
 "    const cxUp = dot(origPl.x, owner.normal);",
 "    var xRaw = cxIn * suIn + cxUp * owner.normal;",
 "    if (norm(xRaw) < 1e-6)",
 "        xRaw = cross(owner.normal, z);",
 "    const x = normalize(xRaw);",
 "    const y = cross(z, x);",
 "    return plane((atB ? ub : ua) + moveX * x + moveY * y + moveZ * z, z, x);",
 "}"
];
var FS_MOVE_EXTEND = [
 "// revamp: remap Cabinet Shape extendParts onto a custom plan outline and apply optional user overrides.",
 "function FN_moveExtend(context is Context, id is Id, userPlan is boolean, own is Query, user is Query, frontPick is Query, ownFaces is Query, items is array, picks is array) returns array",
 "{",
 "    var m = undefined;",
 "    if (userPlan)",
 "    {",
 "        try silent { m = FN_match(context, own, user, frontPick, ownFaces); }",
 "    }",
 "    var out = [];",
 "    for (var k = 0; k < size(items); k += 1)",
 "    {",
 "        var it = items[k];",
 "        var pk = k < size(picks) ? picks[k] : {};",
 "        var exEdge = pk.exEdge is Query && !isQueryEmpty(context, pk.exEdge) ? pk.exEdge : it.exEdge;",
 "        var exUpTo = pk.exUpTo is Query && !isQueryEmpty(context, pk.exUpTo) ? pk.exUpTo : it.exUpTo;",
 "        var exAmt = pk.exAmount is ValueWithUnits ? pk.exAmount : it.exAmount;",
 "        var exDir = pk.exDir != undefined ? pk.exDir : (it.exDir != undefined ? it.exDir : CabExtendDir.AUTO);",
 "        var exFlip = pk.exFlip is boolean ? pk.exFlip : (it.exFlip == true);",
 "        const userEdge = pk.exEdge is Query && !isQueryEmpty(context, pk.exEdge);",
 "        const userUpTo = pk.exUpTo is Query && !isQueryEmpty(context, pk.exUpTo);",
 "        if (userPlan && m != undefined)",
 "        {",
 "            if (!userEdge && exEdge is Query && !isQueryEmpty(context, exEdge))",
 "            {",
 "                var mapped = qNothing();",
 "                for (var i = 0; i < size(m.lo); i += 1)",
 "                {",
 "                    if (m.res[i] >= 0 && evDistance(context, { \"side0\" : m.lo[i].m3, \"side1\" : exEdge }).distance < 1e-4 * meter)",
 "                    {",
 "                        mapped = m.lu[m.res[i]].q;",
 "                        break;",
 "                    }",
 "                }",
 "                exEdge = mapped;",
 "            }",
 "            if (!userUpTo && exUpTo is Query && !isQueryEmpty(context, exUpTo))",
 "            {",
 "                var mappedUp = qNothing();",
 "                try silent",
 "                {",
 "                    const pt = evVertexPoint(context, { \"vertex\" : qNthElement(exUpTo, 0) });",
 "                    const plU = evPlane(context, { \"face\" : qNthElement(user, 0) });",
 "                    const zShift = dot(plU.origin - m.origin, plU.normal) * plU.normal;",
 "                    for (var i = 0; i < size(m.lo); i += 1)",
 "                    {",
 "                        if (m.res[i] < 0) continue;",
 "                        const oa = m.origin + m.lo[i].a[0] * meter * m.ax + m.lo[i].a[1] * meter * m.ay;",
 "                        const ob = m.origin + m.lo[i].b[0] * meter * m.ax + m.lo[i].b[1] * meter * m.ay;",
 "                        const su = m.lu[m.res[i]];",
 "                        const ua = m.origin + su.a[0] * meter * m.ax + su.a[1] * meter * m.ay + zShift;",
 "                        const ub = m.origin + su.b[0] * meter * m.ax + su.b[1] * meter * m.ay + zShift;",
 "                        if (norm(pt - oa) < 1e-4 * meter) { mappedUp = qClosestTo(qAdjacent(su.q, AdjacencyType.VERTEX, EntityType.VERTEX), ua); break; }",
 "                        if (norm(pt - ob) < 1e-4 * meter) { mappedUp = qClosestTo(qAdjacent(su.q, AdjacencyType.VERTEX, EntityType.VERTEX), ub); break; }",
 "                    }",
 "                }",
 "                if (isQueryEmpty(context, mappedUp))",
 "                {",
 "                    for (var i = 0; i < size(m.lo); i += 1)",
 "                    {",
 "                        if (m.res[i] >= 0 && evDistance(context, { \"side0\" : m.lo[i].m3, \"side1\" : exUpTo }).distance < 1e-4 * meter)",
 "                        {",
 "                            mappedUp = m.lu[m.res[i]].q;",
 "                            break;",
 "                        }",
 "                    }",
 "                }",
 "                exUpTo = mappedUp;",
 "            }",
 "        }",
 "        if (exEdge is Query && !isQueryEmpty(context, exEdge) && ((exUpTo is Query && !isQueryEmpty(context, exUpTo)) || abs(exAmt) > 1e-6 * meter))",
 "            out = append(out, { \"exEdge\" : exEdge, \"exToward\" : it.exToward, \"exUpTo\" : exUpTo, \"exAmount\" : exAmt, \"exDir\" : exDir, \"exFlip\" : exFlip });",
 "        else if (userPlan)",
 "            FN_note(context, \"Extend face / panel \" ~ (k + 1) ~ \": skipped on your plan outline (pick a plan line and Up to target in the Extend box to apply it).\");",
 "    }",
 "    return out;",
 "}"
];
var FS_MOVE_SCRIBES = [
 "// v2.10: adjustable line scribes list. Saved sketch uses saved line(s) when pick is empty (and follows moved/rotated/resized saved sketch); My own sketch skips empty picks cleanly.",
 "function FN_moveScribes(context is Context, id is Id, userPlan is boolean, own is Query, user is Query, frontPick is Query, ownFaces is Query, savedItems is array, userItems is array) returns array",
 "{",
 "    var out = [];",
 "    if (!(userItems is array))",
 "        return out;",
 "    for (var k = 0; k < size(userItems); k += 1)",
 "    {",
 "        const u = userItems[k];",
 "        const amt = u.lsAmount is ValueWithUnits ? u.lsAmount : (u.amount is ValueWithUnits ? u.amount : 0 * inch);",
 "        const picked = u.lsEdges is Query ? u.lsEdges : (u.edges is Query ? u.edges : qNothing());",
 "        if (!isQueryEmpty(context, picked))",
 "        {",
 "            out = append(out, { \"edges\" : picked, \"amount\" : amt });",
 "        }",
 "        else if (!userPlan && k < size(savedItems))",
 "        {",
 "            const se = savedItems[k].edges;",
 "            if (se is Query && !isQueryEmpty(context, se))",
 "                out = append(out, { \"edges\" : se, \"amount\" : amt });",
 "        }",
 "    }",
 "    return out;",
 "}"
];
var FS_USERSIZES = [
 "// round 54k_j: sizes measured from the sketches you drew. Plan only: width along the front line (or X), depth across it (or Y). Side profile:",
 "// depth and height from it (width from the plan when it is yours too). A size box you made adjustable still wins.",
 "function FN_userSizes(context is Context, over is map, planBox is Query, profBox is Query, front is Query, frontAlongY is boolean) returns map",
 "{",
 "    var out = {};",
 "    var pl = undefined;",
 "    if (!isQueryEmpty(context, profBox))",
 "    {",
 "        try silent",
 "        {",
 "            pl = evPlane(context, { \"face\" : qNthElement(profBox, 0) });",
 "        }",
 "    }",
 "    if (pl is Plane)",
 "    {",
 "        var h = cross(vector(0, 0, 1), pl.normal);",
 "        if (norm(h) > 1e-6)",
 "        {",
 "            h = normalize(h);",
 "            try silent",
 "            {",
 "                const cs = coordSystem(pl.origin, h, vector(0, 0, 1));",
 "                const fb = evBox3d(context, { \"topology\" : profBox, \"cSys\" : cs });",
 "                out[\"depth\"] = fb.maxCorner[0] - fb.minCorner[0];",
 "                out[\"height\"] = fb.maxCorner[2] - fb.minCorner[2];",
 "                if (!isQueryEmpty(context, planBox))",
 "                {",
 "                    const pb = evBox3d(context, { \"topology\" : planBox, \"cSys\" : cs });",
 "                    out[\"width\"] = pb.maxCorner[1] - pb.minCorner[1];",
 "                }",
 "            }",
 "        }",
 "    }",
 "    else if (!isQueryEmpty(context, planBox))",
 "    {",
 "        var ax = vector(1, 0, 0);",
 "        var frontPicked = false;",
 "        try silent",
 "        {",
 "            const ln = evLine(context, { \"edge\" : qNthElement(front, 0) });",
 "            var d = ln.direction - dot(ln.direction, vector(0, 0, 1)) * vector(0, 0, 1);",
 "            if (norm(d) > 1e-6)",
 "            {",
 "                ax = normalize(d);",
 "                frontPicked = true;",
 "            }",
 "        }",
 "        try silent",
 "        {",
 "            const cs = coordSystem(vector(0, 0, 0) * meter, ax, vector(0, 0, 1));",
 "            const pb = evBox3d(context, { \"topology\" : planBox, \"cSys\" : cs });",
 "            const ax0 = pb.maxCorner[0] - pb.minCorner[0];",
 "            const ax1 = pb.maxCorner[1] - pb.minCorner[1];",
 "            if (frontPicked && frontAlongY)",
 "            {",
 "                out[\"depth\"] = ax0;",
 "                out[\"width\"] = ax1;",
 "            }",
 "            else",
 "            {",
 "                out[\"width\"] = ax0;",
 "                out[\"depth\"] = ax1;",
 "            }",
 "        }",
 "    }",
 "    for (var k in keys(over))",
 "        out[k] = over[k];",
 "    return out;",
 "}"
];
var FS_PLACE = [
 "// round 54k_j: a saved sketch placed by a point. ref = the point of the saved sketch you chose (in the sketch's own x / y), target = the point you",
 "// picked in the Part Studio (a sketch point, a corner or a mate connector). The sketch keeps the plane's directions; with a plane picked the",
 "// target is first moved straight onto that plane, with no plane picked the sketch goes through the target, facing the same way as before.",
 "function FN_placePlane(context is Context, base is Plane, target is Query, ref is Vector, onPlane is boolean, who is string, faulty is array) returns Plane",
 "{",
 "    var t;",
 "    try silent",
 "    {",
 "        t = evVertexPoint(context, { \"vertex\" : qNthElement(qEntityFilter(target, EntityType.VERTEX), 0) });",
 "    }",
 "    if (t == undefined)",
 "    {",
 "        try silent",
 "        {",
 "            t = evMateConnector(context, { \"mateConnector\" : qNthElement(target, 0) }).origin;",
 "        }",
 "    }",
 "    if (t == undefined)",
 "        throw regenError(who ~ \": pick a point to put it on (a sketch point, a corner, or a mate connector).\", faulty);",
 "    if (onPlane)",
 "        t = t - dot(t - base.origin, base.normal) * base.normal;",
 "    const y = cross(base.normal, base.x);",
 "    return plane(t - ref[0] * base.x - ref[1] * y, base.normal, base.x);",
 "}",
 "",
 "// the plane of a picked face or mate connector (or the default plane query)",
 "function FN_basePlane(context is Context, q is Query) returns Plane",
 "{",
 "    var pl;",
 "    try silent",
 "    {",
 "        pl = evPlane(context, { \"face\" : q });",
 "    }",
 "    if (pl is Plane)",
 "        return pl;",
 "    return plane(evMateConnector(context, { \"mateConnector\" : q }));",
 "}"
];
var FS_TURN = [
 "// round 54k_l: the saved plan turned about its placed point (about the plane's normal), and mirrored left / right about that point",
 "function FN_turnPlane(base is Plane, ref is Vector, ang is ValueWithUnits) returns Plane",
 "{",
 "    const y = cross(base.normal, base.x);",
 "    const r = base.origin + ref[0] * base.x + ref[1] * y;",
 "    const x2 = cos(ang) * base.x + sin(ang) * y;",
 "    const y2 = cross(base.normal, x2);",
 "    return plane(r - ref[0] * x2 - ref[1] * y2, base.normal, x2);",
 "}",
 "",
 "function FN_mir(v is Vector, on is boolean, mu is ValueWithUnits) returns Vector",
 "{",
 "    if (!on)",
 "        return v;",
 "    return vector(2 * mu - v[0], v[1]);",
 "}"
];
var FS_EDGES = [
 "// round 54k_l: Change edges. Saved sketch: each line gets the role chosen in its box (each box starts as saved). Your own sketch: a line picked",
 "// in a role box gets that role (and leaves any other role); every line not picked keeps the role worked out for it.",
 "function FN_lineRoles(keys is array, lines is array) returns map",
 "{",
 "    var out = {};",
 "    for (var k in keys)",
 "        out[k] = qNothing();",
 "    for (var l in lines)",
 "    {",
 "        if (l[1] != \"\")",
 "            out[l[1]] = qUnion([out[l[1]], l[0]]);",
 "    }",
 "    return out;",
 "}",
 "",
 "function FN_pickRoles(context is Context, roles is map, picks is map) returns map",
 "{",
 "    var all = [];",
 "    for (var k in keys(picks))",
 "        all = append(all, picks[k]);",
 "    const allQ = qUnion(all);",
 "    if (isQueryEmpty(context, allQ))",
 "        return roles;",
 "    var out = {};",
 "    for (var k, q in roles)",
 "    {",
 "        var keep = [];",
 "        for (var e in evaluateQuery(context, q))",
 "        {",
 "            var hit = false;",
 "            try silent",
 "            {",
 "                const m = evEdgeTangentLine(context, { \"edge\" : e, \"parameter\" : 0.5 }).origin;",
 "                hit = evDistance(context, { \"side0\" : allQ, \"side1\" : m }).distance < 1e-5 * meter;",
 "            }",
 "            if (!hit)",
 "                keep = append(keep, e);",
 "        }",
 "        out[k] = qUnion(keep);",
 "    }",
 "    for (var k, q in picks)",
 "        out[k] = qUnion([out[k] == undefined ? qNothing() : out[k], q]);",
 "    return out;",
 "}"
];
var FS_FOLLOW = [
 "// round 54k_b: the plane a sketch box points at (a flat face or a mate connector), for moving a sketch that follows the size variables",
 "function FN_planeOf(context is Context, q is Query) returns Plane",
 "{",
 "    var pl;",
 "    try silent",
 "    {",
 "        pl = evPlane(context, { \"face\" : q });",
 "    }",
 "    if (pl is Plane)",
 "        return pl;",
 "    return plane(evMateConnector(context, { \"mateConnector\" : q }));",
 "}"
];
var FS_SKENT = [
 "function FN_skEnt(context is Context, sketchId is Id, entityType is EntityType, name is string) returns Query",
 "{",
 "    const viaWire = sketchEntityQuery(sketchId + \"wireOp\", entityType, name);",
 "    if (!isQueryEmpty(context, viaWire))",
 "        return viaWire;",
 "    const plain = sketchEntityQuery(sketchId, entityType, name);",
 "    if (!isQueryEmpty(context, plain))",
 "        return plain;",
 "    return qNothing();",
 "}"
];
var SHAPE_EDGE_KEYS = ['faces', 'ends', 'finishedEnds', 'backs', 'finishedBacks', 'appliedPanels', 'noneEdges', 'cornerOrder', 'extraScribeEdges', 'skipCleatEdges', 'trimEdges'];

// round 54k_c: drop helper functions the feature never calls, so Onshape does not warn "Unused declaration"
// (e.g. moveCorners when the cabinet has no mitered corners, moveProfiles when the side profile is redrawn on your lines).
// A helper that another kept helper calls is kept. helperLines = the text above the feature; usedText = the feature itself.
function dropUnusedFunctions(helperLines, usedText) {
  var blocks = [], cur = { name: null, lines: [] };
  function flush() { if (cur.lines.length) blocks.push(cur); cur = { name: null, lines: [] }; }
  helperLines.forEach(function (l) {
    var m = /^function (\w+)\s*\(/.exec(l);
    if (m) {
      if (cur.name) {
        var prev = cur.lines, end = -1, k;
        for (k = prev.length - 1; k >= 0; k--) { if (prev[k] === '}') { end = k; break; } }
        if (end >= 0 && end < prev.length - 1) {
          var steal = prev.splice(end + 1);
          blocks.push(cur);
          cur = { name: m[1], lines: steal.concat([l]) };
          return;
        }
      }
      flush();
      cur = { name: m[1], lines: [l] };
    } else cur.lines.push(l);
  });
  flush();
  var bodies = {};
  blocks.forEach(function (b) { if (b.name) bodies[b.name] = b.lines.join('\n'); });
  var want = {}, names = Object.keys(bodies);
  function scan(t) {
    names.forEach(function (n) { if (new RegExp('\\b' + n + '\\s*\\(').test(t)) want[n] = true; });
  }
  scan(usedText);
  var grew = true;
  while (grew) {
    grew = false;
    names.forEach(function (n) {
      if (want[n]) {
        var before = Object.keys(want).length;
        scan(bodies[n]);
        if (Object.keys(want).length > before) grew = true;
      }
    });
  }
  var out = [];
  blocks.forEach(function (b) {
    if (!b.name || want[b.name]) b.lines.forEach(function (l) { out.push(l); });
  });
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  return out;
}

// round 54k_e: a rectangle is drawn as four named lines. The standard skRectangle names its lines by POSITION (bottom = the lower one), but a rectangle
// drawn in the Part Studio names them from the first corner (live check, Part Studio 2: first corner (0, 0), second (20, -24): the Part Studio's
// "bottom" is the line at y = 0, skRectangle's "bottom" is the line at y = -24). A pick like "Rectangle.bottom.end" saved in the Show code would
// land 24 in away. So each rectangle is written as four skLineSegment lines named the Part Studio's way: bottom = through the first corner's y
// (first corner -> second corner's x), top = through the second corner's y, left = first corner's x, right = second corner's x.
function rectanglesAsLines(body, notes, fname) {
  var re = /skRectangle\(sketch, ("(?:[^"\\]|\\.)*"), \{ "firstCorner" : /g, m, out = '', last = 0, n = 0;
  var comps = function (txt) { // 'vector(a, b) * meter' -> { x, y, suf }
    var s = txt.trim(), vi = s.indexOf('vector(');
    if (vi !== 0) return null;
    var cl = matchClose(s, s.indexOf('('));
    if (cl < 0) return null;
    var parts = splitTop(s.slice(7, cl));
    if (parts.length !== 2) return null;
    return { x: parts[0].trim(), y: parts[1].trim(), suf: s.slice(cl + 1) };
  };
  while ((m = re.exec(body)) !== null) {
    var start = m.index, mapOpen = body.indexOf('{', start + 'skRectangle(sketch, '.length + m[1].length), mapClose = matchClose(body, mapOpen);
    if (mapClose < 0) continue;
    var ents = parseMapEntries(body.slice(mapOpen + 1, mapClose)), fc = null, sc = null;
    ents.forEach(function (e) { if (e.key === 'firstCorner') fc = comps(e.value); if (e.key === 'secondCorner') sc = comps(e.value); });
    var endStmt = body.indexOf(';', mapClose);
    if (!fc || !sc || fc.suf !== sc.suf || endStmt < 0) continue;
    var id = JSON.parse(m[1]), v = function (x, y) { return 'vector(' + x + ', ' + y + ')' + fc.suf; };
    var seg = function (nm, ax, ay, bx, by) { return 'skLineSegment(sketch, ' + jsq(id + '.' + nm) + ', { "start" : ' + v(ax, ay) + ', "end" : ' + v(bx, by) + ' });'; };
    var lines = [seg('bottom', fc.x, fc.y, sc.x, fc.y), seg('right', sc.x, fc.y, sc.x, sc.y), seg('top', fc.x, sc.y, sc.x, sc.y), seg('left', fc.x, fc.y, fc.x, sc.y)];
    out += body.slice(last, start) + lines.join('\n');
    last = endStmt + 1; re.lastIndex = last; n++;
  }
  if (!n) return body;
  if (notes) notes.push(fname + ': ' + n + ' rectangle(s) are drawn as four named lines (bottom = the line at the first corner, as the Part Studio names them), so the saved picks of their lines land on the right side.');
  return out + body.slice(last);
}
// round 54k_e: the room name a Cabinet Shape asks for: the one typed on it, else the first room of the pasted Job Settings
function roomUseOf(fx) {
  var typed = '', hasPick = false;
  (fx.rows || []).forEach(function (r) {
    if (r.key === 'roomTyped' && r.cls && r.cls.kind === 'string' && r.cls.val) typed = r.cls.val;
    if (r.key === 'roomRef' && r.cls && r.cls.kind === 'query') {
      var t = String(r.cls.inl || r.text || '').replace(/\s+/g, '');
      if (t && t !== 'qUnion([])' && t !== 'qNothing()') hasPick = true;
    }
  });
  return typed || roomOfPick(fx) || (hasPick && generate._rooms && generate._rooms[0]) || '';
}
// round 55plain: the cabinet's Room pick is one of the orange room plates a Job Settings made ("<job id>markerPart<k>..." = the k-th room of that
// Job Settings). The preset cannot keep the plate itself, but it can keep its room: the name of that room in the pasted Job Settings. Before this the
// first room of the Job Settings was typed for every cabinet (a cabinet drawn in "Main" got the heights and finish of "Gooseneck").
function roomOfPick(fx) {
  var by = generate._roomsByFid;
  if (!by) return '';
  var name = '';
  (fx.rows || []).forEach(function (r) {
    if (name || r.key !== 'roomRef' || !r.cls || r.cls.kind !== 'query') return;
    var t = pickText(r.cls.inl || r.text || '');
    Object.keys(by).forEach(function (fid) {
      if (name) return;
      var m = new RegExp(fid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + 'marker(?:Part|Box|Text)?(\\d+)').exec(t);
      if (m && by[fid][+m[1]]) name = by[fid][+m[1]];
    });
  });
  return name;
}
var FS_ROOM = [
 "// a room of this name (or number, or \"Name (number)\") is in the Job Settings rooms of this Part Studio (the same match the tools use)",
 "function FN_roomFound(context is Context, typed is string) returns boolean",
 "{",
 "    var rv;",
 "    try silent",
 "    {",
 "        rv = getVariable(context, \"cabRooms\");",
 "    }",
 "    if (!(rv is map))",
 "        return false;",
 "    for (var k, v in rv)",
 "    {",
 "        if (!(v is map))",
 "            continue;",
 "        const nm = v.name is string ? v.name : k;",
 "        const nu = v.num is string ? v.num : \"\";",
 "        if (typed == nm || typed == k)",
 "            return true;",
 "        // round 55plain fix: \"typed == nm ~ ...\" compared first and joined text after it (== binds tighter than ~), so the || got a text, not a",
 "        // true / false: \"Operand for logical operator was not a boolean\" whenever a room with a number was looked at before the match (any job with",
 "        // more than one room). The full name is made first, as the tools' own typedRoomKey does.",
 "        const both = nm ~ \" (\" ~ nu ~ \")\";",
 "        if (nu != \"\" && (typed == nu || typed == both))",
 "            return true;",
 "    }",
 "    return false;",
 "}"
];


// ---------------------------------------------------------------------------------------------------------------------
// round 55plain (Dec 8 2026, Eli: "teach the Preset Maker to copy them"): plain Onshape features (Extrude, Transform, Move face, Composite
// part, Mate connector, Fillet ...) on a cabinet are copied into the preset AS THEY ARE: the same call, the same values, the same picks, in the
// same place in the order. The preset makes every step under its own id with the Part Studio's feature ids (id + "F..."), and Onshape's saved
// picks (qCompressed(..., id)) are read relative to that id, so a pick of a part / face / sketch region made by an earlier step of the preset finds
// the same thing again. Three kinds of picks are changed:
//  - Top / Front / Right / Origin: written as the Part Studio's own plane / point (an id-relative pick would look for them inside the preset);
//  - a pick of something that is NOT in the preset (a feature left unticked, another cabinet): a selection box in the dialog, with a plain note;
//  - nothing else is touched.
// A plain feature that cannot be rebuilt when the preset runs (another size, your own sketch made it miss its pick) does not stop the cabinet:
// it is skipped and the blue message says so by name. A feature that can never be copied (it brings in another Part Studio) is left out and the
// page says so when you make the preset.
var PLAIN_NEVER = { importDerived: 'it brings in parts from another Part Studio', derived: 'it brings in parts from another Part Studio', importForeign: 'it imports a CAD file', insertDerived: 'it brings in parts from another Part Studio', partStudioReference: 'it brings in parts from another Part Studio' };
var PLAIN_TESTED = { extrude: 1, transform: 1, moveFace: 1, compositePart: 1, mateConnector: 1 };
function plainCopyable(f) { // -> { ok, why } for a plain Onshape feature
  if (!f || !f.isStd || f.fn === 'assignVariable') return { ok: false, why: 'not a plain Onshape feature' };
  if (PLAIN_NEVER[f.fn]) return { ok: false, why: PLAIN_NEVER[f.fn] };
  if (isPartStudioBound(f.raw || '') || /\bas\s+PartStudioData\b/.test(f.raw || '')) return { ok: false, why: 'it reads another Part Studio' };
  if ((f.entries || []).some(function (e) { return e.raw; })) return { ok: false, why: 'its settings could not be read from the code' };
  return { ok: true, why: '' };
}
function hasId(text, fid) { return new RegExp('(?:^|[^A-Za-z0-9_])' + escRe(fid) + '(?![0-9])').test(text); }
// one element of a saved pick in a plain feature -> { kind: 'std' | 'inner' | 'none' | 'outside', text, refs: [fids] }
//  ok: fids made before this step inside the preset; all: every feature id of the paste; subOf: sub-feature id -> its parent's id
function plainPick(el, ok, all, subOf) {
  var t = pickText(el), refs = [];
  var o = /\$DUMMY/.test(t) ? readSavedString(t, 'operationId') : null, m = o && /^(Top|Front|Right)\.planeOp$/.exec(o);
  if (m) return { kind: 'std', text: 'qCreatedBy(makeId("' + m[1] + '"), EntityType.FACE)', refs: [] };
  if (o && /^Origin\./.test(o)) return { kind: 'std', text: 'qCreatedBy(makeId("Origin"), EntityType.VERTEX)', refs: [] };
  all.forEach(function (fid) { if (hasId(t, fid)) refs.push(fid); });
  Object.keys(subOf || {}).forEach(function (sid) { if (hasId(t, sid) && refs.indexOf(subOf[sid]) < 0) refs.push(subOf[sid]); });
  if (!refs.length) return { kind: 'none', text: el, refs: [] };
  return { kind: refs.every(function (r) { return ok.indexOf(r) >= 0; }) ? 'inner' : 'outside', text: el, refs: refs };
}
// ---------- v2.6: DXF to Origin transform carry-over & outside ties ----------
function v26GuessMap(skF) {
  var g = {};
  if (!skF || !skF.sketch || !skF.sketch.guessDecls) return g;
  skF.sketch.guessDecls.forEach(function (gd) {
    var re = /"([^"]+)"\s*:\s*\[([^\]]+)\]/g, m;
    while ((m = re.exec(gd.text || '')) !== null) g[m[1]] = m[2].split(',').map(Number);
  });
  return g;
}
function v26GuessPt(g, entId) {
  if (!entId) return null;
  var m = /^(.+)\.(start|end)$/.exec(entId);
  if (m) {
    var v = g[m[1]];
    if (!v || v.length < 6) return null;
    var t = m[2] === 'start' ? v[4] : v[5];
    return [v[0] + v[2] * t, v[1] + v[3] * t];
  }
  var p = g[entId];
  return (p && p.length === 2) ? [p[0], p[1]] : null;
}
function v26SkEntFromQ(qText) {
  var dec = pickText(qText);
  var m = /sketchEntityIdS([0-9a-f]+)(?:\.([0-9a-f]+))?\$([^"\s]+)/.exec(dec);
  if (!m) return null;
  var l1 = parseInt(m[1], 16), l2 = m[2] ? parseInt(m[2], 16) : 0;
  var b = m[3], id1 = b.slice(0, l1), id2 = l2 ? b.slice(l1, l1 + l2) : '';
  return id2 ? (id1 + '.' + id2) : id1;
}
function findDxfToOriginFor(skF, allFeatures) {
  if (!skF || !skF.sketchLike || !allFeatures || !allFeatures.length) return null;
  var skIdx = -1;
  for (var i = 0; i < allFeatures.length; i++) if (allFeatures[i].fid === skF.fid) { skIdx = i; break; }
  if (skIdx < 0) return null;
  var df = null;
  for (var j = skIdx + 1; j < allFeatures.length; j++) {
    var cand = allFeatures[j];
    if (!cand || cand.suppressed || cand.fn !== 'cabinetDxfToOrigin') continue;
    var dxfE = (cand.entries || []).filter(function (e) { return e.key === 'dxf'; })[0];
    if (!dxfE) continue;
    var dxfInl = inlineQueries(dxfE.value || '', cand.qdefs);
    if (dxfInl.indexOf(skF.fid) >= 0 || pickText(dxfInl).indexOf(skF.fid) >= 0) { df = cand; break; }
  }
  if (!df) return null;
  var em = {};
  (df.entries || []).forEach(function (e) { em[e.key] = inlineQueries(e.value || '', df.qdefs); });
  var originPoint = em.originPoint || '';
  if (!originPoint || /^qUnion\(\[\s*\]\)$/.test(originPoint.trim())) return null;
  var alignToRef = String(em.alignToRef || '').trim() === 'true';
  var squareUp = String(em.squareUp || '').trim() === 'true';
  var squareEdge = em.squareEdge || '';
  var squareToY = /\.Y\b/.test(em.squareTo || '');
  var angDeg = null;
  if (alignToRef) {
    var g1 = v26GuessMap(skF);
    var origEnt = v26SkEntFromQ(originPoint);
    var origPt = v26GuessPt(g1, origEnt);
    if (origPt) {
      var angles = [];
      for (var k = skIdx + 1; k < allFeatures.length; k++) {
        var sf = allFeatures[k];
        if (!sf || !sf.sketchLike || sf.fid === skF.fid || !sf.sketch || !sf.sketch.body) continue;
        var gf = v26GuessMap(sf);
        var re = /skConstraint\([^;]+ConstraintType\.COINCIDENT[^;]+\);/g, cm;
        while ((cm = re.exec(sf.sketch.body)) !== null) {
          var txt = cm[0];
          var locM = /"local(?:First|Second)"\s*:\s*"([^"]+)"/.exec(txt);
          var extM = /"external(?:First|Second)"\s*:\s*qUnion\(\[([^\]]+)\]\)/.exec(txt);
          if (!locM || !extM) continue;
          var qv = (sf.qdefs || {})[extM[1].trim()];
          if (!qv || (qv.indexOf(skF.fid) < 0 && pickText(qv).indexOf(skF.fid) < 0)) continue;
          var entKey = v26SkEntFromQ(qv);
          var lp = v26GuessPt(gf, locM[1]);
          var sp = v26GuessPt(g1, entKey);
          if (lp && sp) {
            var du = sp[0] - origPt[0], dv = sp[1] - origPt[1];
            var r1 = Math.hypot(du, dv), r2 = Math.hypot(lp[0], lp[1]);
            if (r1 > 0.01 && Math.abs(r1 - r2) < 0.005) {
              var a = Math.atan2(lp[1], lp[0]) - Math.atan2(dv, du);
              while (a > Math.PI) a -= 2 * Math.PI;
              while (a <= -Math.PI) a += 2 * Math.PI;
              angles.push(a * 180 / Math.PI);
            }
          }
        }
      }
      if (angles.length) {
        angles.sort(function (a, b) { return a - b; });
        var med = angles[Math.floor(angles.length / 2)];
        var nearestInt = Math.round(med);
        angDeg = Math.abs(med - nearestInt) < 1e-4 ? nearestInt : Number(med.toFixed(6));
      }
    }
  }
  return { df: df, originPoint: originPoint, alignToRef: alignToRef, squareUp: squareUp, squareEdge: squareEdge, squareToY: squareToY, angDeg: angDeg };
}
function emitDxfToOriginLines(skF, info) {
  var fid = skF.fid, dfid = info.df.idText || info.df.fid;
  var out = [];
  out.push('        // ' + info.df.name + ' (keeps ' + skF.name + ' in its Part Studio position)');
  out.push('        {');
  out.push('            const dxfBodies = qSketchFilter(qCreatedBy(id + ' + jsq(fid) + ', EntityType.BODY), SketchObject.YES);');
  out.push('            if (!isQueryEmpty(context, dxfBodies) && !isQueryEmpty(context, ' + info.originPoint + '))');
  out.push('            {');
  out.push('                const dxfOrigin = evVertexPoint(context, { "vertex" : ' + info.originPoint + ' });');
  out.push('                var dxfT = transform(-dxfOrigin);');
  if (info.alignToRef && info.angDeg != null && Math.abs(info.angDeg) > 1e-6) {
    out.push('                var dxfN = vector(0, 0, 1);');
    out.push('                try silent { dxfN = evOwnerSketchPlane(context, { "entity" : qNthElement(qCreatedBy(id + ' + jsq(fid) + ', EntityType.EDGE), 0) }).normal; }');
    out.push('                dxfT = rotationAround(line(vector(0, 0, 0) * meter, dxfN), ' + info.angDeg + ' * degree) * dxfT;');
  } else if (info.squareUp && info.squareEdge && !/^qUnion\(\[\s*\]\)$/.test(info.squareEdge.trim())) {
    out.push('                if (!isQueryEmpty(context, ' + info.squareEdge + '))');
    out.push('                {');
    out.push('                    const dxfLn = evLine(context, { "edge" : ' + info.squareEdge + ' });');
    out.push('                    var dxfN = vector(0, 0, 1);');
    out.push('                    try silent { dxfN = evOwnerSketchPlane(context, { "entity" : ' + info.squareEdge + ' }).normal; }');
    out.push('                    var dxfD = dxfLn.direction - dxfN * dot(dxfLn.direction, dxfN);');
    out.push('                    const dxfAxis = ' + (info.squareToY ? 'vector(0, 1, 0)' : 'vector(1, 0, 0)') + ';');
    out.push('                    var dxfAx = dxfAxis - dxfN * dot(dxfAxis, dxfN);');
    out.push('                    if (norm(dxfD) >= 1e-6 && norm(dxfAx) >= 1e-6)');
    out.push('                    {');
    out.push('                        dxfD = normalize(dxfD); dxfAx = normalize(dxfAx);');
    out.push('                        var dxfAng = atan2(dot(cross(dxfD, dxfAx), dxfN), dot(dxfD, dxfAx));');
    out.push('                        if (dxfAng > 90 * degree) dxfAng = dxfAng - 180 * degree;');
    out.push('                        else if (dxfAng < -90 * degree) dxfAng = dxfAng + 180 * degree;');
    out.push('                        dxfT = rotationAround(line(vector(0, 0, 0) * meter, dxfN), dxfAng) * dxfT;');
    out.push('                    }');
    out.push('                }');
  }
  out.push('                opTransform(context, id + ' + jsq(dfid) + ', { "bodies" : dxfBodies, "transform" : dxfT });');
  out.push('            }');
  out.push('        }');
  return out;
}
function inferOutsideEntityKind(qText, callee, paramKey, entries) {
  if ((callee === 'moveFace' && paramKey === 'limitQuery') || /^(startBoundEntity|endBoundEntity|upToEntity)$/.test(paramKey || '')) {
    return { kind: 'UPTO', kindLabel: 'up-to target', filter: 'EntityType.VERTEX || EntityType.EDGE || EntityType.FACE || BodyType.MATE_CONNECTOR', detail: 'up-to reference' };
  }
  if (callee === 'cPoint' && paramKey === 'entities') {
    var detail = 'point along edge';
    (entries || []).forEach(function (e) { if (e.key === 'parameter' && /\b0\.5\b/.test(String(e.value || ''))) detail = 'midpoint used'; });
    return { kind: 'EDGE', kindLabel: 'edge', filter: 'EntityType.EDGE', detail: detail };
  }
  var dec = pickText(qText);
  if (/qCoEdge\s*\(|derivedFromEdges/.test(dec)) return { kind: 'EDGE', kindLabel: 'edge', filter: 'EntityType.EDGE', detail: '' };
  var m = /EntityType(?:\.|S\d+\$)(VERTEX|EDGE|FACE|BODY)/.exec(dec);
  var t = m ? m[1] : '';
  if (t === 'VERTEX') return { kind: 'VERTEX', kindLabel: 'point', filter: 'EntityType.VERTEX', detail: '' };
  if (t === 'EDGE') return { kind: 'EDGE', kindLabel: 'edge', filter: 'EntityType.EDGE', detail: '' };
  if (t === 'FACE') return { kind: 'FACE', kindLabel: 'face', filter: 'EntityType.FACE', detail: '' };
  if (t === 'BODY') return { kind: 'BODY', kindLabel: 'part', filter: 'EntityType.BODY', detail: '' };
  return { kind: 'ANY', kindLabel: 'point, edge, or face', filter: '', detail: '' };
}
function outsideTies(FX, tables) {
  var all = FX || [];
  var inc = all.filter(function (x) { return x.include && x.f.fn !== 'cabinetJobSettings' && (!x.f.sketchLike || canRedraw(x.f)); });
  var allFids = all.map(function (x) { return x.f.fid; });
  var nameByFid = {};
  all.forEach(function (x) { nameByFid[x.f.fid] = x.f.name; });
  var subOf = {};
  all.forEach(function (x) { (x.f.subs || []).forEach(function walk(sg) { subOf[sg.fid] = x.f.fid; (sg.subs || []).forEach(walk); }); });
  var shapeFx = inc.filter(function (x) { return x.f.fn === 'cabinetShape'; })[0] || null;
  var skipSkFids = {};
  var planFid = null, profFid = null;
  if (shapeFx) {
    var sz = sizeDrivenSketches(inc, shapeFx, tables);
    if (sz) {
      Object.keys(sz).forEach(function (k) {
        if (k === 'sketches' || k === 'planFid' || k === 'profFid') return;
        skipSkFids[k] = true;
        if (!planFid) planFid = k;
      });
      if (sz.sketches) Object.keys(sz.sketches).forEach(function (k) { skipSkFids[k] = true; });
      if (sz.planFid) { skipSkFids[sz.planFid] = true; planFid = sz.planFid; }
      if (sz.profFid) { skipSkFids[sz.profFid] = true; profFid = sz.profFid; }
    }
  }
  function isPlanSketchRef(r) {
    return !!(planFid && r && r.kind === 'inner' && r.refs && r.refs.indexOf(planFid) >= 0);
  }
  function downstreamNames(fid, fromIdx) {
    var out = [];
    for (var j = fromIdx + 1; j < inc.length; j++) {
      var cf = inc[j].f;
      if (cf.sketchLike) continue;
      var hit = false;
      (cf.entries || []).forEach(function (e) {
        var inl = inlineQueries(e.value || '', cf.qdefs);
        if (inl.indexOf(fid) >= 0 || pickText(inl).indexOf(fid) >= 0) hit = true;
      });
      if (hit && out.indexOf(cf.name) < 0) out.push(cf.name);
    }
    return out;
  }
  var ties = [], byKey = {};
  function addTie(rawEl, r, ek, tiedList, required, maxOne, sourceKind) {
    var normKey = rawEl.replace(/\s+/g, '');
    var fromNames = [];
    (r.refs || []).forEach(function (rf) {
      var nm = nameByFid[rf] || rf;
      if (fromNames.indexOf(nm) < 0) fromNames.push(nm);
    });
    var rKey = (r && r.text) ? r.text.replace(/\s+/g, '') : '';
    if (byKey[normKey] || (rKey && byKey[rKey])) {
      normKey = byKey[normKey] ? normKey : rKey;
      var ex = byKey[normKey];
      tiedList.forEach(function (tn) { if (ex.tiedFeatures.indexOf(tn) < 0) ex.tiedFeatures.push(tn); });
      fromNames.forEach(function (fn) { if (ex.fromFeatures.indexOf(fn) < 0) ex.fromFeatures.push(fn); });
      if (required) ex.required = true;
      if (!maxOne) ex.maxOne = false;
      if (ek.detail && !ex.detail) ex.detail = ek.detail;
      return ex;
    }
    var idx = ties.length + 1;
    var capKind = ek.kindLabel.charAt(0).toUpperCase() + ek.kindLabel.slice(1);
    var fromTxt = fromNames.length ? (' from ' + fromNames.join(', ')) : '';
    var isPlanRef = (sourceKind === 'planRef');
    var defLabel = isPlanRef
      ? ((tiedList[0] || 'Feature') + ' - ' + ek.kindLabel + (fromTxt ? ' (' + fromTxt.trim() + ')' : ''))
      : ('Outside ' + ek.kindLabel + ' reference' + (idx > 1 ? (' ' + idx) : '') + (fromTxt ? ' (' + fromTxt.trim() + ')' : ''));
    var t = {
      key: normKey,
      paramName: 'extTie_' + idx,
      kind: ek.kind,
      kindLabel: ek.kindLabel,
      kindTitle: capKind,
      filter: ek.filter,
      detail: ek.detail || '',
      fromFeatures: fromNames,
      tiedFeatures: tiedList.slice(),
      required: !!required,
      maxOne: !!maxOne,
      sourceKind: sourceKind,
      planRef: isPlanRef,
      defaultLabel: defLabel
    };
    ties.push(t);
    byKey[normKey] = t;
    if (r && r.text) { var rk = r.text.replace(/\s+/g, ''); if (rk && !byKey[rk]) byKey[rk] = t; }
    return t;
  }
  inc.forEach(function (fx, fi) {
    var f = fx.f;
    var okFids = inc.slice(0, fi).map(function (y) { return y.f.fid; }).concat([f.fid]);
    inc.slice(0, fi).forEach(function (y) { (y.f.subs || []).forEach(function (sg) { if (sg.callee && !sg.sketchLike) okFids.push(sg.fid); }); });
    if (f.sketchLike) {
      var ds = downstreamNames(f.fid, fi);
      var tied = [f.name].concat(ds);
      (f.subs || []).forEach(function (sg) {
        if (!sg.callee || sg.sketchLike || sg.fn === 'mateConnector') return;
        (sg.entries || []).forEach(function (e) {
          var v = inlineQueries(e.value || '', sg.qdefs), c = classify(v, {});
          if (c.kind !== 'query') return;
          var els = queryElements(c.inl), keep = [], out = [];
          els.forEach(function (el) {
            var r = plainPick(el, okFids, allFids, subOf);
            var pr = (!skipSkFids[f.fid] && isPlanSketchRef(r));
            if (r.kind === 'outside' || pr) out.push({ el: el, r: r, pr: pr }); else keep.push(r);
          });
          out.forEach(function (o) {
            var ek = inferOutsideEntityKind(o.el, sg.fn, e.key, sg.entries);
            addTie(o.el, o.r, ek, tied, !o.pr && !keep.length, true, o.pr ? 'planRef' : 'sketchSub');
          });
        });
        okFids.push(sg.fid);
      });
      if (!skipSkFids[f.fid] && f.sketch && f.sketch.body) {
        var calls = sizeCallsOf(f.sketch.body);
        calls.forEach(function (c) {
          if (c.fn !== 'skConstraint') return;
          var mp = (c.args[2] || '').trim();
          if (!/"external(?:First|Second|Entity1|Entity2)"/.test(mp)) return;
          parseMapEntries(mp.slice(1, -1)).forEach(function (e) {
            if (!/^external(?:First|Second|Entity1|Entity2)$/.test(e.key || '')) return;
            var inl = inlineQueries(e.value || '', f.qdefs);
            queryElements(inl).forEach(function (el) {
              var r = plainPick(el, okFids, allFids, subOf);
              var pr = isPlanSketchRef(r);
              if (r.kind === 'outside' || pr) {
                var ek = inferOutsideEntityKind(el, 'skConstraint', e.key, null);
                addTie(el, r, ek, tied, false, true, pr ? 'planRef' : 'sketchConstraint');
              }
            });
          });
        });
      }
      return;
    }
    if (f.isStd && f.fn !== 'assignVariable') {
      if (!plainCopyable(f).ok) return;
      function scanPlain(g) {
        (g.subs || []).forEach(function (sg) { if (sg.callee && !sg.sketchLike) scanPlain(sg); });
        (g.entries || []).forEach(function (e) {
          var v = inlineQueries(e.value || '', g.qdefs), c = classify(v, {});
          if (c.kind !== 'query') return;
          var els = queryElements(c.inl), keep = [], out = [];
          els.forEach(function (el) {
            var r = plainPick(el, okFids, allFids, subOf);
            var pr = isPlanSketchRef(r);
            if (r.kind === 'outside' || pr) out.push({ el: el, r: r, pr: pr }); else keep.push(r);
          });
          out.forEach(function (o) {
            var ek = inferOutsideEntityKind(o.el, g.fn, e.key, g.entries);
            var isSingle = (g.fn === 'cPoint' || /^(limitQuery|startBoundEntity|endBoundEntity|upToEntity)$/.test(e.key || ''));
            addTie(o.el, o.r, ek, [f.name], !o.pr && !keep.length, isSingle, o.pr ? 'planRef' : 'plain');
          });
        });
      }
      scanPlain(f);
      return;
    }
    if (f.isCustom) {
      (f.subs || []).forEach(function (sg) {
        if (!sg.callee || sg.sketchLike) return;
        (sg.entries || []).forEach(function (e) {
          var v = inlineQueries(e.value || '', sg.qdefs), c = classify(v, {});
          if (c.kind !== 'query') return;
          var els = queryElements(c.inl), keep = [], out = [];
          els.forEach(function (el) {
            var r = plainPick(el, okFids, allFids, subOf);
            var pr = (f.fn !== 'cabinetShape' && isPlanSketchRef(r));
            if (r.kind === 'outside' || pr) out.push({ el: el, r: r, pr: pr }); else keep.push(r);
          });
          out.forEach(function (o) {
            var ek = inferOutsideEntityKind(o.el, sg.fn, e.key, sg.entries);
            addTie(o.el, o.r, ek, [f.name], !o.pr && !keep.length, sg.fn === 'cPoint', o.pr ? 'planRef' : 'customSub');
          });
        });
      });
      if (f.fn !== 'cabinetShape') {
        (f.entries || []).forEach(function (e) {
          var v = inlineQueries(e.value || '', f.qdefs), c = classify(v, {});
          if (c.kind !== 'query') return;
          var els = queryElements(c.inl);
          els.forEach(function (el) {
            var r = plainPick(el, okFids, allFids, subOf);
            if (isPlanSketchRef(r)) {
              var ek = inferOutsideEntityKind(el, f.fn, e.key, f.entries);
              addTie(el, r, ek, [f.name], false, false, 'planRef');
            }
          });
        });
      }
    }
  });
  return { ties: ties, byKey: byKey };
}

function generate(opts) {
  // opts: { name, version, imports:[{ns,path,version,raw}], features:[{f, rows, include}], tables }
  var notes = [];
  var tables = opts.tables || { enums: {}, filters: {} };
  var presetName = opts.name || 'Preset';
  var fnName = camel(presetName);
  var Pn = pascal(presetName);
  // a ticked sketch is drawn again from the code on a plane picked in the new model (round 53). A sketch the code gives no drawing
  // for is skipped with a note (the tools that used it get selection boxes for a similar sketch instead).
  // round 54k_e: Job Settings is NEVER copied into a preset: the cabinet always uses the Job Settings (and rooms) of the Part Studio it is put in
  var legacy = !!opts.legacy; // round 54k_e: opts.legacy keeps the older behaviour (Job Settings copied, empty plane box stops) for the older offline tests only
  // round 54k_h (Eli t1044u): Cabinet Shape was made from a plan sketch + side-profile sketch, but those sketches were unticked. The preset then had
  // raw tool boxes (plan face, ends, finished ends, a profiles list, Face Frame faces) and stopped with "pick it first". Instead the two sketches stay
  // inside the preset (so your own sketch can be matched to them) and the first box "Use saved sketches" starts as No: you pick your own plan
  // outline and side profile, and the ends / finished ends / profile lines / Face Frame faces are worked out from them.
  var forcedSk = [];
  if (!legacy) {
    var shp0 = opts.features.filter(function (x) { return x.include && x.f.fn === 'cabinetShape'; })[0];
    if (shp0 && shapeFromOf(shp0.rows) === 'TOP') {
      var shpAt = opts.features.indexOf(shp0);
      var rt0 = function (k) { var r = shp0.rows.filter(function (r2) { return r2.key === k; })[0]; return r ? (r.text ? inlineQueries(r.text, shp0.f.qdefs) : '') + ' ' + (r.els || []).map(pickText).join(' ') : ''; };
      var txt0 = rt0('plan') + ' ' + rt0('profiles');
      opts.features.forEach(function (y, iy) {
        if (y.include || iy >= shpAt || !y.f.sketchLike || !canRedraw(y.f)) return;
        if (txt0.indexOf(y.f.fid) >= 0) forcedSk.push(y);
      });
    }
  }
  var inc = opts.features.filter(function (x) { return (x.include || forcedSk.indexOf(x) >= 0) && (legacy || x.f.fn !== 'cabinetJobSettings') && (!x.f.sketchLike || canRedraw(x.f)); });
  if (forcedSk.length) notes.push('You did not tick ' + forcedSk.map(function (x) { return x.f.name; }).join(' and ') + ', but Cabinet Shape was built from ' + (forcedSk.length > 1 ? 'them' : 'it') + '. ' + (forcedSk.length > 1 ? 'They are' : 'It is') + ' kept inside the preset so YOUR sketches can be matched to ' + (forcedSk.length > 1 ? 'them' : 'it') + ': the first box "Use saved sketches" starts as No. Then you only pick your own plan outline and your own side profile (and the room marker only if no room has the same name); the ends, finished ends, profile lines and Face Frame faces are worked out from your two sketches.');
  var guards = [], needFront = false, needAuto = false, needMove = false, needJob = false, needOpenEdge = false, needFaces = false, needMcPlane = false, needSketchFace = false, needSketchEdge = false, needMirrorOrigin = false, needSplitRef = false, planeVarByText = {}, sketchPlaneParamOf = {};
  var shapeFx = null;
  opts.features.forEach(function (x) {
    if (x.include && x.f.sketchLike && !canRedraw(x.f)) notes.push('"' + x.f.name + '" is a sketch the code gives no drawing for, so it is not redrawn. The tools that used it ask you to pick the lines / region of a similar sketch in the new model.');
  });
  var includedFids = inc.map(function (x) { return x.f.fid; });
  // round 55plain: a ticked tool's own sub-features are made again with it, so a pick of one is a pick made inside the preset
  if (!legacy) inc.forEach(function (x) { if (x.f.isCustom || x.f.sketchLike) (x.f.subs || []).forEach(function (sg) { if (sg.callee && !sg.sketchLike && !(x.f.sketchLike && sg.fn === 'mateConnector')) includedFids.push(sg.fid); }); });
  var allFids = opts.features.map(function (x) { return x.f.fid; });
  inc.forEach(function (x) { if (!shapeFx && x.f.fn === 'cabinetShape') shapeFx = x; });
  // round 54: Job Settings in the preset (ticked by default) brings the room; Cabinet Shape builds only with a room, and a room plate picked in
  // the old model does not carry over, so a Shape with no room typed gets the room name from the pasted Job Settings (when it lists one)
  var roomNames = [], hasJob = false, roomsByFid = {};
  opts.features.forEach(function (x) {
    if (x.f.fn !== 'cabinetJobSettings') return;
    hasJob = true;
    roomsByFid[x.f.fid] = [];
    x.rows.forEach(function (r) { if (r.key !== 'rooms') return; var m, re = /"roomName"\s*:\s*"((?:[^"\\]|\\.)*)"/g; while ((m = re.exec(r.text)) !== null) { roomNames.push(m[1]); roomsByFid[x.f.fid].push(m[1]); } });
  });
  generate._roomsByFid = roomsByFid;
  var roomBoxName = null, needRoom = false;
  generate._rooms = roomNames;
  if (legacy && shapeFx && !hasJob) notes.push('Job Settings is not in this preset. Cabinet Shape builds only when the Part Studio you insert it into already has Job Settings (with a room) above it. Tick Job Settings to put it in the preset.');
  if (hasJob && !legacy) notes.push('Job Settings is not copied into the preset (never is). The cabinet uses the Job Settings of the Part Studio the preset is put in; add Job Settings there first.');
  var params = [], paramsSaved = [], paramsCustom = [], hiddenSaved = [], hiddenCustom = [], enumDecls = {}, convFns = {}, body = [], pcount = 0, usedNs = {}, neededCalls = [];
  var plainUsed = false, plainCopied = [], plainLeftOut = []; // round 55plain
  // round 54k_e: "Use saved sketches" toggle. Planes are in the yes branch; plan outline / front line / own side profile / obstacle in the no branch.
  // round 54k: the plan sketch and the side profile sketch Cabinet Shape builds from (a plan from the top only)
  var varBox = {}, sizeVarFns = {}, savedVarsRef = {}, varTypeIsLength = {}, savedByFid = {};
  // round 55vars: a Variable named like a size (Height ...) drives that size only when its saved value IS the size the sketch is drawn at (a Variable the
  // sketch's dimensions do not read, set to another number, is just a variable: it keeps its own value and the sketch its drawn size)
  function sizeBound(f, low) {
    var v = savedByFid[f.fid], hit = false;
    if (!sizePlan || v === undefined || v === null) return true; // no saved number to compare: as before (the Variable follows its size)
    sizePlan.groups.forEach(function (g) { var k = g.names.indexOf(low); if (k >= 0 && Math.abs(g.base[k] - v) < 1e-6) hit = true; });
    return hit;
  }
  var needPlace = false, profFreeVar = null, needUserSizes = false, sizesIdx = -1, sizeOver = {}, szPlanX = null, szProfX = null, sizePlan = null, profBoxOf = {}, planBoxName = null, needProfile = false, needMcMoved = false, needExtend = false, needSuppMode = false;
  var profMcInfo = null, profRedrawn = {}, needFollow = false; // round 54k_b
  if (shapeFx && shapeFromOf(shapeFx.rows) === 'TOP') {
    var szIdx = inc.indexOf(shapeFx), rowText = function (k) { var r = shapeFx.rows.filter(function (r2) { return r2.key === k; })[0]; return r ? (r.text ? inlineQueries(r.text, shapeFx.f.qdefs) : '') + ' ' + (r.els || []).map(pickText).join(' ') : ''; };
    inc.forEach(function (y, iy) {
      if (iy >= szIdx || !y.f.sketchLike) return;
      if (!szPlanX && rowText('plan').indexOf(y.f.fid) >= 0) szPlanX = y;
    });
    inc.forEach(function (y, iy) {
      if (iy >= szIdx || !y.f.sketchLike || y === szPlanX) return;
      if (!szProfX && rowText('profiles').indexOf(y.f.fid) >= 0) szProfX = y;
    });
    if (szPlanX) planBoxName = 'p' + (szIdx + 1) + '_planBox';
    if (szProfX) profBoxOf[szProfX.f.fid] = 'p' + (inc.indexOf(szProfX) + 1) + '_profileBox';
    if (opts.sizeVars !== false && szPlanX) {
      sizePlan = planSizeVars(szPlanX, szProfX);
      sizePlan.notes.forEach(function (n) { notes.push(n); });
      if (!sizePlan.groups.length) sizePlan = null;
    }
  }
  if (sizePlan) {
    var cabNm = '';
    shapeFx.rows.forEach(function (r) { if (r.key === 'cabinetName' && r.text) { var mm = /^"((?:[^"\\]|\\.)*)"$/.exec(r.text.trim()); if (mm) cabNm = mm[1]; } });
    var fromCab = camel(cabNm) || '';
    var fromPreset = camel(presetName.replace(/^\s*preset\s*-?\s*/i, '')) || '';
    var pfx = fromCab || fromPreset || 'cab';
    // a copied cabinet may still be named Steps even when this preset is a new cabinet
    if (fromCab && fromPreset && /^steps$/i.test(fromCab) && !/steps/i.test(fromPreset)) pfx = fromPreset;
    if (!/^[A-Za-z]/.test(pfx)) pfx = 'cab' + pfx;
    pfx = pfx.replace(/[^A-Za-z0-9_]/g, '') + '_';
    params.push('annotation { "Name" : ' + jsq('Size variables - names start with (' + pfx + ' reads #' + pfx + 'width, #' + pfx + 'height ...; give each cabinet its own)') + ', "Default" : ' + jsq(pfx) + ' }', 'definition.sizePrefix is string;');
    pcount++;
    // round 55vars: sizes in between that follow a variable (Steps: the two middle levels follow Height and MidHeight) -> how, in the sizes call
    var sizeNameSet = {}, depVars = {}, savedVars = {}, varsFns = {};
    sizeVarFns = varsFns; savedVarsRef = savedVars;
    sizePlan.groups.forEach(function (g) { g.names.forEach(function (n) { sizeNameSet[n] = true; }); (g.dep || []).forEach(function (ts) { ts.forEach(function (t) { depVars[t[0]] = true; }); }); });
    opts.features.forEach(function (y) { if (y.f.fn === 'assignVariable' && y.f.varName) { var ex = varExprOf(y.f), vv = ex === null ? null : vsEval(ex, savedVars); if (vv !== null) savedVars[y.f.varName] = vv; else delete savedVars[y.f.varName]; savedByFid[y.f.fid] = vv; varTypeIsLength[y.f.varName] = varIsLength(y.f); } });
    function varFeature(n) { var hit = null; opts.features.forEach(function (y) { if (y.f.fn === 'assignVariable' && y.f.varName === n && !y.f.suppressed) hit = y.f; }); return hit; }
    function resolveVar(n, depth) {
      if (sizeNameSet[n.toLowerCase()]) return 'out[' + jsq(n.toLowerCase()) + ']';
      var vf = varFeature(n), ex = vf ? varExprOf(vf) : null;
      if (ex === null) return null;
      if (/^-?[\d.]+\s*(in|inch|mm|cm|ft|foot|yd|deg|degree|rad|m)?$/.test(ex.trim())) return savedVars[n] === undefined ? null : '__VAR_' + n + '__';
      return (depth || 0) < 4 ? vsToFs(ex, function (m) { return resolveVar(m, (depth || 0) + 1); }) : null;
    }
    Object.keys(depVars).forEach(function (n) {
      if (sizeNameSet[n.toLowerCase()]) return;
      var t = resolveVar(n, 0);
      if (t === null) { notes.push('Size variables: the in-between sizes that follow the variable ' + n + ' could not be tied to it here; they move in proportion with the overall size.'); sizePlan.groups.forEach(function (g) { if (g.dep) { g.dep = g.dep.map(function (ts) { return ts.filter(function (x) { return x[0] !== n; }); }); } }); return; }
      varsFns[n] = t;
    });
    var depOn = sizePlan.groups.some(function (g) { return g.dep; });
    if (depOn) {
      var follow = [];
      sizePlan.groups.forEach(function (g) { (g.dep || []).forEach(function (ts, i) { if (ts.length) follow.push(pfx + g.names[i] + ' (' + trim6(g.base[i] / 0.0254) + ' in) moves by ' + ts.map(function (t) { return trim6(t[1]) + ' x the change in ' + t[0]; }).join(' and ')); }); });
      notes.push('Sizes in between follow the variables the way the Part Studio\'s sketch dimensions do: ' + follow.join('; ') + '. Change a Variable box (or a ' + pfx + 'name variable for one size) and these move with it; a ' + pfx + 'name variable set for one of them wins.');
    }
    var grp = sizePlan.groups.map(function (g) { return '{ "names" : [' + g.names.map(jsq).join(', ') + '], "base" : [' + g.base.map(lenText).join(', ') + ']' + (g.dep ? ', "dep" : [' + g.dep.map(function (ts) { return '[' + ts.map(function (t) { return '[' + jsq(t[0]) + ', ' + jsq(t[0].toLowerCase()) + ', ' + trim6(t[1]) + ', ' + lenText(t[2]) + ']'; }).join(', ') + ']'; }).join(', ') + ']' : '') + ' }'; });
      var profAngleRules = [], handledSzDimKeys = {};
      if (!legacy && szProfX && sizePlan && sizePlan.sketches[szProfX.f.fid]) {
        var prSk = sizePlan.sketches[szProfX.f.fid];
        var prSkBody = (szProfX.f.sketch && szProfX.f.sketch.body) || '';
        var prDimRowsAll = sketchDimRows(szProfX.f);
        var prUserRows = (szProfX.rows || []).filter(function (r) { return r.isSketchDim; });
        var profDims = prDimRowsAll.filter(function (r) { return r.dimType !== 'ANGLE'; }).map(function (r) { var q = (r.cls && r.cls.q) || quantityOf(r.text || r.raw || ''); return q && typeof q.num === 'number' ? q.num : null; }).filter(function (v) { return v != null && isFinite(v); });
        var dimM = prSkBody.match(/\/\/\s*preset-sketch-dims\s+(\[[^\n]+\])/);
        if (dimM) { try { JSON.parse(dimM[1]).forEach(function (ex) { var q = quantityOf(String(ex).replace(/\bin\b/, '* inch').replace(/\bmm\b/, '* millimeter').replace(/\bm\b/, '* meter')); if (q && typeof q.num === 'number' && isFinite(q.num)) profDims.push(q.num); }); } catch (e) {} }
        var hasDimNear = function (inVal) { return profDims.some(function (dv) { return Math.abs(dv - inVal) < 0.02; }); };
        var userLabelNear = function (inVal) {
          for (var ui = 0; ui < prUserRows.length; ui++) {
            var ur = prUserRows[ui];
            if (!ur.expose || ur.dimType === 'ANGLE') continue;
            var uq = (ur.cls && ur.cls.q) || quantityOf(ur.text || '');
            if (uq && typeof uq.num === 'number' && Math.abs(uq.num - inVal) < 0.02 && !handledSzDimKeys[ur.key]) {
              handledSzDimKeys[ur.key] = true;
              return ur.label;
            }
          }
          return null;
        };
        // Dec 22, 2026 (Eli, Steps - 3): if an exposed Variable feature (assignVariable) already carries this profile length
        // (e.g. Step_Cab_Height = 33 in, Step_Height = 14 in), wire presetSizes directly to that variable's UI box instead of
        // emitting a duplicate profDim_* box that shadows the variable.
        var claimedVarKeys = {};
        // Dec 23, 2026: profile sizes whose sketch dimension is a plain variable reference (#Dinette_Height) and whose variable has no box:
        // no Side profile box; the size follows the variable at run time (filled in below).
        var profVarFollow = [];
        var exposedLengthVarNear = function (inVal) {
          for (var vi = 0; vi < inc.length; vi++) {
            var y = inc[vi];
            if (!y || !y.f || y.f.fn !== 'assignVariable' || y.f.suppressed) continue;
            var vr = (y.rows || []).filter(function (r) { return r.key === 'lengthValue' && r.expose; })[0];
            if (!vr) continue;
            var pKey = 'p' + (vi + 1) + '_lengthValue';
            if (claimedVarKeys[pKey]) continue;
            var vq = (vr.cls && vr.cls.q) || quantityOf(vr.text || vr.raw || '');
            if (vq && typeof vq.num === 'number' && Math.abs(vq.num - inVal) < 0.02) {
              claimedVarKeys[pKey] = true;
              return 'definition.' + pKey;
            }
          }
          return null;
        };
        var addProfDim = function (nm, valM, label) {
          if (!nm || nm === 'width' || nm === 'depth' || sizeOver[nm]) return;
          var inVal = Math.round((valM / 0.0254) * 10000) / 10000;
          if (profFormulaOf[nm] !== undefined) {
            profVarFollow.push({ name: nm, expr: profFormulaOf[nm].expr, rawExpr: profFormulaOf[nm].rawExpr, order: profFormulaOf[nm].order });
            return;
          }
          var dvn = profVarOf[nm];
          if (dvn !== undefined) {
            var dbox = exposedBoxOfVar(dvn);
            if (dbox) {
              // the variable is a box of the preset: the size follows that box (as the Steps - 3 wiring does)
              sizeOver[nm] = dbox;
              notes.push('Side profile: the "' + nm + '" size is the dimension #' + dvn + ' in the Part Studio, so it follows the ' + dvn + ' box (no separate Side profile box).');
              return;
            }
            var dvf = null;
            opts.features.forEach(function (y) { if (y && y.f && y.f.fn === 'assignVariable' && y.f.varName === dvn && !y.f.suppressed && y.include !== false) dvf = y.f; });
            if (dvf && varIsLength(dvf)) {
              profVarFollow.push({ name: nm, vn: dvn, fid: dvf.fid });
              return;
            }
          }
          var varRef = exposedLengthVarNear(inVal);
          if (varRef) {
            sizeOver[nm] = varRef;
            return;
          }
          var pKey = 'profDim_' + nm;
          var customLab = userLabelNear(inVal);
          params.push('annotation { "Name" : ' + jsq(customLab || label) + ' }', 'isLength(definition.' + pKey + ', { (inch) : [0, ' + inVal + ', 1000] } as LengthBoundSpec);');
          sizeOver[nm] = 'definition.' + pKey;
          pcount++;
        };
        var axR = prSk.ax, ayH = prSk.ay;
        // Dec 23, 2026 (Dinette): a side-profile dimension written as one variable, "#Dinette_Height", makes that profile size follow the
        // variable. Which size: the level the dimension measures from level 0 (a LENGTH on a line from level 0, or a DISTANCE from level 0).
        var profVarOf = {}, profFormulaOf = {}, profFormulaSegs = [];
        (function () {
          var linesV = {};
          (prSk.ents || []).forEach(function (en) { if (en.fn === 'skLineSegment' && en.id && en.pts && en.pts.start && en.pts.end) linesV[en.id] = en; });
          var lvlOn = function (ax, coord) { if (!ax) return -1; var v = (coord - ax.anchor) * ax.sign; for (var k = 0; k < ax.d.length; k++) if (Math.abs(v - ax.d[k]) < 1e-5) return k; return -1; };
          var refInfo = function (ref) {
            var m = /^"((?:[^"\\]|\\.)*)"$/.exec(String(ref || '').trim());
            if (!m) return null;
            var r = m[1], mm = /^(.*)\.(start|end)$/.exec(r), en = linesV[mm ? mm[1] : r];
            if (!en) return null;
            return { en: en, p: mm ? (mm[2] === 'start' ? en.pts.start : en.pts.end) : null };
          };
          var isHh = function (en) { return Math.abs(en.pts.start[1] - en.pts.end[1]) < 1e-6 && Math.abs(en.pts.start[0] - en.pts.end[0]) > 1e-6; };
          var isVv = function (en) { return Math.abs(en.pts.start[0] - en.pts.end[0]) < 1e-6 && Math.abs(en.pts.start[1] - en.pts.end[1]) > 1e-6; };
          var lvlOfRef = function (rf, axis) {
            if (!rf) return -1;
            if (rf.p) return axis === 'y' ? lvlOn(ayH, rf.p[1]) : lvlOn(axR, rf.p[0]);
            if (axis === 'y' && isHh(rf.en)) return lvlOn(ayH, rf.en.pts.start[1]);
            if (axis === 'x' && isVv(rf.en)) return lvlOn(axR, rf.en.pts.start[0]);
            return -1;
          };
          sizeCallsOf(prSkBody).forEach(function (c) {
            if (c.fn !== 'skConstraint') return;
            var mp = c.args[2] || '', ty = /ConstraintType\.([A-Z_]+)/.exec(mp);
            if (!ty || (ty[1] !== 'LENGTH' && ty[1] !== 'DISTANCE')) return;
            var txt = entryOf(mp, 'length');
            if (txt === null) return;
            var dvInfo = dimValueOf(txt);
            var ex = String(dvInfo.expr || '').replace(/\s+/g, '');
            while (ex.length > 2 && ex.charAt(0) === '(' && ex.charAt(ex.length - 1) === ')') ex = ex.slice(1, -1);
            var vm = /^#([A-Za-z_]\w*)$/.exec(ex);
            var isFormulaDim = !vm && /lookup\('[A-Za-z_]\w*'\)/.test(dvInfo.inner || '');
            if (!vm && !isFormulaDim) return;
            var r1 = refInfo(entryOf(mp, 'localFirst') || ''), r2 = refInfo(entryOf(mp, 'localSecond') || ''), seg = null;
            if (ty[1] === 'LENGTH') {
              if (!r1 || r1.p) return;
              if (isVv(r1.en)) { var a1 = lvlOn(ayH, r1.en.pts.start[1]), b1 = lvlOn(ayH, r1.en.pts.end[1]); if (a1 >= 0 && b1 >= 0 && a1 !== b1) seg = { axis: 'y', a: Math.min(a1, b1), b: Math.max(a1, b1) }; }
              else if (isHh(r1.en)) { var a2 = lvlOn(axR, r1.en.pts.start[0]), b2 = lvlOn(axR, r1.en.pts.end[0]); if (a2 >= 0 && b2 >= 0 && a2 !== b2) seg = { axis: 'x', a: Math.min(a2, b2), b: Math.max(a2, b2) }; }
            } else {
              ['y', 'x'].some(function (axis) {
                var la = lvlOfRef(r1, axis), lb = lvlOfRef(r2, axis);
                if (la < 0 && lb < 0) return false;
                if (la < 0 && /external/.test(mp)) la = 0;
                if (lb < 0 && /external/.test(mp)) lb = 0;
                if (la < 0 || lb < 0 || la === lb) return false;
                seg = { axis: axis, a: Math.min(la, lb), b: Math.max(la, lb) };
                return true;
              });
            }
            if (!seg) return;
            var axN = seg.axis === 'y' ? ayH : axR;
            if (!axN || !axN.names || !axN.names[seg.b]) return;
            if (vm && seg.a === 0) {
              if (profVarOf[axN.names[seg.b]] === undefined) profVarOf[axN.names[seg.b]] = vm[1];
            } else if (isFormulaDim) {
              var fsEx = String(dvInfo.inner || '').replace(/lookup\('([A-Za-z_]\w*)'\)/g, 'getVariable(context, "$1")');
              profFormulaSegs.push({ axis: seg.axis, a: seg.a, b: seg.b, axN: axN, expr: fsEx, rawExpr: dvInfo.expr || ex });
            }
          });
          profFormulaSegs.sort(function (u, v) { return u.a - v.a || u.b - v.b; });
          profFormulaSegs.forEach(function (fs) {
            var bn = fs.axN.names[fs.b];
            if (!bn || profFormulaOf[bn] !== undefined) return;
            var fullExpr = fs.a === 0 ? '(' + fs.expr + ')' : 'presetSizes[' + jsq(fs.axN.names[fs.a]) + '] + (' + fs.expr + ')';
            profFormulaOf[bn] = { expr: fullExpr, rawExpr: fs.rawExpr, order: fs.a * 100 + fs.b };
          });
        })();
        // the preset box of that variable, when the variable is Adjustable in the preset (null: no box)
        var exposedBoxOfVar = function (vn) {
          for (var vi = 0; vi < inc.length; vi++) {
            var y = inc[vi];
            if (!y || !y.f || y.f.fn !== 'assignVariable' || y.f.suppressed || y.f.varName !== vn) continue;
            var vr = (y.rows || []).filter(function (r) { return r.key === y.f.varValueKey && r.expose; })[0];
            if (vr && y.include !== false) return 'definition.p' + (vi + 1) + '_' + y.f.varValueKey;
          }
          return null;
        };
        // Dec 21, 2026 (Steps - 3): when the profile has a step-to-step dimension or EQUAL ties between segments, the dialog gets only the
        // dimensions that are in the sketch; the levels those work out (floor-up heights nobody dimensioned) are computed below.
        var segPlan = profileSegmentPlan(prSk, prSkBody), segRules = [], segDerived = {};
        if (segPlan) {
          var dimExpr = {}, segCount = 0;
          var boxOfLevel = {};
          segPlan.boxes.forEach(function (b) { if (b.axis === 'y' && b.name && b.level) boxOfLevel[b.name] = true; });
          // a level worked out only from one dimension (the notch height = the notch dimension) gets that dimension's box
          segPlan.derived.forEach(function (dv) {
            if (dv.axis !== 'y' || !dv.ex || dv.ex.t.length !== 1 || Math.abs(dv.ex.t[0][1] - 1) > 1e-9) return;
            var dk = segPlan.vars[dv.ex.t[0][0]];
            var dm = segPlan.dims[+dk.slice(1)];
            if (dm && dm.seg.a === 0 && dm.seg.axis === 'x') boxOfLevel[dv.name] = dk;
          });
          if (ayH && ayH.names) {
            for (var hi2 = ayH.names.length - 1; hi2 >= 1; hi2--) {
              var hn2 = ayH.names[hi2];
              var bx = segPlan.boxes.filter(function (b) { return b.axis === 'y' && b.name === hn2; })[0];
              var isDerived = segPlan.derived.some(function (dv) { return dv.axis === 'y' && dv.name === hn2; });
              if (boxOfLevel[hn2] || !isDerived || (bx && bx.old)) addProfDim(hn2, ayH.d[hi2], hn2 === 'height' ? 'Side profile height' : 'Side profile height ' + hi2);
              if (isDerived && !boxOfLevel[hn2]) segDerived[hn2] = true;
            }
          }
          segPlan.dims.forEach(function (dm, di) {
            var dk = 'D' + di;
            if (dm.seg.a === 0 && dm.seg.axis === 'y') { dimExpr[dk] = 'presetSizes[' + jsq(ayH.names[dm.seg.b]) + ']'; return; }
            var lvl = Object.keys(boxOfLevel).filter(function (n) { return boxOfLevel[n] === dk; })[0];
            if (lvl && sizeOver[lvl]) { dimExpr[dk] = sizeOver[lvl]; return; }
            if (dm.seg.a === 0 && dm.seg.axis === 'x' && !lvl) { dimExpr[dk] = lenText(axR.d[dm.seg.b] - axR.d[dm.seg.a]); return; }
            segCount++;
            var pk = 'profDim_step' + segCount;
            var inVal = Math.round((dm.inVal) * 10000) / 10000;
            var customLab = userLabelNear(inVal);
            params.push('annotation { "Name" : ' + jsq(customLab || (segCount > 1 ? 'Middle step height ' + segCount : 'Middle step height')) + ' }', 'isLength(definition.' + pk + ', { (inch) : [0, ' + inVal + ', 1000] } as LengthBoundSpec);');
            pcount++;
            dimExpr[dk] = 'definition.' + pk;
          });
          var term = function (vi, coef) {
            var nm = segPlan.vars[vi], e;
            if (/^D\d+$/.test(nm)) e = dimExpr[nm];
            else if (nm.indexOf('y:') === 0) e = 'presetSizes[' + jsq(nm.slice(2)) + ']';
            else e = 'presetSizes[' + jsq(nm.slice(2)) + ']';
            if (Math.abs(coef - 1) < 1e-9) return e;
            if (Math.abs(coef + 1) < 1e-9) return '-' + e;
            if (Math.abs(coef - 0.5) < 1e-9) return e + ' / 2';
            if (Math.abs(coef + 0.5) < 1e-9) return '-' + e + ' / 2';
            return trim6(coef) + ' * ' + e;
          };
          segPlan.derived.forEach(function (dv) {
            if (!dv.ex) return;
            var parts = [];
            dv.ex.t.forEach(function (p) {
              var tx = term(p[0], p[1]);
              if (!parts.length) parts.push(tx);
              else if (tx.charAt(0) === '-') parts.push('- ' + tx.slice(1));
              else parts.push('+ ' + tx);
            });
            if (!parts.length) return;
            var expr = parts.join(' ');
            if (boxOfLevel[dv.name] && dv.axis === 'y' && sizeOver[dv.name]) expr = sizeOver[dv.name];
            segRules.push({ name: dv.name, expr: expr });
          });
          // the notch run is itself dimensioned (level from 0) but gets no box of its own; it is tied by EQUAL to the notch height, so it follows that box
          segPlan.boxes.forEach(function (b) {
            if (b.axis !== 'x' || !b.name || !b.level || !b.dim || sizeOver[b.name]) return;
            var dk = 'D' + segPlan.dims.indexOf(b.dim);
            var lvl = Object.keys(boxOfLevel).filter(function (n) { return boxOfLevel[n] === dk; })[0];
            if (lvl && sizeOver[lvl]) segRules.push({ name: b.name, expr: 'presetSizes[' + jsq(lvl) + ']' });
          });
          // a run tied by EQUAL to a height segment (the notch run = the notch height) follows that height
          segPlan.derived.forEach(function (dv) {
            if (dv.axis !== 'x' || !dv.ex || dv.ex.t.length !== 1) return;
            var dk = segPlan.vars[dv.ex.t[0][0]];
            if (!/^D\d+$/.test(dk) || Math.abs(dv.ex.t[0][1] - 1) > 1e-9) return;
            var lvl = Object.keys(boxOfLevel).filter(function (n) { return boxOfLevel[n] === dk; })[0];
            if (lvl && sizeOver[lvl] && !sizeOver[dv.name]) segRules.push({ name: dv.name, expr: 'presetSizes[' + jsq(lvl) + ']' });
          });
        } else if (ayH && ayH.names) {
          for (var hi = ayH.names.length - 1; hi >= 1; hi--) {
            var hn = ayH.names[hi];
            addProfDim(hn, ayH.d[hi], hn === 'height' ? 'Side profile height' : 'Side profile height ' + hi);
          }
        }
        if (axR && axR.names) {
          for (var ri = 1; ri < axR.names.length; ri++) {
            var rn = axR.names[ri], rvIn = axR.d[ri] / 0.0254;
            // Step Wall fix (Dec 18, 2026): a run / the profile span gets a box only when a dimension really measures THAT run
            // (a horizontal length on the line between the anchor side and that run, or a horizontal distance to it) - not just because
            // some other dimension (the notch, tied by EQUAL) has the same number. A span tied to the plan follows the plan: no box.
            var measured = runMeasuredByDim(prSk, prSkBody, ri);
            if (rn === 'profileWidth') { if (!prSk.tiedToPlan && measured) addProfDim(rn, axR.d[ri], 'Side profile width'); }
            else if (measured) addProfDim(rn, axR.d[ri], 'Side profile run ' + ri);
          }
        }
        // Side-profile ANGLE constraints: tie the angled line's free run to the angle so the angle stays true when plan depth or heights change
        var angSpecs = [];
        sizeCallsOf(prSkBody).forEach(function (c) {
          if (c.fn !== 'skConstraint') return;
          var mp = c.args[2] || '', ty = /ConstraintType\.([A-Z_]+)/.exec(mp), idm = /^"((?:[^"\\]|\\.)*)"$/.exec(c.args[1] || '');
          if (!ty || ty[1] !== 'ANGLE' || !idm) return;
          var txt = entryOf(mp, 'angle');
          if (txt === null) return;
          var dv = dimValueOf(txt), cls = classify(dv.inner, {});
          if (cls.kind !== 'angle' || !cls.q || !isFinite(cls.q.num)) return;
          var l1 = /^\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(entryOf(mp, 'localFirst') || '');
          var l2 = /^\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(entryOf(mp, 'localSecond') || '');
          if (l1 && l2) angSpecs.push({ id: idm[1], localFirst: l1[1], localSecond: l2[1], deg: cls.q.num });
        });
        var angM = prSkBody.match(/\/\/\s*preset-sketch-angles\s+(\[[^\n]+\])/);
        if (angM) {
          try {
            JSON.parse(angM[1]).forEach(function (a) {
              if (a && a.localFirst && a.localSecond && isFinite(a.deg) && !angSpecs.some(function (x) { return x.id === a.id; })) {
                angSpecs.push({ id: a.id || ('ang_' + angSpecs.length), localFirst: a.localFirst, localSecond: a.localSecond, deg: Number(a.deg) });
              }
            });
          } catch (e) {}
        }
        if (angSpecs.length && axR && ayH) {
          var lineById = {};
          prSk.ents.forEach(function (en) { if (en.fn === 'skLineSegment' && en.id && en.pts && en.pts.start && en.pts.end) lineById[en.id] = en; });
          var gridIdx = function (ax, coord) {
            var v = (coord - ax.anchor) * ax.sign;
            for (var k = 0; k < ax.d.length; k++) if (Math.abs(v - ax.d[k]) < 1e-4) return k;
            return -1;
          };
          var angCount = 0;
          angSpecs.forEach(function (as) {
            if (!(as.deg > 0.5 && as.deg < 179.5) || Math.abs(as.deg - 90) < 0.5) return;
            var e1 = lineById[as.localFirst], e2 = lineById[as.localSecond];
            if (!e1 || !e2) return;
            var isDiag = function (en) { return Math.abs(en.pts.start[0] - en.pts.end[0]) > 1e-4 && Math.abs(en.pts.start[1] - en.pts.end[1]) > 1e-4; };
            var diag = isDiag(e1) && !isDiag(e2) ? e1 : (isDiag(e2) && !isDiag(e1) ? e2 : null);
            if (!diag) return;
            var i1 = gridIdx(axR, diag.pts.start[0]), j1 = gridIdx(ayH, diag.pts.start[1]);
            var i2 = gridIdx(axR, diag.pts.end[0]), j2 = gridIdx(ayH, diag.pts.end[1]);
            if (i1 < 0 || i2 < 0 || j1 < 0 || j2 < 0 || i1 === i2 || j1 === j2) return;
            var isFreeX = function (idx) {
              var nm = axR.names[idx];
              return !!(nm && nm !== 'width' && nm !== 'depth' && nm !== 'profileWidth' && !sizeOver[nm]);
            };
            var freeI = isFreeX(i1) && !isFreeX(i2) ? i1 : (isFreeX(i2) && !isFreeX(i1) ? i2 : -1);
            if (freeI < 0) return;
            var otherI = freeI === i1 ? i2 : i1;
            var dx0 = Math.abs(axR.d[i1] - axR.d[i2]), dy0 = Math.abs(ayH.d[j1] - ayH.d[j2]);
            var rad = as.deg * Math.PI / 180, t0 = Math.tan(rad), t180 = Math.tan(Math.PI - rad);
            var mode = null;
            if (Math.abs(t0) > 1e-6 && Math.abs(dy0 / t0 - dx0) < 2e-4) mode = 'div';
            else if (Math.abs(t180) > 1e-6 && Math.abs(dy0 / t180 - dx0) < 2e-4) mode = 'div180';
            else if (Math.abs(dy0 * t0 - dx0) < 2e-4) mode = 'mul';
            else if (Math.abs(dy0 * t180 - dx0) < 2e-4) mode = 'mul180';
            if (!mode) return;
            angCount++;
            var pKey = 'profDim_angle' + angCount;
            var ur = prUserRows.filter(function (r) { return r.key === 'sketchDim:' + as.id && r.expose; })[0];
            if (ur) handledSzDimKeys[ur.key] = true;
            var lab = (ur && ur.label) || ('Side profile angle' + (angCount > 1 ? ' ' + angCount : ''));
            var degClean = Math.round(as.deg * 10000) / 10000;
            params.push('annotation { "Name" : ' + jsq(lab) + ' }', 'isAngle(definition.' + pKey + ', { (degree) : [1, ' + degClean + ', 179] } as AngleBoundSpec);');
            pcount++;
            var hiJ = ayH.d[j1] > ayH.d[j2] ? j1 : j2, loJ = hiJ === j1 ? j2 : j1;
            var dyExpr = '(presetSizes[' + jsq(ayH.names[hiJ]) + '] - ' + (loJ === 0 ? '0 * inch' : 'presetSizes[' + jsq(ayH.names[loJ]) + ']') + ')';
            var dxExpr = mode === 'div' ? (dyExpr + ' / tan(definition.' + pKey + ')')
              : mode === 'div180' ? (dyExpr + ' / tan(180 * degree - definition.' + pKey + ')')
              : mode === 'mul' ? (dyExpr + ' * tan(definition.' + pKey + ')')
              : (dyExpr + ' * tan(180 * degree - definition.' + pKey + ')');
            var otherExpr = otherI === 0 ? '0 * inch' : 'presetSizes[' + jsq(axR.names[otherI]) + ']';
            var signOp = axR.d[freeI] < axR.d[otherI] ? ' - ' : ' + ';
            var freeNm = axR.names[freeI];
            profAngleRules.push('        presetSizes[' + jsq(freeNm) + '] = ' + otherExpr + signOp + dxExpr + ';');
            profAngleRules.push('        if (presetSizes[' + jsq(freeNm) + '] < 0 * inch)');
            profAngleRules.push('            throw regenError("Side profile angle/height does not fit inside the plan depth (make the plan deeper, lower the height, or change the angle).", [' + jsq(pKey) + ']);');
          });
        }
      }
    // Step Wall fix (Dec 18, 2026): a side profile tied to the plan whose drawn span is not the plan size keeps its drawn span on the saved plan and
    // grows / shrinks by the same amount as the plan (each end stays where it is against its plan corner)
    var prFollow = !legacy && szProfX && sizePlan && sizePlan.sketches[szProfX.f.fid];
    if (prFollow && prFollow.followPlan && prFollow.followBase !== null && prFollow.followBase !== undefined && profBoxOf[szProfX.f.fid]) {
      // Dec 21, 2026: the profile's ends are tied to the plan corners (front to the front corner, back to the back corner), so the
      // saved profile spans the plan size itself, not the drawn coordinates (which can be shorter than the plan). Follow the plan size.
      profAngleRules.unshift('        if (definition.profUse == ' + fnName + 'SketchUse.SAVED) presetSizes["profileWidth"] = presetSizes[' + jsq(prFollow.followPlan) + '];');
    }
    if (typeof segRules !== 'undefined' && segRules.length) {
      // Dec 21, 2026: levels the sketch works out from its own dimensions / EQUAL ties (only for the saved profile; your own profile is measured)
      segRules.forEach(function (sr) {
        profAngleRules.push('        if (definition.profUse == ' + fnName + 'SketchUse.SAVED) presetSizes[' + jsq(sr.name) + '] = ' + sr.expr + ';');
      });
    }
    var frontAlongY = false;
    if (szPlanX && szPlanX.f && szPlanX.f.sketch) {
      var plEnts = sizeEntities(szPlanX.f.sketch) || [];
      function segIsVertical(eid) {
        if (!eid) return null;
        if (/\.(left|right)$/.test(eid)) return true;
        if (/\.(top|bottom)$/.test(eid)) return false;
        for (var k = 0; k < plEnts.length; k++) {
          var en = plEnts[k];
          if (en.fn === 'skLineSegment' && en.id === eid && en.pts && en.pts.start && en.pts.end) {
            return Math.abs(en.pts.end[1] - en.pts.start[1]) > Math.abs(en.pts.end[0] - en.pts.start[0]);
          }
          if (en.fn === 'skRectangle' && en.id && eid.indexOf(en.id + '.') === 0) {
            var s = eid.slice(en.id.length + 1);
            if (s === 'left' || s === 'right') return true;
            if (s === 'top' || s === 'bottom') return false;
          }
        }
        return null;
      }
      var fVert = null;
      if (shapeFx && shapeFx.f && shapeFx.f.entries) {
        var fRow = shapeFx.f.entries.filter(function (e) { return e.key === 'faces'; })[0];
        if (fRow) {
          var fInl = inlineQueries(fRow.value || '', shapeFx.f.qdefs);
          queryElements(fInl).forEach(function (el) {
            if (fVert !== null) return;
            var d = decodeSketchLinePick(pickText(el));
            if (d && d.fid === szPlanX.f.fid) fVert = segIsVertical(d.entity);
          });
        }
      }
      if (fVert === null && szProfX) {
        (szProfX.f.subs || []).forEach(function (sg) {
          if (fVert !== null || sg.fn !== 'mateConnector') return;
          (sg.entries || []).forEach(function (e) {
            if (fVert !== null) return;
            var inl = inlineQueries(e.value || '', sg.qdefs);
            queryElements(inl).forEach(function (el) {
              if (fVert !== null) return;
              var d = decodeSketchLinePick(pickText(el));
              if (d && d.fid === szPlanX.f.fid) {
                var v = segIsVertical(d.entity);
                if (v !== null) fVert = !v;
              }
            });
          });
        });
      }
      if (fVert === true) frontAlongY = true;
    }
    var szDecl = profAngleRules.length ? 'var' : 'const';
    body.push(['        // size variables (round 54k): each size is read from the variable <prefix><name>; one that is not there keeps the drawn size',
      '        presetStage = "size variables";',
      '        ' + szDecl + ' presetSizes = ' + fnName + '_sizes(context, definition.sizePrefix, [' + grp.join(', ') + '], ' + ((!legacy && planBoxName && szProfX && profBoxOf[szProfX.f.fid]) ? (needUserSizes = true, fnName + '_userSizes(context, __SIZEOVR__, definition.' + planBoxName + ', definition.' + profBoxOf[szProfX.f.fid] + ', (!isQueryEmpty(context, definition.' + planBoxName.replace(/Box$/, 'Front') + ') ? definition.' + planBoxName.replace(/Box$/, 'Front') + ' : definition.planPick_faces), ' + (frontAlongY ? 'true' : 'false') + ')') : '__SIZEOVR__') + (depOn ? ', definition' : '') + ');']
      .concat(profAngleRules).join('\n'));
    sizesIdx = body.length - 1;
    var list = [];
    sizePlan.groups.forEach(function (g) { g.names.forEach(function (n, i) { if (list.indexOf(n) < 0) list.push(n + ' (' + trim6(g.base[i] / 0.0254) + ' in)'); }); });
    notes.push('Size variables: the preset reads these variables (names start with "' + pfx + '", changeable in the dialog): ' + list.filter(function (x, i, a) { return a.indexOf(x) === i; }).map(function (x) { return pfx + x; }).join(', ') + '. Make a Variable (or Variable Studio entry) with that name above the preset to change a size; any you leave out keep the drawn size (sizes in between move in proportion). ' + Object.keys(sizePlan.sketches).map(function (k) { return sizePlan.sketches[k].x.f.name; }).join(' and ') + (Object.keys(sizePlan.sketches).length > 1 ? ' are' : ' is') + ' drawn from these sizes (the Part Studio\'s own dimensions on ' + (Object.keys(sizePlan.sketches).length > 1 ? 'them' : 'it') + ' are left out). Width = left-right in the sketch, depth = up-down in the plan sketch; the side nearest the sketch origin stays put.');
  }

  function localEnum(en, ns) {
    var tab = tables.enums[en], local = Pn + '_' + en;
    if (!enumDecls[local]) {
      var shown = tab.filter(function (m) { return !m.hidden; });
      var lines = ['export enum ' + local, '{'];
      shown.forEach(function (m, i) {
        lines.push('    annotation { "Name" : ' + jsq(m.label || m.id) + ' }');
        lines.push('    ' + m.id + (i < shown.length - 1 ? ',' : ''));
      });
      lines.push('}');
      enumDecls[local] = lines.join('\n');
      var cl = ['function ' + fnName + '_to' + en + '(v is ' + local + ')', '{', '    const m = {'];
      shown.forEach(function (m, i) { cl.push('        ' + jsq(m.id) + ' : ' + ns + en + '.' + m.id + (i < shown.length - 1 ? ',' : '')); });
      cl.push('    };', '    return m[toString(v)];', '}');
      convFns[local] = cl.join('\n');
    }
    return { local: local, conv: fnName + '_to' + en, shown: tab.filter(function (m) { return !m.hidden; }) };
  }
  function scalarDecl(target, row, c, lab) { // returns dialog lines or null; target = "definition.name" / "item.name"
    if (c.kind === 'length') return ['annotation { "Name" : ' + lab + ' }', 'isLength(' + target + ', { (inch) : [-1000, ' + trim6(c.q.num) + ', 1000] } as LengthBoundSpec);'];
    if (c.kind === 'angle') return ['annotation { "Name" : ' + lab + ' }', 'isAngle(' + target + ', { (degree) : [-360, ' + trim6(c.q.num) + ', 360] } as AngleBoundSpec);'];
    if (c.kind === 'int') return ['annotation { "Name" : ' + lab + ' }', 'isInteger(' + target + ', { (unitless) : [-100000, ' + trim6(c.q.num) + ', 100000] } as IntegerBoundSpec);'];
    if (c.kind === 'number') return ['annotation { "Name" : ' + lab + ' }', 'isReal(' + target + ', { (unitless) : [-100000, ' + trim6(c.q.num) + ', 100000] } as RealBoundSpec);'];
    if (c.kind === 'bool') return ['annotation { "Name" : ' + lab + ', "Default" : ' + (c.val ? 'true' : 'false') + ' }', target + ' is boolean;'];
    if (c.kind === 'string') return ['annotation { "Name" : ' + lab + ', "Default" : "' + c.val + '" }', target + ' is string;'];
    return null;
  }
  // round 57: one dialog box for an enum / plain value (shared by a tool's own values and the values inside its lists); returns the value text for the
  // call, or null when the value has no box type
  function boxFor(pname, row, lab, who) {
    if (row.kind === 'enum' && row.canExpose) {
      var ue = localEnum(row.cls.enumName, row.cls.ns);
      var memb = ue.shown.some(function (m) { return m.id === row.cls.member; });
      // round 55one: always a Default (the API gets no dialog default): the saved value, or the first value shown when the saved one is hidden
      if (!memb && ue.shown.length) notes.push(who + ': the saved value (' + row.cls.member + ') is not one the dialog shows, so the box starts on ' + ue.shown[0].id + '.');
      params.push('annotation { "Name" : ' + lab + (ue.shown.length ? ', "Default" : ' + ue.local + '.' + (memb ? row.cls.member : ue.shown[0].id) : '') + ' }', 'definition.' + pname + ' is ' + ue.local + ';');
      if (row.cls.ns) usedNs[row.cls.ns] = true;
      pcount++;
      return ue.conv + '(definition.' + pname + ')';
    }
    var d = scalarDecl('definition.' + pname, row, row.cls, lab);
    if (!d) return null;
    params.push.apply(params, d);
    pcount++;
    return 'definition.' + pname;
  }
  // round 57: the plain values inside a list's items that were ticked Adjustable become boxes of the preset (one per item and value, named
  // <list>_<item number>_<key>); a value un-kept in the page is left out of the item, so completeItems puts the tool's default there.
  function itemBoxes(f, row, val, pname) {
    var items = splitTop(val.trim().slice(1, -1)).map(function (x) { return x.trim(); }).filter(Boolean);
    var made = [], dropped = 0;
    var out = items.map(function (it, ix) {
      var mine = (row.itemRows || []).filter(function (r) { return r.itemIndex === ix && !r.internal && (r.expose || r.keep === false); });
      if (!mine.length || it[0] !== '{') return it;
      var parts = [];
      parseMapEntries(it.slice(1, -1)).forEach(function (en) {
        if (!en.key) { parts.push(en.value); return; }
        var r = mine.filter(function (x) { return x.itemKey === en.key; })[0];
        if (!r) { parts.push(jsq(en.key) + ' : ' + en.value); return; }
        if (r.expose) {
          var v = boxFor(pname + '_' + (ix + 1) + '_' + en.key, r, jsq(r.label), f.name + ' / ' + row.key + ' / ' + r.caption);
          if (v) { parts.push(jsq(en.key) + ' : ' + v); made.push(r.caption); return; }
        }
        if (r.keep === false) { dropped++; return; }
        parts.push(jsq(en.key) + ' : ' + en.value);
      });
      return '{ ' + parts.join(', ') + ' }';
    });
    if (made.length) notes.push(f.name + ' / ' + row.key + ': ' + made.length + ' box(es) for values inside the list (' + made.join(', ') + '); each starts at the saved value.');
    if (dropped) notes.push(f.name + ' / ' + row.key + ': ' + dropped + ' value(s) inside the list were left out, so the tool\'s default is used.');
    return '[' + out.join(', ') + ']';
  }
  function filterFor(key) { return (tables.filters && tables.filters[key]) || DEFAULT_FILTER; }
  function noteNs(txt) { var re = /((?:[A-Za-z_]\w*::)+)/g, m; while ((m = re.exec(txt)) !== null) usedNs[m[1]] = true; }

  // round 55plain: a plain Onshape feature, copied as it was (see plainPick above)
  var subOf = {};
  opts.features.forEach(function (x) { (x.f.subs || []).forEach(function walk(sg) { subOf[sg.fid] = x.f.fid; (sg.subs || []).forEach(walk); }); });
  var extTies = !legacy ? outsideTies(opts.features, tables) : { ties: [], byKey: {} };
  var extTieNames = (opts && opts.outsideTieNames) || {};
  function declareOutsideTie(tie) {
    var rawName = extTieNames[tie.key];
    var label = (typeof rawName === 'string' && rawName.trim()) ? rawName.trim() : tie.defaultLabel;
    if (!tie._declared) {
      var annParts = ['"Name" : ' + jsq(label)];
      if (tie.filter) annParts.push('"Filter" : ' + tie.filter);
      if (tie.maxOne) annParts.push('"MaxNumberOfPicks" : 1');
      params.push('annotation { ' + annParts.join(', ') + ' }', 'definition.' + tie.paramName + ' is Query;');
      pcount++;
      if (tie.required) {
        guards.push('if (isQueryEmpty(context, definition.' + tie.paramName + '))',
          '    throw regenError(' + jsq('Pick "' + label + '" (' + tie.kindLabel + ' for ' + tie.tiedFeatures.join(', ') + ').') + ', ["' + tie.paramName + '"]);');
      }
      tie._declared = true;
    }
    return 'definition.' + tie.paramName;
  }
  function innerPlaneOf(planeInl, fi) { // round 55plain: a sketch plane picked on a part made by an earlier step of the preset -> { expr, from }
    var okF = inc.slice(0, fi).map(function (y) { return y.f.fid; }), els = queryElements(planeInl), from = [];
    if (!els.length) return null;
    for (var k = 0; k < els.length; k++) {
      var r = plainPick(els[k], okF, allFids, subOf);
      if (r.kind !== 'inner') return null;
      r.refs.forEach(function (rf) { var nm = inc.filter(function (y) { return y.f.fid === rf; })[0].f.name; if (from.indexOf(nm) < 0) from.push(nm); });
    }
    return { expr: planeInl, from: 'made by ' + from.join(', ') };
  }
  // round 55plain: the call lines of a plain Onshape feature (its own sub-features first: a Transform's mate connectors ...), with its values
  // and picks as they were; Top / Front / Right / Origin made the Part Studio's own; a pick of something not made before this step goes to
  // onOutside(g, entry, outsideElements, keptElements), which returns the text to use in its place (or null to keep it as it was)
  function plainCallLines(f, okFids, P, onOutside, badNames, onScalar, planFid) { // onScalar(entry, value) (round 56): the text for a value of the feature itself
    var lines = [], knownEnums = Object.keys(tables && tables.enums || {});
    function one(g) {
      (g.subs || []).forEach(function (sg) { if (sg.callee && !sg.sketchLike) one(sg); });
      var parts = [];
      g.entries.forEach(function (e) {
        var v = inlineQueries(e.value, g.qdefs), c = classify(v, {});
        if (c.kind === 'query') {
          var els = queryElements(c.inl), keep = [], out = [], changed = false;
          els.forEach(function (el) {
            var r = plainPick(el, okFids, allFids, subOf);
            var pr = !!(planFid && r.kind === 'inner' && r.refs && r.refs.indexOf(planFid) >= 0);
            if (r.kind === 'outside' || pr) { r.isPlanRef = pr; out.push(r); } else { if (r.text !== el) changed = true; keep.push(r.text); }
          });
          if (out.length) {
            var rep = onOutside(g, e, out, keep);
            if (rep) { keep.push(rep); changed = true; } else out.forEach(function (r) { keep.push(r.text); });
          }
          if (changed) v = 'qUnion([' + keep.join(', ') + '])';
        }
        else if (onScalar && g === f) v = onScalar(e, v);
        v = rewritePartStudioExpr(v);
        unsafeCallValue(v, knownEnums, []).forEach(function (u) { if (badNames.indexOf(u.name) < 0 && u.name !== 'definition') badNames.push(u.name); });
        parts.push(jsq(e.key) + ' : ' + v);
      });
      lines.push(g.callee + '(context, id + ' + jsq(g.idText || g.fid) + ', { ' + parts.join(', ') + ' });');
    }
    one(f);
    return lines;
  }
  function mcVerbatim(sub, fi, P) { // round 55plain: a sketch's mate connector whose picks are all made earlier in the preset -> { lines }
    var okF = inc.slice(0, fi).map(function (y) { return y.f.fid; }), outside = false, bad = [];
    var lines = plainCallLines(sub, okF, P, function () { outside = true; return null; }, bad);
    return outside || bad.length ? null : { lines: lines };
  }
  function suppCheckboxLabel(fx, f) {
    if (fx && typeof fx.suppressionLabel === 'string' && fx.suppressionLabel.trim()) return fx.suppressionLabel.trim();
    return 'Include ' + f.name;
  }
  function parseDynSupp(rawExpr, rawPol) {
    var s = String(rawExpr || '').trim();
    var pol = rawPol === 'suppressed' ? 'suppressed' : 'unsuppressed';
    var mUn = /^(?:unsuppressed\s+if|run\s+(?:if|when)|keep\s+on\s+(?:if|when))\s*:?\s*/i.exec(s);
    var mSu = /^(?:suppressed?\s+(?:if|when)|off\s+(?:if|when))\s*:?\s*/i.exec(s);
    if (mUn) { pol = 'unsuppressed'; s = s.slice(mUn[0].length).trim(); }
    else if (mSu) { pol = 'suppressed'; s = s.slice(mSu[0].length).trim(); }
    return { expr: s || 'false', pol: pol };
  }
  function dynSuppCondAndLabel(featName, rawExpr, rawPol) {
    var ps = parseDynSupp(rawExpr, rawPol);
    var comp = vsToFs(ps.expr, function (vn) { return 'try(getVariable(context, ' + jsq(vn) + '))'; });
    var cond = comp ? (ps.pol === 'suppressed' ? ('!(try(' + comp + ') == true)') : ('(try(' + comp + ') == true)')) : 'true';
    var label = featName + ' - ' + (ps.pol === 'suppressed' ? 'Suppressed if ' : 'Unsuppressed if ') + ps.expr;
    return { cond: cond, label: label, expr: ps.expr, pol: ps.pol };
  }
  function plainSuppWrap(fx, f, P, plines) {
    var smode = fx.suppressionMode || (f.dynamicSuppression ? 'dynamic' : (f.suppressed ? 'checkbox' : 'none'));
    if (smode === 'checkbox') {
      var enP = P + 'enabled';
      return { lines: ['        if (definition.' + enP + ')', '        {'].concat(plines.map(function (l) { return '    ' + l; })).concat(['        }']),
        decl: ['annotation { "Name" : ' + jsq(suppCheckboxLabel(fx, f)) + ', "Default" : false }', 'definition.' + enP + ' is boolean;'] };
    }
    if (smode === 'dynamic') {
      var dt = String(fx.dynamicSuppressionExpr != null ? fx.dynamicSuppressionExpr : (f.dynamicSuppression || '')).trim() || 'false';
      var pol = fx.dynamicSuppressionPolarity || f.dynamicSuppressionPolarity || 'unsuppressed';
      var spP = P + 'suppMode', ds = dynSuppCondAndLabel(f.name, dt, pol);
      return { dyn: true, lines: ['        if (definition.' + spP + ' == ' + fnName + 'SuppMode.ON || (definition.' + spP + ' == ' + fnName + 'SuppMode.AUTO && (' + ds.cond + ')))', '        {'].concat(plines.map(function (l) { return '    ' + l; })).concat(['        }']),
        decl: ['annotation { "Name" : ' + jsq(ds.label) + ', "Default" : ' + fnName + 'SuppMode.AUTO, "UIHint" : UIHint.SHOW_LABEL }', 'definition.' + spP + ' is ' + fnName + 'SuppMode;'] };
    }
    return null;
  }
  function plainStep(fx, fi, P) {
    var f = fx.f, pc = plainCopyable(f);
    if (!pc.ok) {
      plainLeftOut.push(f.name);
      notes.unshift('NOT COPIED: ' + f.name + ' (Onshape ' + f.fn + ') cannot be copied into a preset: ' + pc.why + '. The preset is made without it, so the cabinet it builds will be missing that step.');
      return;
    }
    var okFids = inc.slice(0, fi).map(function (y) { return y.f.fid; }).concat([f.fid]), lines = [], outside = [], planRefTies = [];
    var knownEnums = Object.keys(tables && tables.enums || {}), badNames = [], adjusted = [], defaulted = [];
    var stepPlanFid = (!legacy && szPlanX) ? szPlanX.f.fid : null;
    lines = plainCallLines(f, okFids, P, function (g, e, out, keep) {
      if (!legacy) {
        var tieRefs = [];
        out.forEach(function (r) {
          var t = extTies.byKey[r.text.replace(/\s+/g, '')];
          if (t) {
            var ref = declareOutsideTie(t);
            if (t.planRef) {
              var rawNm = extTieNames[t.key];
              var lbl = (typeof rawNm === 'string' && rawNm.trim()) ? rawNm.trim() : t.defaultLabel;
              if (!planRefTies.some(function (x) { return x.ref === ref; })) planRefTies.push({ ref: ref, label: lbl });
              var expr = '(isQueryEmpty(context, ' + ref + ') ? (' + r.text + ') : ' + ref + ')';
              if (tieRefs.indexOf(expr) < 0) tieRefs.push(expr);
            } else {
              if (tieRefs.indexOf(ref) < 0) tieRefs.push(ref);
            }
          }
        });
        if (tieRefs.length) { outside.push(e.key); return tieRefs.length === 1 ? tieRefs[0] : ('qUnion([' + tieRefs.join(', ') + '])'); }
      }
      var bn = (P + (g === f ? '' : 'sub' + g.fid.replace(/[^A-Za-z0-9]/g, '') + '_') + e.key).replace(/[^A-Za-z0-9_]/g, '_');
      var gone = [];
      out.forEach(function (r) { r.refs.forEach(function (rf) { var nm = (opts.features.filter(function (y) { return y.f.fid === rf; })[0] || { f: { name: rf } }).f.name; if (okFids.indexOf(rf) < 0 && gone.indexOf(nm) < 0) gone.push(nm); }); });
      params.push('annotation { "Name" : ' + jsq(f.name + ' - ' + e.key + ' (pick it: the Part Studio picked something of ' + gone.join(', ') + ', which is not in this preset)') + ' }', 'definition.' + bn + ' is Query;');
      if (!keep.length) guards.push('if (isQueryEmpty(context, definition.' + bn + '))', '    throw regenError(' + jsq(f.name + ': pick its "' + e.key + '" first (in the Part Studio it picked something of ' + gone.join(', ') + ', which is not in this preset).') + ', ["' + bn + '"]);');
      pcount++;
      outside.push(e.key + ' (from ' + gone.join(', ') + ')');
      return 'definition.' + bn;
    }, badNames, function (e, v) {
      // round 56: the page's ticks on a plain feature: Adjustable makes a box that starts at the saved value; Keep unticked writes the tool's default
      var row = fx.rows.filter(function (r) { return r.key === e.key; })[0];
      if (!row || !isScalarRow(row)) return v;
      if (row.expose) {
        var dl = scalarDecl('definition.' + P + row.key, row, row.cls, jsq(row.label));
        if (dl) { params.push.apply(params, dl); pcount++; adjusted.push(row.key); return 'definition.' + P + row.key; }
      }
      if (row.keep === false && row.defText) { defaulted.push(row.key); return row.defText; }
      return v;
    }, stepPlanFid);
    if (planRefTies.length && planBoxName) {
      var emptyCond = planRefTies.map(function (x) { return 'isQueryEmpty(context, ' + x.ref + ')'; }).join(' || ');
      var lbls = planRefTies.map(function (x) { return x.label; }).join(', ');
      lines = [
        'if (!isQueryEmpty(context, definition.' + planBoxName + ') && (' + emptyCond + '))',
        '{',
        '    ' + fnName + '_note(context, ' + jsq(f.name + ': skipped on My own sketch because "' + lbls + '" was left empty.') + ');',
        '}',
        'else',
        '{'
      ].concat(lines.map(function (l) { return '    ' + l; })).concat(['}']);
    }
    if (badNames.length) {
      plainLeftOut.push(f.name);
      notes.unshift('NOT COPIED: ' + f.name + ' (Onshape ' + f.fn + ') uses ' + badNames.join(', ') + ', which a preset cannot see (only a Part Studio has it). The preset is made without it, so the cabinet it builds will be missing that step.');
      return;
    }
    plainUsed = true;
    plainCopied.push(f.name);
    if (outside.length) notes.push(f.name + ' (Onshape ' + f.fn + '): ' + outside.join('; ') + ' pointed at something that is not in this preset, so the preset asks you to pick it. Tick that feature too if it belongs to this cabinet.');
    if (adjusted.length) notes.push(f.name + ' (Onshape ' + f.fn + '): ' + adjusted.join(', ') + ' get a box on the preset (it starts at the saved value).');
    if (defaulted.length) notes.push(f.name + ' (Onshape ' + f.fn + '): ' + defaulted.join(', ') + ' set back to the Onshape default (Keep unticked).');
    if (!PLAIN_TESTED[f.fn]) notes.push(f.name + ' (Onshape ' + f.fn + ') is copied as it was. This kind of Onshape feature has not been tried in a preset yet: check it after you insert the preset.');
    if (f.fn === 'cabinetRemoveParts' && shapeFx && shapeFx.f && shapeFx.f.fid) {
      var poExprS = planBoxName ? ('!isQueryEmpty(context, definition.' + planBoxName + ')') : 'false';
      var ws = wrapSplitCode(lines.join('\n'), fnName, shapeFx.f.fid, poExprS, splitRoleFor(lines.join('\n'), (typeof opts !== 'undefined' && opts && (opts.name || opts.typeName)) || ''));
      if (ws.used) { lines = ws.code.split('\n'); needSplitRef = true; }
    }
    if (f.fn === 'mirror' && shapeFx && shapeFx.f && shapeFx.f.fid) {
      var poExprM = planBoxName ? ('!isQueryEmpty(context, definition.' + planBoxName + ')') : 'false';
      var wm = wrapMirrorOriginCode(lines.join('\n'), fnName, shapeFx.f.fid, poExprM);
      if (wm.used) {
        lines = wm.code.split('\n');
        needSketchFace = true;
        needSketchEdge = true;
        needMirrorOrigin = true;
      }
    }
    var ev = P + 'plainErr';
    body.push(['        // ' + f.name + ' (Onshape ' + f.fn + ', copied from the Part Studio as it was)',
      '        presetStage = ' + jsq(f.name + ' (step ' + (fi + 1) + ' of ' + inc.length + ')') + ';',
      '        presetStageId = id + ' + jsq(f.idText || f.fid) + ';',
      '        try',
      '        {'].concat(lines.map(function (l) { return '            ' + l; })).concat([
      '        }',
      '        catch (' + ev + ')',
      '        {',
      '            ' + fnName + '_note(context, ' + jsq('NOT REBUILT: ' + f.name + ' (an Onshape ' + f.fn + ' copied from your Part Studio) could not be made here: ') + ' ~ ' + fnName + '_why(context, ' + ev + ', id + ' + jsq(f.idText || f.fid) + ') ~ ' + jsq('. The rest of the cabinet is built without it.') + ');',
      '        }',
      '        ' + fnName + '_collect(context, id + ' + jsq(f.idText || f.fid) + ', ' + jsq(f.name) + ');']).join('\n'));
  }
  inc.forEach(function (fx, fi) {
    var f = fx.f, entryTexts = [], pre = [], vals = {}, droppedStudio = false;
    var panelSkip = null;
    var shapeMove = null; // round 54g: set when Cabinet Shape gets a plan-outline box (see the outline branch)
    var P = 'p' + (fi + 1) + '_';
    if (f.sketchLike) {
      var skp = P + 'plane', sk = f.sketch;
      // round 54j: how this sketch's plane is chosen.
      //  - drawn on a mate connector made inside its own feature (Steps Sketch 5): the box is optional; empty = the same mate connector is rebuilt
      //    from its saved settings on the redrawn sketch it stood on
      //  - the same plane as an earlier sketch of the preset (Steps Sketch 1 = Sketch 4's Top): optional; empty = that sketch's plane
      //  - otherwise (the first sketch on a standard plane): required, and the label says which plane the Part Studio used
      var mcCopy = null, stdPlane = null, alwaysPlaneOk = true, planeInl = sk.planeText ? inlineQueries(sk.planeText, f.qdefs) : '', planeKey = planeInl.replace(/\s+/g, ''), planeExpr = 'definition.' + skp, planeAnn, planeOptional = false, mcLines = null, mcFid = null, mcFrom = '';
      (f.subs || []).forEach(function (sub) {
        if (mcLines || sub.fn !== 'mateConnector' || planeInl.indexOf('"' + sub.fid + '"') < 0 || !/MATE_CONNECTOR/.test(planeInl)) return;
        var mc = mateConnectorCall(sub, inc, fi, tables, { who: f.name, param: skp, planeVar: P + 'planeV' });
        if (mc.ok) {
          mcLines = mc.lines; mcFid = sub.fid; planeAnn = mc.from; mcFrom = mc.from;
          // round 54k: with a plan outline picked in the box, the plane follows the matching side of that outline
          if (planBoxName && szPlanX && mcLines.join('\n').indexOf('id + ' + jsq(szPlanX.f.fid)) >= 0) {
            var pbF = planBoxName.replace(/Box$/, 'Front');
            var ownFacesExpr = 'qNothing()';
            if (shapeFx) {
              var fRow = (shapeFx.rows || []).filter(function (r) { return r.key === 'faces' && r.kind === 'query'; })[0];
              if (fRow) {
                var fQs = queryStatus(fRow, includedFids, allFids);
                if (fQs.inn && fQs.inn.length) {
                  var fParts = [];
                  fQs.inn.forEach(function (x) { var d = decodeSketchLinePick(pickText(x)); if (d && d.fid === szPlanX.f.fid) fParts.push('FN_skEnt(context, id + ' + jsq(d.fid) + ', EntityType.EDGE, ' + jsq(d.entity) + ')'); });
                  if (fParts.length) ownFacesExpr = 'qUnion([' + fParts.join(', ') + '])';
                }
              }
            }
            mcLines = mcLines.map(function (l) { return l.replace(/= FN_mcPlane\(context, /, '= FN_mcPlaneMoved(context, !isQueryEmpty(context, definition.' + planBoxName + '), qUnion([qSketchRegion(id + ' + jsq(szPlanX.f.fid) + ', false)]), definition.' + planBoxName + ', definition.' + pbF + ', ' + ownFacesExpr + ', '); });
            needMcMoved = true; needMove = true;
          }
        }
        else if (!legacy && (mcCopy = mcVerbatim(sub, fi, P))) { mcCopy.why = mc.why; }
        else notes.push(f.name + ': it was drawn on a mate connector the preset could not rebuild (' + mc.why + '), so its plane has to be picked.');
      });
      var planeName = planeNameOf(planeInl), innerPlane = null;
      if (!mcLines && mcCopy) {
        // round 55plain: the mate connector only picks things the preset makes before this sketch (a corner of FLOOR PLAN ...): it is made
        // again as it was (same settings, same picks) and the sketch is drawn on it when the plane box is left empty
        innerPlane = { expr: planeInl, from: 'on the Part Studio\'s own mate connector, made again as it was', pre: mcCopy.lines };
        notes.push(f.name + ': the Part Studio drew it on a mate connector, so the preset makes that mate connector again with the same settings and picks and draws on it when the plane box is empty.');
      }
      if (mcLines) {
        planeOptional = true; planeExpr = P + 'planeQ';
        planeAnn = f.name + ' - plane to draw it on (leave empty: the plane the Part Studio\'s mate connector stood on is worked out, at the end of a line of ' + planeAnn + ')';
        notes.push(f.name + ': the Part Studio drew it on a mate connector. With the plane box empty the preset works out the same plane directly (no mate connector tool is run): it starts at the picked end point of the picked line of ' + mcFrom + ', its normal is along that line, and its up direction is the normal of the plane ' + mcFrom + ' is drawn on. Pick a plane or mate connector only to draw it somewhere else.');
      } else if (planeKey && planeVarByText[planeKey]) {
        planeOptional = true; planeExpr = P + 'planeQ';
        planeAnn = f.name + ' - plane to draw it on (leave empty: the same plane as ' + planeVarByText[planeKey].name + ')';
        notes.push(f.name + ': the Part Studio drew it on the same plane as ' + planeVarByText[planeKey].name + '. With the plane box empty the preset does the same.');
      } else if (planeName && !legacy) {
        // round 54k_e: the Part Studio drew it on Top / Front / Right: leave the box empty and that plane is used
        planeOptional = true; planeExpr = P + 'planeQ'; stdPlane = planeName;
        planeAnn = f.name + ' - plane to draw it on (leave empty: the ' + planeName + ' plane, as in the Part Studio)';
      } else if (!legacy && planeInl && (innerPlane || (innerPlane = innerPlaneOf(planeInl, fi)))) {
        // round 55plain: the Part Studio drew it on a face of a part an earlier step of this preset makes (the top of a panel ...): leave the box
        // empty and the same face is used (the saved pick finds it again, the preset makes that part with the same id)
        planeOptional = true; planeExpr = P + 'planeQ';
        planeAnn = f.name + ' - plane to draw it on (leave empty: the same face as in the Part Studio, ' + innerPlane.from + ')';
      } else {
        planeAnn = f.name + ' - plane to draw it on';
      }
      var isAutoInnerSketch = (!legacy && !!innerPlane && f !== (szPlanX && szPlanX.f) && f !== (szProfX && szProfX.f));
      if (!isAutoInnerSketch) {
        (planeOptional || legacy ? paramsSaved : params).push('annotation { "Name" : ' + jsq(planeAnn) + ', "Filter" : (EntityType.FACE && GeometryType.PLANE) || (EntityType.BODY && BodyType.MATE_CONNECTOR), "MaxNumberOfPicks" : 1 }', 'definition.' + skp + ' is Query;');
        if (planeOptional) hiddenSaved.push(skp);
      }
      if (profBoxOf[f.fid]) {
        // round 54k: your own side profile (a closed region of a sketch you drew) in place of the one the preset draws
        paramsCustom.push('annotation { "Name" : ' + jsq(legacy ? f.name + ' - your own side profile (optional: pick the closed region of a side profile you drew; empty = the preset draws ' + f.name + ')' : 'Your side profile - pick the closed face of your side-profile sketch (leave empty to use the saved side profile)') + ', "Filter" : EntityType.FACE && GeometryType.PLANE && ConstructionObject.NO, "MaxNumberOfPicks" : 1 }', 'definition.' + profBoxOf[f.fid] + ' is Query;');
        hiddenCustom.push(profBoxOf[f.fid]);
        pcount++;
        notes.push(f.name + ': it is the side profile Cabinet Shape cuts the cabinet with. To use your own, draw it touching the plan at an end and pick its closed region in the "your own side profile" box. With the same steps as the saved one the profile picks move onto your lines in the same order; with a different number of lines it is used as you drew it (its upright lines that face the front are the step faces, front-most first; a toe kick or notch is left as it is).' + (planBoxName ? ' Draw your own plan outline too (or set the size variables) so the plan and the profile are the same width.' : ''));
      }
      if (!planeOptional) { var gPlanCond = (!legacy && planBoxName && szPlanX && szPlanX.f.fid === f.fid) ? (' && isQueryEmpty(context, definition.' + planBoxName + ')') : ''; guards.push('if (isQueryEmpty(context, definition.' + skp + ')' + gPlanCond + ')', '    throw regenError(' + jsq(f.name + ': pick the plane to draw it on first.') + ', ["' + skp + '"]);'); }
      sketchPlaneParamOf[f.fid] = skp;
      pcount++;
      if (planeKey && !mcLines && !planeVarByText[planeKey]) planeVarByText[planeKey] = { expr: planeExpr, name: f.name };
      var opt = ['"sketchPlane" : ' + planeExpr].concat(sk.opts.map(function (e) { return jsq(e.key) + ' : ' + inlineQueries(e.value, f.qdefs); }));
      var bl = ['        // ' + f.name + ' (drawn again on the plane you pick)', '        presetStage = ' + jsq(f.name + ' (step ' + (fi + 1) + ' of ' + inc.length + ')') + ';', '        presetStageId = id + ' + jsq(f.fid) + ';'];
      if (planeOptional) {
        var fallbackExpr = null;
        if (mcLines) {
          bl.push('        var ' + planeExpr + ' = definition.' + skp + ';', '        var ' + P + 'planeV = undefined;', '        if (isQueryEmpty(context, ' + planeExpr + '))', '        {');
          mcLines.forEach(function (l) { bl.push('            ' + l); });
          bl.push('        }');
          if (!legacy) {
            // round 54k_g: a plane picked for it (Right plane ...): land ON that plane (its location) with the saved axes when the pick is parallel
            bl.push('        else', '        {', '            try silent', '            {');
            mcLines.forEach(function (l) { bl.push('                ' + l); });
            bl.push('                ' + P + 'planeV = ' + fnName + '_mcPlaneLike(context, ' + planeExpr + ', ' + P + 'planeV);', '            }', '        }');
          }
          needMcPlane = true;
        } else {
          if (innerPlane && innerPlane.pre) { plainUsed = true; innerPlane.pre.forEach(function (l) { bl.push('        ' + l); }); }
          var hostSpec = (!legacy && innerPlane) ? describeHostFace(innerPlane.expr, inc.slice(0, fi).map(function (y) { return y.f; })) : null;
          var planeFallbackExpr = stdPlane ? 'qCreatedBy(makeId("' + stdPlane + '"), EntityType.FACE)' : (innerPlane ? innerPlane.expr : planeVarByText[planeKey].expr);
          if (hostSpec) {
            needSketchFace = true;
            planeFallbackExpr = fnName + '_sketchFace(context, id, ' + innerPlane.expr + ', { "owner" : ' + jsq(hostSpec.owner) + ', "sub" : ' + jsq(hostSpec.sub) + ', "fallback" : ' + jsq(hostSpec.fallback) + ', "side" : ' + jsq(hostSpec.side) + ' })';
          }
          if (isAutoInnerSketch) {
            bl.push('        var ' + planeExpr + ' = ' + planeFallbackExpr + ';');
            bl.push('        if (isQueryEmpty(context, ' + planeExpr + '))', '            throw regenError(' + jsq(f.name + ': could not find the cabinet face to draw it on.') + ', []);');
          } else {
            bl.push('        var ' + planeExpr + ' = definition.' + skp + ';', '        if (isQueryEmpty(context, ' + planeExpr + '))', '            ' + planeExpr + ' = ' + planeFallbackExpr + ';');
            if (!legacy && innerPlane) {
              bl.push('        if (isQueryEmpty(context, ' + planeExpr + '))', '            throw regenError(' + jsq(f.name + ': could not find the cabinet face to draw it on. Pick a face or plane in "' + f.name + ' - plane to draw it on".') + ', ["' + skp + '"]);');
            }
          }
        }
      }
      var skSubs = (!legacy ? (f.subs || []) : []).filter(function (sg) { return sg.callee && !sg.sketchLike && sg.fn !== 'mateConnector'; });
      if (skSubs.length) {
        var okSk = inc.slice(0, fi).map(function (y) { return y.f.fid; }).concat([f.fid]);
        inc.slice(0, fi).forEach(function (y) { (y.f.subs || []).forEach(function (sg) { if (sg.callee && !sg.sketchLike) okSk.push(sg.fid); }); });
        var subBadSk = [], subLinesSk = [];
        skSubs.forEach(function (sg) {
          subLinesSk = subLinesSk.concat(plainCallLines(sg, okSk, P, function (g, e, out) {
            var reps = [];
            out.forEach(function (r) { var t = extTies.byKey[r.text.replace(/\s+/g, '')]; reps.push(t ? declareOutsideTie(t) : r.text); });
            return reps.length === 1 ? reps[0] : ('qUnion([' + reps.join(', ') + '])');
          }, subBadSk));
          okSk.push(sg.fid);
        });
        if (!subBadSk.length && subLinesSk.length) {
          plainUsed = true;
          subLinesSk.forEach(function (l) { bl.push('        ' + l); });
          notes.push(f.name + ': kept ' + skSubs.map(function (sg) { return sg.name || sg.fn; }).join(', ') + ' sub-feature(s) inside the preset.');
        }
      }
      bl.push('        {');
      // round 54c: the solver's starting guess (entity positions) found in the pasted text is declared here, inside the sketch's own block
      var szSk = sizePlan && sizePlan.sketches[f.fid], skBody = sk.body, userVar = null, userPlaneVar = null, followVar = null;
      // round 54k_b: your own side profile -> the preset's side profile is drawn again on your lines (same line names), so every pick
      // that names one of its lines (Cabinet Shape, the Face Frame faces, Pocket Hole, Remove / Split, Obstacle ...) still finds it
      if (szSk && szSk.role === 'profile' && profBoxOf[f.fid]) {
        var spec = profileLoopSpec(szSk.ents);
        if (!spec) notes.push(f.name + ': its lines are not one plain closed loop, so a side profile you pick is used as it is (the picks move onto it, round 54k way).');
        else {
          userVar = P + 'userPos'; userPlaneVar = P + 'userPlane'; profRedrawn[f.fid] = true; needProfile = true; needMove = true;
          var specTxt = '[' + spec.map(function (w) { return '{ "id" : ' + jsq(w.id) + ', "a" : [' + w.a.join(', ') + '], "b" : [' + w.b.join(', ') + '], "flip" : ' + (w.flip ? 'true' : 'false') + ' }'; }).join(', ') + ']';
          var ownPl = mcLines ? '(' + P + 'planeV is Plane ? ' + P + 'planeV : ' + fnName + '_planeOf(context, ' + planeExpr + '))' : fnName + '_planeOf(context, ' + planeExpr + ')';
          needFollow = true;
          if (legacy) bl.push('        var ' + userVar + ' = undefined;', '        var ' + userPlaneVar + ' = undefined;', '        if (!isQueryEmpty(context, definition.' + profBoxOf[f.fid] + '))', '        {',
            '            const ' + P + 'up = ' + fnName + '_userProfile(context, definition.' + profBoxOf[f.fid] + ', ' + ownPl + ', ' + specTxt + ', ' + jsq(f.name) + ', ["' + profBoxOf[f.fid] + '"]);',
            '            ' + userVar + ' = ' + P + 'up.pos;', '            ' + userPlaneVar + ' = ' + P + 'up.plane;', '        }');
          else {
            // round 54k_i: a side profile with other steps than the saved one is used as drawn (Cabinet Shape gets its region and its front-facing lines)
            profFreeVar = P + 'profFree';
            bl.push('        var ' + userVar + ' = undefined;', '        var ' + userPlaneVar + ' = undefined;', '        ' + profFreeVar + ' = false;', '        if (!isQueryEmpty(context, definition.' + profBoxOf[f.fid] + '))', '        {',
              '            if (!' + fnName + '_profileFits(context, definition.' + profBoxOf[f.fid] + ', ' + ownPl + ', ' + specTxt + '))',
              '                ' + profFreeVar + ' = true;', '            else', '            {',
              '                const ' + P + 'up = ' + fnName + '_userProfile(context, definition.' + profBoxOf[f.fid] + ', ' + ownPl + ', ' + specTxt + ', ' + jsq(f.name) + ', ["' + profBoxOf[f.fid] + '"]);',
              '                ' + userVar + ' = ' + P + 'up.pos;', '                ' + userPlaneVar + ' = ' + P + 'up.plane;', '            }', '        }');
          }
        }
      }
      if (szSk && szSk.role === 'profile' && mcLines) {
        var mE = /FN_skEnt\(context, id \+ "([^"]+)", EntityType\.EDGE, "([^"]+)"\)/.exec(mcLines.join('\n')), mV = /FN_skEnt\(context, id \+ "([^"]+)", EntityType\.VERTEX, "([^"]+)"\)/.exec(mcLines.join('\n'));
        if (mE && /0 \* inch, 0 \* inch, 0 \* inch/.test(mcLines.join('\n'))) profMcInfo = { planFid: mE[1], line: mE[2], vertex: mV ? mV[2] : null, sk: szSk };
      }
      // round 54k_b: a sketch drawn on the plan sketch's plane that the sizes do not change (the Steps obstacle) keeps its size and moves with the steps
      if (!szSk && sizePlan && szPlanX && planeOptional && !mcLines && planeKey && planeVarByText[planeKey] && planeVarByText[planeKey].name === szPlanX.f.name) {
        var fo = followPlan(sk, sizePlan.sketches[szPlanX.f.fid], profMcInfo);
        if (!fo.ok) notes.push(f.name + ': it stays where the Part Studio drew it when the sizes change (' + fo.why + ').');
        else {
          followVar = P + 'shift'; needFollow = true;
          bl.push('        var ' + followVar + ' = undefined;', '        if (isQueryEmpty(context, definition.' + skp + '))', '            ' + followVar + ' = vector(' + fo.ex + ' - (' + lenText(fo.cx) + '), ' + fo.ey + ' - (' + lenText(fo.cy) + '));');
          notes.push(f.name + ': it keeps its size and moves with the size variables (left / right it ' + fo.howX + '; front / back it ' + fo.howY + '), so it sits in the same spot of the steps at any size. Picking a plane for it draws it exactly as in the Part Studio. With your own plan outline or side profile picked, draw your own and pick it in the box that uses it.');
        }
      }
      if (szSk) {
        // round 54k: drawn from the size variables (explicit positions; the solver guess and the dimensions are not needed)
        var sb = sizedSketchBody(sk, szSk, userVar, (mcLines && planBoxName) ? planBoxName : null);
        skBody = sb.body;
        if (szSk.ents.some(function (en) { return en.fn === 'skArc'; })) notes.push(f.name + ': its arc(s) keep their ends on the sizes; the middle stays in place between them and keeps its bulge (or, with its own fixed radius dimension, bends to that radius) when the sizes change.');
        if (szSk.ents.some(function (en) { return en.fn === 'skCircle'; })) notes.push(f.name + ': its circle(s) keep their size and their distance from the line they are dimensioned to (else from the nearest size line).');
        notes.push(f.name + ': drawn from the size variables (' + sizedCountText(szSk.ents) + ' placed from the sizes' + (sb.dropped ? ', ' + sb.dropped + ' dimension / equal / parallel constraint(s) of the Part Studio left out' : '') + ').');
      } else (sk.guessDecls || []).forEach(function (g) { bl.push('            var ' + g.name + ' = ' + g.text.replace(/\r?\n\s*/g, ' ') + ';'); });
      if (userPlaneVar) {
        bl.push('            var ' + sk.varName + ';', '            if (' + userPlaneVar + ' is Plane)', '                ' + sk.varName + ' = newSketchOnPlane(context, id + ' + jsq(f.fid) + ', { "sketchPlane" : ' + userPlaneVar + ' });');
        if (mcLines) bl.push('            else if (' + P + 'planeV is Plane)', '                ' + sk.varName + ' = newSketchOnPlane(context, id + ' + jsq(f.fid) + ', { "sketchPlane" : ' + P + 'planeV });');
        bl.push('            else', '                ' + sk.varName + ' = newSketch(context, id + ' + jsq(f.fid) + ', { ' + opt.join(', ') + ' });');
      } else if (followVar) {
        bl.push('            var ' + sk.varName + ';', '            if (' + followVar + ' != undefined)', '            {', '                const ' + P + 'pl = ' + fnName + '_planeOf(context, ' + planeExpr + ');',
          '                ' + sk.varName + ' = newSketchOnPlane(context, id + ' + jsq(f.fid) + ', { "sketchPlane" : plane(' + P + 'pl.origin + ' + followVar + '[0] * ' + P + 'pl.x + ' + followVar + '[1] * cross(' + P + 'pl.normal, ' + P + 'pl.x), ' + P + 'pl.normal, ' + P + 'pl.x) });',
          '            }', '            else', '                ' + sk.varName + ' = newSketch(context, id + ' + jsq(f.fid) + ', { ' + opt.join(', ') + ' });');
      } else if (mcLines) {
        bl.push('            var ' + sk.varName + ';', '            if (' + P + 'planeV is Plane)', '                ' + sk.varName + ' = newSketchOnPlane(context, id + ' + jsq(f.fid) + ', { "sketchPlane" : ' + P + 'planeV });', '            else', '                ' + sk.varName + ' = newSketch(context, id + ' + jsq(f.fid) + ', { ' + opt.join(', ') + ' });');
      } else if (!legacy && isAutoInnerSketch && planBoxName) {
        needMove = true;
        bl.push('            const ' + P + 'movedPl = ' + fnName + '_movedSketchPlane(context, ' + planeExpr + ');',
          '            var ' + sk.varName + ' = ' + P + 'movedPl is Plane ? newSketchOnPlane(context, id + ' + jsq(f.fid) + ', { "sketchPlane" : ' + P + 'movedPl }) : newSketch(context, id + ' + jsq(f.fid) + ', { ' + opt.join(', ') + ' });');
      } else bl.push('            var ' + sk.varName + ' = newSketch(context, id + ' + jsq(f.fid) + ', { ' + opt.join(', ') + ' });');
      // round 56: a dimension of the kept sketch ticked Adjustable reads its box (the box starts at the saved value)
      var dimRows = fx.rows.filter(function (r) { return r.isSketchDim && r.expose && sketchDimCanTick(r) && !(typeof handledSzDimKeys !== 'undefined' && handledSzDimKeys[r.key]); });
      if (dimRows.length && szSk) notes.push(f.name + ': it is drawn from the cabinet sizes, so its own dimensions are not used and the Adjustable ticks on them (' + dimRows.map(function (r) { return r.label; }).join(', ') + ') do nothing.');
      else if (dimRows.length) {
        var dcalls = sizeCallsOf(skBody), dout = '', dat = 0, made = [];
        dcalls.forEach(function (c) {
          if (c.fn !== 'skConstraint') return;
          var idq = /^"((?:[^"\\]|\\.)*)"$/.exec(c.args[1] || ''), row = idq && dimRows.filter(function (r) { return r.key === 'sketchDim:' + idq[1]; })[0];
          if (!row) return;
          var pn = P + 'dim' + idq[1].replace(/[^A-Za-z0-9]/g, '');
          var dl = scalarDecl('definition.' + pn, row, row.cls, jsq(row.label));
          if (!dl) return;
          params.push.apply(params, dl); pcount++; made.push(row.label);
          var ents = parseMapEntries((c.args[2] || '{}').trim().slice(1, -1)).map(function (e) { return e.key ? jsq(e.key) + ' : ' + (e.key === row.dimParam ? 'definition.' + pn : e.value) : e.value; });
          dout += skBody.slice(dat, c.s) + 'skConstraint(' + c.args[0] + ', ' + c.args[1] + ', { ' + ents.join(', ') + ' });'; dat = c.e;
        });
        skBody = dout + skBody.slice(dat);
        if (made.length) notes.push(f.name + ': ' + made.length + ' dimension box(es) on the preset (' + made.join(', ') + '); each starts at the saved value and the sketch is solved with it.');
      }
      if (!legacy) skBody = rectanglesAsLines(skBody, notes, f.name);
      if (!legacy && !szSk && !(szPlanX && szPlanX.f.fid === f.fid)) {
        if (!(szProfX && szProfX.f.fid === f.fid) && skBody.indexOf('skConstraint') >= 0) {
          var extCalls = sizeCallsOf(skBody), extOut = '', extAt = 0, extChanged = false;
          extCalls.forEach(function (c) {
            if (c.fn !== 'skConstraint') return;
            var mp = (c.args[2] || '').trim();
            if (!/"external(?:First|Second|Entity1|Entity2)"/.test(mp)) return;
            var ents = parseMapEntries(mp.slice(1, -1)), cChanged = false;
            var newEnts = ents.map(function (e) {
              if (!/^external(?:First|Second|Entity1|Entity2)$/.test(e.key || '')) return e.key ? (jsq(e.key) + ' : ' + e.value) : e.value;
              var inl = inlineQueries(e.value || '', f.qdefs);
              var els = queryElements(inl), nels = [], eChanged = false;
              els.forEach(function (el) {
                var t = extTies.byKey[el.replace(/\s+/g, '')];
                if (t) { nels.push(declareOutsideTie(t)); eChanged = true; } else nels.push(el);
              });
              if (eChanged) { cChanged = true; return jsq(e.key) + ' : ' + (nels.length === 1 ? nels[0] : ('qUnion([' + nels.join(', ') + '])')); }
              return jsq(e.key) + ' : ' + e.value;
            });
            if (cChanged) { extOut += skBody.slice(extAt, c.s) + 'skConstraint(' + c.args[0] + ', ' + c.args[1] + ', { ' + newEnts.join(', ') + ' });'; extAt = c.e; extChanged = true; }
          });
          if (extChanged) skBody = extOut + skBody.slice(extAt);
        }
        var planOwnG = planBoxName ? ('!isQueryEmpty(context, definition.' + planBoxName + ')') : 'false';
        var upgG = upgradeSecondarySketchConstraints(skBody, fnName, planeExpr, inc.slice(0, fi).map(function (y) { return y.f; }), szPlanX ? szPlanX.f.fid : null, planOwnG);
        skBody = upgG.body;
        if (upgG.usedEdge) needSketchEdge = true;
      }
      skBody = stripUnusedQueryVars(skBody);
      skBody = rewritePartStudioExpr(skBody);
      skBody.split(/\r?\n/).forEach(function (l) { if (l.trim()) bl.push('            ' + l.trim()); });
      if (!szSk && (sk.guessDecls || []).length) notes.push(f.name + ': the sketch solver\'s starting positions (' + sk.guessDecls.map(function (g) { return g.name; }).join(', ') + ') were found in the pasted code and are copied into the preset, so the sketch is drawn exactly as in your Part Studio.');
      var gm = sk.geometry || {};
      if ((sk.guessMissing || []).length) notes.push(f.name + ': the code asks the sketch solver for starting positions (' + sk.guessMissing.join(', ') + ') but they are not in the pasted text, so they could not be copied.');
      if (gm.noCoords && gm.noCoords.length) {
        var nc = gm.noCoords.slice(0, 4).join(', ') + (gm.noCoords.length > 4 ? ', ...' : '');
        if ((sk.guessDecls || []).length) notes.push(f.name + ': ' + gm.noCoords.length + ' sketch line / point / circle(s) (' + nc + ') have no position in the drawing code; they get their positions from the starting positions copied into the preset.');
        else notes.unshift('PROBLEM: the sketch "' + f.name + '" has ' + gm.noCoords.length + ' line / point / circle(s) with no position in the code (' + nc + '). Their positions were in a solver starting guess that is not in the pasted text, so the preset would draw them collapsed and the sketch would have no closed shape. Paste the complete Show code (all of it, top to bottom) and make the preset again.');
      }
      bl.push('        }');
      if (!legacy) {
        var dxfInfo = findDxfToOriginFor(f, opts.features.map(function (x) { return x.f; }));
        if (dxfInfo) {
          plainUsed = true;
          emitDxfToOriginLines(f, dxfInfo).forEach(function (l) { bl.push(l); });
          notes.push(f.name + ': moved in place with ' + dxfInfo.df.name + (dxfInfo.angDeg != null ? (' (turned ' + dxfInfo.angDeg + ' deg)') : '') + ' so constraints to it land in the right place.');
        }
      }
      var skGates = null;
      if (!legacy && !(szPlanX && szPlanX.f.fid === f.fid) && !(szProfX && szProfX.f.fid === f.fid) && !profBoxOf[f.fid]) {
        var gateList = [], allCheckbox = true;
        for (var ci = fi + 1; ci < inc.length; ci++) {
          var cx = inc[ci], cf = cx.f;
          var refs = false;
          if (cf.sketchLike) {
            if (((cf.sketch && cf.sketch.body) || '').indexOf(f.fid) >= 0 || (cf.raw || '').indexOf(f.fid) >= 0) { allCheckbox = false; break; }
            continue;
          }
          (cf.entries || []).forEach(function (e) { if (inlineQueries(e.value || '', cf.qdefs).indexOf(f.fid) >= 0) refs = true; });
          if (!refs && (cf.raw || '').indexOf(f.fid) >= 0) refs = true;
          if (refs) {
            var cmode = cx.suppressionMode || (cf.dynamicSuppression ? 'dynamic' : (cf.suppressed ? 'checkbox' : 'none'));
            if (cmode !== 'checkbox') { allCheckbox = false; break; }
            var gpn = 'p' + (ci + 1) + '_enabled';
            if (gateList.indexOf(gpn) < 0) gateList.push(gpn);
          }
        }
        if (allCheckbox && gateList.length) skGates = gateList;
      }
      var skSuppMode = fx.suppressionMode || (f.dynamicSuppression ? 'dynamic' : (f.suppressed ? 'checkbox' : 'none'));
      if (!legacy && skSuppMode !== 'none') {
        var swr = plainSuppWrap(fx, f, P, bl);
        if (swr) { body.push(swr.lines.join('\n')); swr.decl.forEach(function (d) { params.push(d); }); pcount++; if (swr.dyn) needSuppMode = true; }
        else body.push(bl.join('\n'));
      } else if (skGates) {
        var skCond = skGates.map(function (g) { return 'definition.' + g; }).join(' || ');
        body.push('        if (' + skCond + ')\n        {\n' + bl.map(function (l) { return '    ' + l; }).join('\n') + '\n        }');
      } else {
        body.push(bl.join('\n'));
      }
      return;
    }
    if (f.isStd && f.fn !== 'assignVariable') {
      var bodyBefore = body.length;
      plainStep(fx, fi, P);
      // Suppression dropdown: a copied plain Onshape feature can get the same Include checkbox / Auto-Force on-off box
      var pSuppMode = fx.suppressionMode || (f.dynamicSuppression ? 'dynamic' : (f.suppressed ? 'checkbox' : 'none'));
      if (body.length > bodyBefore && !legacy && pSuppMode !== 'none') {
        var plines = String(body[body.length - 1]).split('\n'), pwr = plainSuppWrap(fx, f, P, plines);
        if (pwr) { body[body.length - 1] = pwr.lines.join('\n'); pwr.decl.forEach(function (d) { params.push(d); }); pcount++; if (pwr.dyn) needSuppMode = true; }
      }
      return;
    }
    if (f.ns) usedNs[f.ns] = true;
    fx.rows.forEach(function (row) {
      if (row.hidden && f.fn === 'assignVariable') return; // round 54k_e: a Variable feature is written as just its name and value
      var val, pname = P + row.key, lab = jsq(row.label);
      if (!legacy && f.fn === 'cabinetShape' && row.key === 'roomRef' && row.kind === 'query') {
        // round 54k_e: the room is matched by name in the target Job Settings; this box is only for the case no room has that name
        roomBoxName = P + 'roomBox';
        params.push('annotation { "Name" : ' + jsq('Room marker (leave empty: the room is found by name in the Job Settings' + (roomUseOf(fx) ? ', "' + roomUseOf(fx) + '"' : '') + '; pick a room marker only if no room there has that name)') + ', "Filter" : ' + filterFor('roomRef') + ' }', 'definition.' + roomBoxName + ' is Query;');
        val = 'definition.' + roomBoxName; pcount++;
      } else if (row.kind === 'query') {
        var qs = queryStatus(row, includedFids, allFids), exp = isExposed(row, qs);
        var innerTxt = qs.inn.map(function (x) { return x; });
        if (exp) {
          params.push('annotation { "Name" : ' + lab + ', "Filter" : ' + filterFor(row.key) + ' }', 'definition.' + pname + ' is Query;');
          if (!innerTxt.length && row.key !== 'roomRef') guards.push('if (isQueryEmpty(context, definition.' + pname + '))', '    throw regenError(' + jsq(row.label + ': pick it first (a similar sketch line / face in this model).') + ', ["' + pname + '"]);');
          val = innerTxt.length ? 'qUnion([' + innerTxt.join(', ') + ', definition.' + pname + '])' : 'definition.' + pname;
          pcount++;
        } else if (f.fn === 'cabinetShape' && row.key === OUTLINE_KEY_OF[shapeFromOf(fx.rows)] && qs.status === 'baked' && redrawnSketchesOf(qs.inn, inc, fi).length) {
          // round 54: the plan outline = the closed region(s) of the sketch this preset just drew again (see OUTLINE_KEY_OF above)
          var rs = redrawnSketchesOf(qs.inn, inc, fi), rq = 'qUnion([' + rs.map(function (r) { return 'qSketchRegion(id + ' + jsq(r.x.f.fid) + ', true)'; }).join(', ') + '])';
          var rv = 'p' + (fi + 1) + '_' + row.key + 'Q', bx = pname + 'Box', skNames = rs.map(function (r) { return r.x.f.name; }).join(' / ');
          var boxLab = legacy ? f.name + ' - ' + OUTLINE_LABEL[row.key] + ' (normally leave empty: the closed shape of the sketch ' + skNames + ' is used)' : 'Your ' + OUTLINE_LABEL[row.key].toLowerCase().replace(/^plan outline$/, 'plan outline') + ' - pick the closed face of your ' + (row.key === 'plan' ? 'plan sketch (the cabinet seen from above)' : OUTLINE_LABEL[row.key].toLowerCase() + ' sketch');
          paramsCustom.push('annotation { "Name" : ' + jsq(boxLab) + ', "Filter" : ' + filterFor(row.key) + ' }', 'definition.' + bx + ' is Query;');
          if (!legacy) guards.push('if (!definition.useSavedSketch && isQueryEmpty(context, definition.' + bx + '))', '    throw regenError(' + jsq(boxLab.replace(/ - pick.*$/, '') + ': pick the closed face of your sketch in that box (or set Use saved sketches to Yes).') + ', ["' + bx + '"]);');
          hiddenCustom.push(bx);
          // round 54h: optional - the side of the picked outline that is the front
          var fpn = pname + 'Front';
          paramsCustom.push('annotation { "Name" : ' + jsq(legacy ? f.name + ' - Front line (optional: the side of your outline that is the front)' : 'Front line (optional) - the line of your plan outline that is the front of the cabinet') + ', "Filter" : EntityType.EDGE, "MaxNumberOfPicks" : 1 }', 'definition.' + fpn + ' is Query;');
          hiddenCustom.push(fpn);
          pcount++;
          var sid = jsq(rs[0].x.f.fid), sq = rs.map(function (r) { return 'qSketchRegion(id + ' + jsq(r.x.f.fid) + ', false)'; }).join(', ');
          var cnt = function (kind) { return 'size(evaluateQuery(context, qUnion([' + rs.map(function (r) { return 'qCreatedBy(id + ' + jsq(r.x.f.fid) + ', EntityType.' + kind + ')'; }).join(', ') + '])))'; };
          shapeMove = { planVar: rv, userVar: rv + 'User', ownQ: 'qUnion([' + sq + '])', keyName: row.key, frontPick: 'definition.' + pname + 'Front', ownFaces: 'p' + (fi + 1) + '_ownFacesQ', keys: [], vars: {} };
          pre.push('const ' + rv + 'User = !isQueryEmpty(context, definition.' + bx + ');');
          pre.push('var ' + rv + ' = definition.' + bx + ';',
            'if (isQueryEmpty(context, ' + rv + '))', '    ' + rv + ' = ' + rq + ';',
            // same sketch id, all regions (the inner-loop filter is not needed: Cabinet Shape takes the biggest region)
            'if (isQueryEmpty(context, ' + rv + '))', '    ' + rv + ' = qUnion([' + sq + ']);',
            'if (isQueryEmpty(context, ' + rv + '))',
            '    throw regenError(' + jsq(f.name + ': the sketch ' + skNames + ' has no closed shape to use as the ' + OUTLINE_LABEL[row.key].toLowerCase() + ' (it made ') + ' ~ ' + cnt('EDGE') + ' ~ " sketch edge(s) and " ~ ' + cnt('FACE') + ' ~ ' + jsq(' region(s)). Close its lines, or pick the ' + OUTLINE_LABEL[row.key].toLowerCase() + ' (a closed sketch region) in the "' + OUTLINE_LABEL[row.key] + '" box.') + ', ["' + bx + '"]);');
          val = rv;
          rs.forEach(function (r) {
            var g2 = r.x.f.sketch.geometry || {};
            if (!(g2.noCoords && g2.noCoords.length) && g2.loops < 1 && !g2.hasConstraints) notes.unshift('PROBLEM: the sketch "' + r.x.f.name + '" has no closed loop with real coordinates in its drawing code (' + (g2.segs || 0) + ' line(s), ' + (g2.openEnds || 0) + ' open end(s)), so Cabinet Shape would have no ' + OUTLINE_LABEL[row.key].toLowerCase() + '.');
            if (!sketchHasClosedShape(r.x.f.sketch)) notes.push(f.name + ': the drawing code of "' + r.x.f.name + '" does not show a closed shape (no rectangle / circle / 3+ lines). If the preset says it has no closed shape, pick the ' + OUTLINE_LABEL[row.key].toLowerCase() + ' in the box.');
          });
        } else if (f.fn === 'cabinetObstacle' && row.key === 'obstacle' && qs.status === 'baked' && redrawnSketchesOf(qs.inn, inc, fi).length) {
          // round 54j: the obstacle is the closed region of the sketch this preset just drew again (same as the plan outline)
          var rsO = redrawnSketchesOf(qs.inn, inc, fi);
          var rqO = 'qUnion([' + rsO.map(function (r) { return 'qSketchRegion(id + ' + jsq(r.x.f.fid) + ', true)'; }).join(', ') + '])';
          var rvO = 'p' + (fi + 1) + '_' + row.key + 'Q', bxO = pname + 'Box';
          var skO = rsO.map(function (r) { return r.x.f.name; }).join(' / ');
          var boxLabO = f.name + ' - Obstacle sketch (normally leave empty: the closed shape of the sketch ' + skO + ' is used)';
          paramsCustom.push('annotation { "Name" : ' + jsq(boxLabO) + ', "Filter" : ' + filterFor(row.key) + ' }', 'definition.' + bxO + ' is Query;');
          hiddenCustom.push(bxO);
          pcount++;
          var sqO = rsO.map(function (r) { return 'qSketchRegion(id + ' + jsq(r.x.f.fid) + ', false)'; }).join(', ');
          var cntO = function (kind) { return 'size(evaluateQuery(context, qUnion([' + rsO.map(function (r) { return 'qCreatedBy(id + ' + jsq(r.x.f.fid) + ', EntityType.' + kind + ')'; }).join(', ') + '])))'; };
          pre.push('var ' + rvO + ' = definition.' + bxO + ';',
            'if (isQueryEmpty(context, ' + rvO + '))', '    ' + rvO + ' = ' + rqO + ';',
            'if (isQueryEmpty(context, ' + rvO + '))', '    ' + rvO + ' = qUnion([' + sqO + ']);',
            'if (isQueryEmpty(context, ' + rvO + '))',
            '    throw regenError(' + jsq(f.name + ': the sketch ' + skO + ' has no closed shape to use as the obstacle (it made ') + ' ~ ' + cntO('EDGE') + ' ~ " sketch edge(s) and " ~ ' + cntO('FACE') + ' ~ ' + jsq(' region(s)). Close its lines, or pick the obstacle in the "Obstacle sketch" box.') + ', ["' + bxO + '"]);');
          val = rvO;
          notes.push(f.name + ': the obstacle is the closed shape of the sketch ' + skO + ' this preset draws again. Leave the Obstacle sketch box empty to use that, or pick a region.');
          rsO.forEach(function (r) {
            if (!sketchHasClosedShape(r.x.f.sketch)) notes.push(f.name + ': the drawing code of "' + r.x.f.name + '" does not show a closed shape (no rectangle / circle / 3+ lines). If the preset says it has no closed shape, pick the obstacle in the box.');
          });
        } else if (!legacy && (row.key === 'regions' || row.key === 'ctRegion') && qs.status === 'baked' && redrawnSketchesOf(qs.inn, inc, fi).length) {
          var rsR = redrawnSketchesOf(qs.inn, inc, fi);
          var rqR = 'qUnion([' + rsR.map(function (r) { return 'qSketchRegion(id + ' + jsq(r.x.f.fid) + ', true)'; }).join(', ') + '])';
          var sqR = 'qUnion([' + rsR.map(function (r) { return 'qSketchRegion(id + ' + jsq(r.x.f.fid) + ', false)'; }).join(', ') + '])';
          var rvR = 'p' + (fi + 1) + '_' + row.key + 'Q';
          var skR = rsR.map(function (r) { return r.x.f.name; }).join(' / ');
          var cntR = function (kind) { return 'size(evaluateQuery(context, qUnion([' + rsR.map(function (r) { return 'qCreatedBy(id + ' + jsq(r.x.f.fid) + ', EntityType.' + kind + ')'; }).join(', ') + '])))'; };
          var faultPlane = rsR.map(function (r) { return sketchPlaneParamOf[r.x.f.fid]; }).filter(Boolean);
          var faultArr = faultPlane.length ? '[' + faultPlane.map(jsq).join(', ') + ']' : '[]';
          pre.push('var ' + rvR + ' = ' + rqR + ';',
            'if (isQueryEmpty(context, ' + rvR + '))', '    ' + rvR + ' = ' + sqR + ';',
            'if (isQueryEmpty(context, ' + rvR + '))',
            '    throw regenError(' + jsq(f.name + ': the sketch ' + skR + ' made no closed region (') + ' ~ ' + cntR('EDGE') + ' ~ " sketch edge(s) and " ~ ' + cntR('FACE') + ' ~ ' + jsq(' region(s)). Check that ' + skR + ' solved cleanly or pick its plane.') + ', ' + faultArr + ');');
          val = rvR;
          notes.push(f.name + ' / ' + row.key + ': uses the closed region(s) of ' + skR + ' (with automatic inner-loop fallback).');
        } else if (!legacy && f.fn === 'cabinetCustomPart' && row.key === 'cabinet' && qs.status === 'baked' && shapeFx) {
          var rvC = 'p' + (fi + 1) + '_cabinetQ';
          pre.push('var ' + rvC + ' = ' + (innerTxt.length ? 'qUnion([' + innerTxt.join(', ') + '])' : 'qNothing()') + ';',
            'if (isQueryEmpty(context, ' + rvC + '))',
            '    ' + rvC + ' = qBodyType(qCreatedBy(id + ' + jsq(shapeFx.f.idText || shapeFx.f.fid) + ', EntityType.BODY), BodyType.SOLID);');
          val = rvC;
        } else if (f.fn === 'cabinetShape' && SHAPE_EDGE_KEYS.indexOf(row.key) >= 0 && qs.status === 'baked' && qs.inn.length &&
                   qs.inn.every(function (x) { var d = decodeSketchLinePick(pickText(x)); return d && inc.some(function (y, iy) { return iy < fi && y.f.sketchLike && y.f.fid === d.fid; }); })) {
          // round 54d: each pick is a named line of a sketch this preset redraws: ask for that line of the NEW sketch by name (sketchEntityQuery) and
          // keep the saved pick as a second way to the same line. An empty answer for the front line stops here with a plain message.
          var ev = 'p' + (fi + 1) + '_' + row.key + 'Q', parts = [], names = [];
          qs.inn.forEach(function (x) {
            var d = decodeSketchLinePick(pickText(x)), sname = '';
            inc.forEach(function (y) { if (y.f.sketchLike && y.f.fid === d.fid) sname = y.f.name; });
            parts.push('FN_skEnt(context, id + ' + jsq(d.fid) + ', EntityType.EDGE, ' + jsq(d.entity) + ')', x);
            names.push(sname + ' / ' + d.entity);
          });
          notes.push(f.name + ' / ' + row.key + ': the line pick (' + names.join(', ') + ') is found in the sketch the preset draws again, by the sketch id and the line name (its wireOp step first), and the saved pick is kept as a second way.');
          pre.push('var ' + ev + ' = qUnion([' + parts.join(', ') + ']);');
          if (shapeMove && (row.key === 'faces' || !szPlanX || qs.inn.every(function (x) { var d = decodeSketchLinePick(pickText(x)); return d && d.fid === szPlanX.f.fid; }))) { shapeMove.keys.push(row.key); shapeMove.vars[row.key] = ev; }
          if (row.key === 'faces') pre.push('if (isQueryEmpty(context, ' + ev + '))', '    throw regenError(' + jsq(f.name + ': the front line (the "faces" pick) was not found in the redrawn sketch (looked for ' + names.join(', ') + ').') + ', []);');
          else pre.push('if (isQueryEmpty(context, ' + ev + '))', '    reportFeatureWarning(context, id, ' + jsq(f.name + ': the "' + row.key + '" pick was not found in the redrawn sketch (looked for ' + names.join(', ') + ').') + ');');
          val = ev;
        } else if (f.fn === 'cabinetDoorOrDrawer' && (row.key === 'frontEdge' || row.key === 'eachEdges') && qs.status === 'baked' && qs.inn.length &&
                   qs.inn.every(function (x) { var d = decodeSketchEntityPick(pickText(x)); return d && d.type === 'EDGE' && d.comps.length >= 2 && inc.some(function (y, iy) { return iy < fi && !y.f.sketchLike && y.f.fid === d.fid; }); })) {
          // round 54j: the opening edge is a line of an "opening marker" sketch the Face Frame / Interior made (<tool id>.[blankN.]openMark.opN, line "openingRight" ...).
          // Ask for it by that id and name; the saved pick stays as a second way; a missing one stops with a plain message that names it.
          var oe = [], onames = [];
          qs.inn.forEach(function (x) {
            var d = decodeSketchEntityPick(pickText(x)), tn = '';
            inc.forEach(function (y) { if (!y.f.sketchLike && y.f.fid === d.fid) tn = y.f.name; });
            oe.push(fnName + '_openEdge(context, id + ' + d.comps.map(jsq).join(' + ') + ', ' + jsq(d.entity) + ', ' + x + ', ' + jsq(f.name) + ')');
            onames.push(d.entity + ' (' + tn + (d.comps.length > 3 ? ' ' + d.comps.slice(1, d.comps.length - 2).join(' ') : '') + ')');
          });
          needOpenEdge = true;
          val = 'qUnion([' + oe.join(', ') + '])';
          notes.push(f.name + ' / ' + row.key + ': the opening edge (' + onames.join(', ') + ') is looked up by the id of the marker sketch and its line name, and the saved pick is kept as a second way. If it is not found the preset stops and names it.');
        } else if (f.fn === 'cabinetFaceFrame' && row.key === 'face' && qs.status === 'baked' && shapeFx) {
          // the baked pick names an outline edge NUMBER of the plan sketch ("side0"); in the new Part Studio (even with the sketch drawn
          // again) it can land on the wrong face (an end instead of the front). So it is only trusted when it really is a planar face of
          // one of the cabinet's face blanks; otherwise the frame goes on the outer face of "Face <n> Frame Blank" (n = this frame's number
          // among the frames on this cabinet), found at run time.
          var ffNo = 0;
          for (var qi = 0; qi <= fi; qi++) if (inc[qi].f.fn === 'cabinetFaceFrame') ffNo++;
          var sideNo = -1;
          qs.inn.forEach(function (x) { var o = readSavedString(pickText(x), 'operationId'), sm = o && /(?:^|\.)side(\d+)(?:\.|$)/.exec(o); if (sm && sideNo < 0) sideNo = parseInt(sm[1], 10); });
          val = fnName + '_frontFace(context, id + ' + jsq(shapeFx.f.idText || shapeFx.f.fid) + ', ' + (innerTxt.length ? 'qUnion([' + innerTxt.join(', ') + '])' : 'qNothing()') + ', ' + ffNo + ', ' + sideNo + ')';
          needFront = true;
          if (qs.inn.length >= 2) { val = fnName + '_needFaces(context, ' + val + ', ' + qs.inn.length + ', ' + jsq(f.name) + ')'; needFaces = true; }
        } else {
          val = innerTxt.length ? 'qUnion([' + innerTxt.join(', ') + '])' : 'qNothing()';
          if (f.fn === 'cabinetShape' && row.key === 'faces') {
            var anySk = inc.some(function (y, iy) { return iy < fi && y.f.sketchLike; }), hasFF = inc.some(function (y) { return y.f.fn === 'cabinetFaceFrame'; });
            if (qs.status === 'empty' && hasFF) notes.push(f.name + ' / faces: the Part Studio has NO front line picked (the Faces box is empty), so there is no front line to carry over. Cabinet Shape builds the same way here (every side an end or back), and the Face Frame goes on the face you picked in the Part Studio (found by its side number). To get a real face blank, pick the front line in the Faces box in the Part Studio and make the preset again.');
            else if (qs.status === 'baked' && anySk) notes.unshift('PROBLEM: ' + f.name + ' has a front line pick (Faces) that is not one plain line of a sketch in this preset, so it could not be matched to the sketch the preset draws again. Pick the front line as a single sketch line in the Part Studio, then read the code again.');
          }
          if (qs.ext.length) notes.push(f.name + ' / ' + row.key + ': the original picks were NOT kept (they point into the original model); it is empty.');
        }
        noteNs(val);
      } else if (row.kind === 'pickArray' && f.fn === 'cabinetInterior' && row.key === 'items' && shapeFx) {
        // nothing is built yet when the preset's dialog opens, so there is nothing to pick: each item's rail / stile / face is
        // found at run time in the cabinet the preset just built. An item that cannot be found is skipped with a warning.
        var au = interiorAuto(f, row, pname, includedFids, inc, fi, fnName, notes, noteNs);
        pre.push.apply(pre, au.pre); val = au.value; needAuto = true;
      } else if (row.kind === 'pickArray') {
        var as = arrayStatus(row, includedFids, allFids);
        var ar = (as.status === 'pick' && isExposed(row, as)) ? arrayParam(f, row, pname, tables, notes) : null;
        if (ar) { params.push.apply(params, ar.decl); pre.push.apply(pre, ar.pre); val = ar.value; pcount++; }
        else if (as.status === 'inner') {
          val = inlineQueries(row.text, f.qdefs);
          notes.push(f.name + ' / ' + row.key + ': this list points at geometry made by the tools inside the preset, so it is locked as you built it (' + row.itemCount + ' item' + (row.itemCount == 1 ? '' : 's') + ').' + (as.ext ? ' Some picks in it point outside the preset and will not carry over.' : ''));
        }
        else { val = '[]'; notes.push(f.name + ' / ' + row.key + ': a list with picks was NOT kept (empty); add those picks after the preset if you need them.'); }
      } else if (legacy && f.fn === 'cabinetShape' && row.key === 'roomTyped' && row.kind === 'string' && row.cls.val === '' && roomNames.length && row.keep !== false) {
        val = jsq(roomNames[0]);
        notes.push(f.name + ': room "' + roomNames[0] + '" (from the Job Settings in the pasted code) is typed in for the cabinet' + (roomNames.length > 1 ? '; the code lists ' + roomNames.length + ' rooms, so the first one is used. Change the room on the Cabinet Shape if it is another.' : '.'));
      } else if (!legacy && f.fn === 'cabinetShape' && row.key === 'roomTyped' && row.kind === 'string' && roomUseOf(fx)) {
        // round 54k_e: the cabinet takes the room of the same NAME in the target Job Settings; none by that name = a plain stop asking for a room marker
        var ru = roomUseOf(fx);
        val = jsq(ru); needRoom = true; needJob = true;
        pre.push('const ' + P + 'job = ' + fnName + '_jobNow(context);',
          'if (!' + P + 'job.exists)', '    throw regenError(' + jsq(f.name + ': this Part Studio has no Job Settings above the preset. Add Job Settings first (the cabinet uses its job and rooms).') + ', []);',
          'if (' + (roomBoxName ? 'isQueryEmpty(context, definition.' + roomBoxName + ') && ' : '') + '!' + fnName + '_roomFound(context, ' + jsq(ru) + '))',
          '    throw regenError(' + jsq(f.name + ': the Job Settings here have no room named "' + ru + '". Pick a room marker in the Room marker box, or add a room named "' + ru + '" to the Job Settings.') + (roomBoxName ? ', ["' + roomBoxName + '"]' : ', []') + ');');
        notes.push(f.name + ': the room "' + ru + '" is found by name in the Job Settings of the Part Studio the preset is put in. If no room there has that name the preset stops and asks you to pick a room marker in the Room marker box.');
      } else if (row.keep === false && row.kind !== 'query' && row.kind !== 'pickArray') {
        // "keep" unticked in the page: leave this value out of the call so the tool's own default is used
        return;
      } else if (f.fn === 'assignVariable' && row.key === f.varValueKey && !row.expose && sizePlan && (function () {
        var ne = (f.entries || []).filter(function (en) { return en.key === 'name'; })[0], nm = ne && /^"([^"]*)"$/.exec(ne.value.trim());
        if (!nm) return false;
        var low = nm[1].toLowerCase(), hit = sizePlan.groups.some(function (g) { return g.names.indexOf(low) >= 0; }) && sizeBound(f, low);
        if (hit) { val = 'presetSizes[' + jsq(low) + ']'; notes.push(f.name.replace(/###name = #value/, 'Variable ' + nm[1]) + ': set from the "' + low + '" size (the same one the sketches use, ' + pfx + low + '), so there is no second box for it.'); }
        return hit;
      })()) {
        pcount += 0;
      } else if (row.expose && row.kind === 'enum' && row.canExpose) {
        val = boxFor(pname, row, lab, f.name + ' / ' + row.key);
      } else if (row.expose && f.fn === 'assignVariable' && row.key === f.varValueKey && !scalarDecl('definition.' + pname, row, row.cls, lab)) {
        var vtE = (f.entries || []).filter(function (en) { return en.key === 'variableType'; })[0];
        var vtStr = vtE ? vtE.value : '';
        var fKind = /VariableType\.LENGTH/.test(vtStr) ? 'length' : (/VariableType\.ANGLE/.test(vtStr) ? 'angle' : 'number');
        var evalV = (savedVars && f.varName && savedVars[f.varName] !== undefined) ? savedVars[f.varName] : 0;
        var rawN = fKind === 'length' ? (Number(evalV) / 0.0254) : (fKind === 'angle' ? (Number(evalV) * 180 / Math.PI) : Number(evalV));
        if (!isFinite(rawN)) rawN = 0;
        var synthCls = fKind === 'length' ? { kind: 'length', q: { num: rawN, unit: 'inch' } }
          : (fKind === 'angle' ? { kind: 'angle', q: { num: rawN, unit: 'degree' } }
          : { kind: 'number', val: rawN, q: { num: rawN } });
        var fDecl = scalarDecl('definition.' + pname, { kind: fKind, key: row.key }, synthCls, lab);
        if (fDecl) {
          params.push.apply(params, fDecl);
          val = 'definition.' + pname;
          pcount++;
          if (f.varName) varBox[f.varName] = val;
        } else {
          val = rewritePartStudioExpr(bakedValue(row, f));
          noteNs(val);
        }
      } else if (row.expose && scalarDecl('definition.' + pname, row, row.cls, lab)) {
        params.push.apply(params, scalarDecl('definition.' + pname, row, row.cls, lab));
        val = 'definition.' + pname;
        pcount++;
        if (f.fn === 'assignVariable' && row.key === f.varValueKey && f.varName) varBox[f.varName] = val;
        // round 54k_f: an adjustable Height / Width / Depth ... variable that is one of the sizes the sketches are drawn from: its box drives that size
        // (before, the box only set the variable and the sketches kept the saved size)
        if (f.fn === 'assignVariable' && row.key === f.varValueKey && sizePlan) {
          var sne = (f.entries || []).filter(function (en) { return en.key === 'name'; })[0], snm = sne && /^"([^"]*)"$/.exec(sne.value.trim());
          if (snm && sizePlan.groups.some(function (g) { return g.names.indexOf(snm[1].toLowerCase()) >= 0; }) && sizeBound(f, snm[1].toLowerCase())) {
            sizeOver[snm[1].toLowerCase()] = val;
            notes.push(f.name.replace(/###name = #value/, 'Variable ' + snm[1]) + ': its box also sets the "' + snm[1].toLowerCase() + '" size the sketches are drawn from (so the cabinet follows the box; it wins over a ' + pfx + snm[1].toLowerCase() + ' variable).');
          }
        }
      } else {
        val = rewritePartStudioExpr(bakedValue(row, f));
        noteNs(val);
      }
      if (row.itemRows && typeof val === 'string' && /^\s*\[\s*\{/.test(val)) val = itemBoxes(f, row, val, pname);
      if (typeof val === 'string' && /^\s*\[\s*\{/.test(val)) val = completeItems(val, f.fn, row.key, tables, notes, f.name + ' / ' + row.key);
      if (!legacy && fx === shapeFx && row.key === 'extendParts' && row.itemCount > 0 && typeof val === 'string' && /^\s*\[\s*\{/.test(val) && shapeMove) {
        var extPicks = [];
        var extItems = splitTop(val.trim().slice(1, -1), ',').filter(function (s) { return /^\s*\{/.test(s); });
        for (var ek = 0; ek < extItems.length; ek++) {
          var eMap = parseMapEntries(extItems[ek].trim().slice(1, -1));
          var amtE = eMap.filter(function (x) { return x.key === 'exAmount'; })[0];
          var amtQ = amtE ? quantityOf(amtE.value) : null;
          var amtIn = (amtQ && typeof amtQ.num === 'number' && isFinite(amtQ.num)) ? Math.round(amtQ.num * 10000) / 10000 : 0;
          var dirE = eMap.filter(function (x) { return x.key === 'exDir'; })[0];
          var dirMem = 'AUTO';
          if (dirE && typeof dirE.value === 'string') { var dm = /CabExtendDir\.([A-Z_]+)/.exec(dirE.value); if (dm) dirMem = dm[1]; }
          var flipE = eMap.filter(function (x) { return x.key === 'exFlip'; })[0];
          var flipDef = (flipE && String(flipE.value).trim() === 'true') ? 'true' : 'false';
          var ueDir = localEnum('CabExtendDir', f.ns);
          var epEdge = P + 'ext' + ek + '_edge', epUpTo = P + 'ext' + ek + '_upTo', epAmt = P + 'ext' + ek + '_amount', epDir = P + 'ext' + ek + '_dir', epFlip = P + 'ext' + ek + '_flip';
          var lblPfx = extItems.length > 1 ? 'Extend ' + (ek + 1) + ' - ' : 'Extend face / panel - ';
          params.push(
            'annotation { "Name" : ' + jsq(lblPfx + 'plan line to extend (leave empty: as saved)') + ', "Filter" : EntityType.EDGE, "MaxNumberOfPicks" : 1 }',
            'definition.' + epEdge + ' is Query;',
            'annotation { "Name" : ' + jsq(lblPfx + 'Up to face, plane, point or mate connector (leave empty: as saved)') + ', "Filter" : (EntityType.FACE && GeometryType.PLANE) || EntityType.VERTEX || (EntityType.BODY && BodyType.MATE_CONNECTOR), "MaxNumberOfPicks" : 1 }',
            'definition.' + epUpTo + ' is Query;',
            'annotation { "Name" : ' + jsq(lblPfx + 'Offset past Up to (+ longer, - shorter)') + ' }',
            'isLength(definition.' + epAmt + ', { (inch) : [-1000, ' + amtIn + ', 1000] } as LengthBoundSpec);',
            'annotation { "Name" : ' + jsq(lblPfx + 'Direction') + ', "Default" : ' + ueDir.local + '.' + dirMem + ' }',
            'definition.' + epDir + ' is ' + ueDir.local + ';',
            'annotation { "Name" : ' + jsq(lblPfx + 'Opposite direction') + ', "Default" : ' + flipDef + ' }',
            'definition.' + epFlip + ' is boolean;'
          );
          pcount += 5;
          extPicks.push('{ "exEdge" : definition.' + epEdge + ', "exUpTo" : definition.' + epUpTo + ', "exAmount" : definition.' + epAmt + ', "exDir" : ' + ueDir.conv + '(definition.' + epDir + '), "exFlip" : definition.' + epFlip + ' }');
        }
        var extVar = P + 'extendPartsV';
        pre.push('const ' + extVar + ' = ' + fnName + '_moveExtend(context, id, ' + shapeMove.userVar + ', ' + shapeMove.ownQ + ', ' + shapeMove.planVar + ', ' + shapeMove.frontPick + ', ' + (shapeMove.vars.faces ? shapeMove.vars.faces : 'qNothing()') + ', ' + val + ', [' + extPicks.join(', ') + ']);');
        val = extVar;
        needExtend = true; needMove = true;
      }
      if (fx === shapeFx && row.key === 'profiles' && profFreeVar && szProfX && profBoxOf[szProfX.f.fid] && profRedrawn[szProfX.f.fid] && typeof val === 'string' && /^\s*\[\s*\{/.test(val)) {
        var pfb = profBoxOf[szProfX.f.fid], pfv = P + 'profilesV';
        var savedProfVal = val.replace(/"pRegion"\s*:\s*qUnion\(\[qCompressed\([^)]*\)\]\)/g, '"pRegion" : qSketchRegion(id + ' + jsq(szProfX.f.fid) + ', true)');
        pre.push('const ' + pfv + ' = ' + profFreeVar + ' ? ' + fnName + '_freeProfiles(context, definition.' + pfb + ', ' + (planBoxName ? 'definition.' + planBoxName.replace(/Box$/, 'Front') + ', definition.' + planBoxName : 'qNothing(), qNothing()') + ', ' + savedProfVal + ', ' + jsq(szProfX.f.name) + ', ["' + pfb + '"]) : ' + savedProfVal + ';');
        val = pfv;
      }
      if (fx === shapeFx && row.key === 'profiles' && szProfX && profBoxOf[szProfX.f.fid] && !profRedrawn[szProfX.f.fid] && typeof val === 'string' && /^\s*\[\s*\{/.test(val)) {
        // round 54k: a side profile picked in the box takes the place of the preset's (region and line picks moved onto its lines)
        var pbx = profBoxOf[szProfX.f.fid], pvv = P + 'profilesV';
        pre.push('const ' + pvv + ' = ' + fnName + '_moveProfiles(context, !isQueryEmpty(context, definition.' + pbx + '), definition.' + pbx + ', ' + val + ', ["' + pbx + '"]);');
        val = pvv; needProfile = true; needMove = true;
      }
      if (shapeMove && f.fn === 'cabinetShape' && row.key === 'cornerJoints' && typeof val === 'string' && /^\s*\[\s*\{/.test(val)) {
        // round 54g: the corner points are corners of the sketch the preset draws; with a plan outline picked they move to that outline's corners
        val = fnName + '_moveCorners(context, id, ' + shapeMove.userVar + ', ' + shapeMove.ownQ + ', ' + shapeMove.planVar + ', ' + shapeMove.frontPick + ', ' + shapeMove.ownFaces + ', ' + val + ')';
        needMove = true;
        notes.push(f.name + ' / cornerJoints: the mitered corner picks are corners of the sketch the preset draws. If you pick your own plan outline, each one moves to the corner shared by the two sides that took the place of its two sides (a corner with none is left out, with a warning).');
      }
      if (shapeMove && f.fn === 'cabinetShape' && row.key === 'squareEdges' && typeof val === 'string' && /^\s*\[\s*\{/.test(val)) {
        // v2.19: square-up rows move to matching sides of a user-picked plan outline
        val = fnName + '_moveSquares(context, id, ' + shapeMove.userVar + ', ' + shapeMove.ownQ + ', ' + shapeMove.planVar + ', ' + shapeMove.frontPick + ', ' + shapeMove.ownFaces + ', ' + val + ')';
        needMove = true;
        notes.push(f.name + ' / squareEdges: square-up edges move to matching sides when you pick your own plan outline.');
      }
      if (f.fn === 'cabinetShape' && row.key === 'lineScribes' && typeof val === 'string' && /^\s*\[/.test(val)) {
        var lsParam = P + 'lineScribes';
        var lsDefAmt = 0.5;
        if (/^\s*\[\s*\{/.test(val)) {
          var lsItems0 = splitTop(val.trim().slice(1, -1), ',').filter(function (s) { return /^\s*\{/.test(s); });
          if (lsItems0.length) {
            var lsMap0 = parseMapEntries(lsItems0[0].trim().slice(1, -1));
            var lsAmt0 = lsMap0.filter(function (x) { return x.key === 'amount'; })[0];
            var lsQ0 = lsAmt0 ? quantityOf(lsAmt0.value) : null;
            if (lsQ0 && typeof lsQ0.num === 'number' && isFinite(lsQ0.num)) lsDefAmt = Math.round(lsQ0.num * 10000) / 10000;
          }
        }
        var lsLabel = (fx === shapeFx) ? 'Line scribes' : (f.name + ' - Line scribes');
        params.push(
          'annotation { "Name" : ' + jsq(lsLabel) + ', "Item name" : "Line scribe", "Item label template" : "#lsAmount" }',
          'definition.' + lsParam + ' is array;',
          'for (var item in definition.' + lsParam + ')',
          '{',
          '    annotation { "Name" : "Cabinet shape line(s) (leave empty for saved line)", "Filter" : EntityType.EDGE && GeometryType.LINE }',
          '    item.lsEdges is Query;',
          '    annotation { "Name" : "Scribe" }',
          '    isLength(item.lsAmount, { (inch) : [-100, ' + lsDefAmt + ', 100] } as LengthBoundSpec);',
          '}'
        );
        pcount += 1;
        var uVar = shapeMove ? shapeMove.userVar : 'false';
        var oQ = shapeMove ? shapeMove.ownQ : 'qNothing()';
        var pVar = shapeMove ? shapeMove.planVar : 'qNothing()';
        var fPick = shapeMove ? shapeMove.frontPick : 'qNothing()';
        var oFaces = shapeMove ? shapeMove.ownFaces : 'qNothing()';
        val = fnName + '_moveScribes(context, id, ' + uVar + ', ' + oQ + ', ' + pVar + ', ' + fPick + ', ' + oFaces + ', ' + val + ', definition.' + lsParam + ')';
        needMove = true;
        notes.push(f.name + ' / lineScribes: adjustable Line scribes list in the preset dialog (pre-filled with saved scribes; pick lines, change amounts, add or remove).');
      }
      if (typeof val === 'string') val = rewritePartStudioExpr(val);
      // round 54b: drop values a Feature Studio cannot use (PartStudioData / the Part Studio's "build", or any other name this studio does not define)
      var preNames = [];
      pre.forEach(function (l) { var pm = /\b(?:var|const)\s+([A-Za-z_]\w*)/.exec(l); if (pm) preNames.push(pm[1]); });
      var bad = unsafeCallValue(val, Object.keys(tables && tables.enums || {}), preNames.concat(['presetSizes', fnName + '_frontFace', fnName + '_autoRef', fnName + '_isKind', fnName + '_moveCorners', fnName + '_moveSquares', fnName + '_moveScribes', fnName + '_note'].concat(shapeMove ? [shapeMove.ownFaces] : [])));
      if (bad.length) {
        var names = bad.map(function (u) { return u.name; }).filter(function (n, i, a) { return a.indexOf(n) === i; }).join(', ');
        if (row.key === 'earlierStudio' || isPartStudioBound(val)) {
          droppedStudio = true;
          notes.push(f.name + ' / ' + row.key + ': the earlier Part Studio pick cannot be used in a preset (it names the original Part Studio\'s "build"). It is left out so the tool default is used.');
        } else {
          notes.push(f.name + ' / ' + row.key + ': this value names "' + names + '", which a Feature Studio does not have. It is left out so the tool default is used.');
        }
        return;
      }
      vals[row.key] = val;
      entryTexts.push(jsq(row.key) + ' : ' + val);
    });
    if (droppedStudio && f.fn === 'cabinetJobSettings') {
      var seenUE = false;
      entryTexts = entryTexts.map(function (e) {
        if (!/^"useEarlier"\s*:/.test(e)) return e;
        seenUE = true;
        return '"useEarlier" : false';
      });
      if (!seenUE) entryTexts.push('"useEarlier" : false');
      vals.useEarlier = 'false';
      notes.push(f.name + ': "Continue numbers from an earlier Part Studio" is left off (its pick cannot carry over; the tool default is off). Turn it on after you insert the preset if you need it, and pick the earlier studio there.');
    }
    if (shapeMove && shapeMove.keys.length) {
      // round 54g: a plan outline picked in the box -> the line picks (drawn on the preset's own sketch) are moved onto that outline's sides by position
      var rolesVar = 'p' + (fi + 1) + '_roles';
      pre.push('const ' + shapeMove.ownFaces + ' = ' + (shapeMove.vars.faces || 'qNothing()') + ';');
      pre.push('var ' + rolesVar + ' = ' + fnName + '_moveRoles(context, id, ' + shapeMove.userVar + ', ' + shapeMove.ownQ + ', ' + shapeMove.planVar + ', ' + shapeMove.frontPick + ', ' + shapeMove.ownFaces + ', { ' + shapeMove.keys.map(function (k) { return jsq(k) + ' : ' + shapeMove.vars[k]; }).join(', ') + ' });');
      shapeMove.keys.forEach(function (k) { pre.push(shapeMove.vars[k] + ' = ' + rolesVar + '.' + k + ';'); });
      if (shapeMove.vars.faces) pre.push('if (' + shapeMove.userVar + ' && isQueryEmpty(context, ' + shapeMove.vars.faces + '))', '    throw regenError(' + jsq(f.name + ': no side of the plan outline you picked could take the front line, so there would be no front. Pick the Front line (the side of your outline that is the front).') + ', []);');
      needMove = true;
      notes.push(f.name + ': the front / end / back line picks are lines of the sketch the preset draws. When you pick your own plan outline in the "' + OUTLINE_LABEL[shapeMove.keyName] + '" box they move onto the sides of that outline. Pick the side that is the front in the optional "Front line" box: the ends and backs follow around the outline in the same order as in the preset. With no Front line picked, the side that faces the same way as the preset\'s front (as the saved sketch sits) is the front. If the line picks cannot be moved the preset stops with the reason and builds nothing.');
    }
    if (f.fn === 'cabinetPanelTool' && vals.panelFaces && /^qUnion\(/.test(vals.panelFaces)) {
      // round 54g: the saved face picks come from the cabinet as first built; in a cabinet of another size / shape one can be missing. An empty answer is
      // reported and the tool is skipped (the rest of the cabinet stays) instead of stopping everything.
      var pfv = P + 'panelFacesQ';
      pre.push('const ' + pfv + ' = ' + vals.panelFaces + ';');
      entryTexts = entryTexts.map(function (e) { return e.indexOf('"panelFaces" :') === 0 ? '"panelFaces" : ' + pfv : e; });
      panelSkip = pfv;
      notes.push(f.name + ': if none of its saved face picks is found in the cabinet this preset builds (another size or shape), the Panel Tool is skipped with a warning instead of stopping the preset.');
    }
    if (f.fn === 'cabinetJobSettings') {
      needJob = true;
      pre.push('const ' + P + 'job = ' + fnName + '_jobNow(context);');
      notes.push(f.name + ': if this Part Studio already has Job Settings (another cabinet preset above this one, or your own), this one is skipped and the cabinet uses the existing one (a message says so). A second Job Settings would stop with "already set up". Put the preset with the Job Settings you want FIRST.');
    }
    if (f.fn) neededCalls.push({ f: f, vals: vals, shapeFrom: shapeFromOf(fx.rows) });
    var call = /^cabinet[A-Za-z0-9_]*$/.test(f.fn || '')
      ? ('{\n            presetStageTool = ' + jsq(f.fn) + ';\n            presetStageDef = {\n                ' + entryTexts.join(',\n                ') + ' };\n            ' + f.callee + '(context, id + ' + jsq(f.idText || f.fid) + ', presetStageDef);\n            presetStageTool = "";\n            presetStageDef = undefined;\n        }')
      : (f.callee + '(context, id + ' + jsq(f.idText || f.fid) + ', {\n            ' + entryTexts.join(',\n            ') + ' });');
    // round 55plain: a tool's own sub-features (Cabinet Shape's own mate connector for the trim stops ...) are made again right before it,
    // as they were, so its picks of them find them (they used to become "pick it first" boxes)
    var ownSubs = (f.subs || []).filter(function (sg) { return sg.callee && !sg.sketchLike; });
    if (ownSubs.length && f.isCustom && !legacy) {
      var subBad = [], okS = inc.slice(0, fi).map(function (y) { return y.f.fid; }).concat([f.fid]);
      inc.slice(0, fi).forEach(function (y) { (y.f.subs || []).forEach(function (sg2) { if (sg2.callee && !sg2.sketchLike) okS.push(sg2.fid); }); });
      var subLines = [];
      ownSubs.forEach(function (sg) { subLines = subLines.concat(plainCallLines(sg, okS, P, function (g, e, out) { var reps = []; out.forEach(function (r) { var t = extTies.byKey[r.text.replace(/\s+/g, '')]; if (t) reps.push(declareOutsideTie(t)); }); if (reps.length) return reps.length === 1 ? reps[0] : ('qUnion([' + reps.join(', ') + '])'); notes.push(f.name + ': its own ' + (sg.name || 'sub-feature') + ' picks something not in this preset (' + e.key + '); it is made with the pick as it was and may find nothing.'); return null; }, subBad)); okS.push(sg.fid); });
      if (!subBad.length) { pre = pre.concat(subLines); plainUsed = true; notes.push(f.name + ': its own ' + ownSubs.map(function (sg) { return sg.name || sg.fid; }).join(', ') + ' (made inside it in the Part Studio) ' + (ownSubs.length > 1 ? 'are' : 'is') + ' made again right before it, as ' + (ownSubs.length > 1 ? 'they were' : 'it was') + '.'); }
      else notes.push(f.name + ': its own ' + ownSubs.map(function (sg) { return sg.name || sg.fid; }).join(', ') + ' could not be copied (' + subBad.join(', ') + ' is only in the Part Studio); its picks of ' + (ownSubs.length > 1 ? 'them' : 'it') + ' become boxes.');
    }
    // round 54k_e: a Variable feature is written as a plain setVariable (the tools read it with getVariable, like the Part Studio's variable)
    if (f.fn === 'assignVariable' && f.varValueKey && vals.name !== undefined && vals[f.varValueKey] !== undefined) call = 'setVariable(context, ' + vals.name + ', ' + vals[f.varValueKey] + ');';
    if (panelSkip) call = 'if (isQueryEmpty(context, ' + panelSkip + '))\n            reportFeatureWarning(context, id, ' + jsq(f.name + ': the face picks saved in the Part Studio were not found in this cabinet, so the Panel Tool was skipped.') + ');\n        else\n            ' + call.replace(/\n/g, '\n    ');
    if (f.fn === 'cabinetJobSettings') call = 'if (' + P + 'job.exists)\n            reportFeatureWarning(context, id, "Job Settings skipped: this Part Studio already has Job Settings" ~ (' + P + 'job.rooms == "" ? "" : " (rooms: " ~ ' + P + 'job.rooms ~ ")") ~ ", so this cabinet uses them.");\n        else\n            ' + call.replace(/\n/g, '\n    ');
    var autoList = (f.fn === 'cabinetInterior' && shapeFx) ? 'list_' + P + 'items' : null;
    var callLines = autoList
      ? ['        if (size(' + autoList + ') == 0)', '            reportFeatureWarning(context, id, ' + jsq(f.name + ': none of its items could be placed (no rail / stile / face found), so it was not run.') + ');', '        else', '            ' + call]
      : ['        ' + call];
    if (f.fn) callLines.push('        ' + fnName + '_collect(context, id + ' + jsq(f.idText || f.fid) + ', ' + jsq(f.name) + ');');
    // round 55plain (every build since the roomFound fix): when the step first works things out (picks to find, rooms to look up ...), a stop in that part says "the preset's own checks before <tool>", so a stop in the
    // tool itself is told apart from a stop in the preset's own lines (before, both said "Preset stopped at Cabinet Shape" and the cause stayed unclear)
    var stageText = f.name + ' (step ' + (fi + 1) + ' of ' + inc.length + ')';
    var stageLines = ['        // ' + f.name];
    if (pre.length) stageLines.push('        presetStage = ' + jsq('the preset\'s own checks before ' + f.name + ' (step ' + (fi + 1) + ' of ' + inc.length + ')') + ';', '        presetStageId = undefined;');
    else stageLines.push('        presetStage = ' + jsq(stageText) + ';', '        presetStageId = id + ' + jsq(f.idText || f.fid) + ';');
    var runStage = pre.length ? ['        presetStage = ' + jsq(stageText) + ';', '        presetStageId = id + ' + jsq(f.idText || f.fid) + ';'] : [];
    var lines = stageLines.concat(pre.map(function (l) { return '        ' + l; })).concat(runStage).concat(callLines);
    // Suppression dropdown on the Make new preset tab (fx.suppressionMode 'none' | 'checkbox' | 'dynamic'); not chosen = as the Part Studio had it
    var suppMode = fx.suppressionMode || (f.dynamicSuppression ? 'dynamic' : (f.suppressed ? 'checkbox' : 'none'));
    if (!legacy && suppMode !== 'none' && (fx.suppressionMode || f.suppressed || f.dynamicSuppression)) {
      var dynText = fx.dynamicSuppressionExpr != null ? fx.dynamicSuppressionExpr : f.dynamicSuppression;
      if (suppMode === 'dynamic' && fx.suppressionMode && !String(dynText || '').trim()) dynText = 'false';
      if (suppMode === 'dynamic' && dynText) {
        needSuppMode = true;
        var spParam = P + 'suppMode';
        var ds2 = dynSuppCondAndLabel(f.name, String(dynText), fx.dynamicSuppressionPolarity || f.dynamicSuppressionPolarity || 'unsuppressed');
        params.push('annotation { "Name" : ' + jsq(ds2.label) + ', "Default" : ' + fnName + 'SuppMode.AUTO, "UIHint" : UIHint.SHOW_LABEL }', 'definition.' + spParam + ' is ' + fnName + 'SuppMode;');
        pcount++;
        var condExpr = ds2.cond || (f.suppressed ? 'false' : 'true');
        var wrapped = ['        if (definition.' + spParam + ' == ' + fnName + 'SuppMode.ON || (definition.' + spParam + ' == ' + fnName + 'SuppMode.AUTO && (' + condExpr + ')))', '        {'].concat(lines.map(function (l) { return '    ' + l; })).concat(['        }']);
        body.push(wrapped.join('\n'));
      } else {
        var enParam = P + 'enabled';
        params.push('annotation { "Name" : ' + jsq(suppCheckboxLabel(fx, f)) + ', "Default" : false }', 'definition.' + enParam + ' is boolean;');
        pcount++;
        var wrappedS = ['        if (definition.' + enParam + ')', '        {'].concat(lines.map(function (l) { return '    ' + l; })).concat(['        }']);
        body.push(wrappedS.join('\n'));
      }
    } else {
      body.push(lines.join('\n'));
    }
  });

  // round 55fix: FN_varValue(name, out, definition): the formula variables the in-between sizes follow, one plain if per variable. The box a variable reads
  // (or its saved value when it has no box) is known only after the step loop, so the text is finished here.
  var varValueLines = [];
  if (sizesIdx >= 0 && sizePlan && sizePlan.groups.some(function (g) { return g.dep; })) {
    varValueLines.push('// round 55fix: the value of a formula variable that an in-between size follows, worked out from the boxes it reads (plain if, no lambdas)',
      'function FN_varValue(name is string, out is map, definition is map)', '{');
    Object.keys(sizeVarFns).forEach(function (k) {
      var ex = sizeVarFns[k].replace(/__VAR_(\w+)__/g, function (w, n) {
        return varBox[n] ? varBox[n] : (typeof savedVarsRef[n] === 'number' ? (varTypeIsLength[n] ? lenText(savedVarsRef[n]) : trim6(savedVarsRef[n])) : 'undefined');
      });
      varValueLines.push('    if (name == ' + jsq(k) + ')', '        return ' + ex + ';');
    });
    varValueLines.push('    return undefined;', '}');
  }
  if (sizesIdx >= 0) body[sizesIdx] = body[sizesIdx].replace('__SIZEOVR__', '{' + Object.keys(sizeOver).map(function (k) { return jsq(k) + ' : ' + sizeOver[k]; }).join(', ') + '}');
  // Dec 23, 2026 (Dinette): profile sizes that are a variable reference in the sketch follow that variable at run time.
  // Placed after the variable's own step when that step comes after the sizes and before the side profile is drawn, so the value is current.
  if (typeof profVarFollow !== 'undefined' && profVarFollow.length && sizesIdx >= 0) {
    var profStageIdx = -1;
    if (szProfX) for (var psi = sizesIdx + 1; psi < body.length; psi++) if (body[psi].indexOf('presetStageId = id + ' + jsq(szProfX.f.fid) + ';') >= 0) { profStageIdx = psi; break; }
    var madeVar = {};
    profVarFollow.sort(function (u, v) { return (u.order || 0) - (v.order || 0); });
    profVarFollow.forEach(function (fw) {
      if (madeVar[fw.name]) return;
      madeVar[fw.name] = true;
      var at = sizesIdx, vIdx = -1;
      if (fw.fid) {
        for (var bi = 0; bi < body.length; bi++) if (body[bi].indexOf('presetStageId = id + ' + jsq(fw.fid) + ';') >= 0) { vIdx = bi; break; }
        if (vIdx > sizesIdx && (profStageIdx < 0 || vIdx < profStageIdx)) {
          at = vIdx;
          while (at + 1 < body.length && !/presetStage = /.test(body[at + 1]) && at + 1 !== profStageIdx) at++;
        }
      } else if (profStageIdx > sizesIdx) {
        at = profStageIdx - 1;
      }
      var guardS = needProfile ? 'definition.profUse == ' + fnName + 'SketchUse.SAVED && ' : '';
      var safeN = fw.name.replace(/[^A-Za-z0-9_]/g, '_');
      var tmp = 'pvFollow_' + safeN;
      var hadVar = 'pvUserHad_' + safeN;
      body[sizesIdx] = '        const ' + hadVar + ' = ' + fnName + '_sizeVar(context, definition.sizePrefix ~ ' + jsq(fw.name) + ') != undefined;\n' + body[sizesIdx];
      var rhsExpr = fw.expr ? fw.expr : ('getVariable(context, ' + jsq(fw.vn) + ')');
      var desc = fw.expr ? ('the formula ' + (fw.rawExpr || fw.expr)) : ('the variable ' + fw.vn);
      var blk = ['        // v2.4: the saved side profile\'s "' + fw.name + '" follows ' + desc + ' (no Side profile box).',
        '        // A size variable ' + pfx + fw.name + ' set above the preset still wins.',
        '        if (' + guardS + '!' + hadVar + ')',
        '        {',
        '            try silent',
        '            {',
        '                const ' + tmp + ' = ' + rhsExpr + ';',
        '                if (isLength(' + tmp + ') && ' + tmp + ' > 0 * meter)',
        '                {',
        '                    presetSizes[' + jsq(fw.name) + '] = ' + tmp + ';',
        '                    setVariable(context, definition.sizePrefix ~ ' + jsq(fw.name) + ', ' + tmp + ');',
        '                }',
        '            }',
        '        }'].join('\n');
      body[at] = body[at] + '\n' + blk;
      notes.push('Side profile: the "' + fw.name + '" size follows ' + desc + ' (no separate Side profile box). A size variable ' + pfx + fw.name + ' set above the preset still wins.');
    });
    for (var ci = 0; ci < body.length; ci++) body[ci] = body[ci].replace(/(^|\n)([ \t]*)const presetSizes = /g, '$1$2var presetSizes = ');
  }
  (function () { var all = body.join('\n') + '\n' + params.join('\n'); var re = /((?:[A-Za-z_]\w*::)+)(?=[A-Za-z_])/g, m; while ((m = re.exec(all)) !== null) usedNs[m[1]] = true; })();
  // imports: the pasted code reaches our tools as "ns::name"; a Feature Studio imports the tool studio plainly, so the ns is
  // dropped everywhere and one plain import line is written per tool studio (path + version are the same ones the Part Studio used).
  var impLines = [], chosen = {}, byPath = {};
  Object.keys(usedNs).forEach(function (ns) {
    var have = (opts.imports || []).filter(function (i) { return i.ns === ns; })[0], path = null, mv = null;
    if (have) { var hp = /path\s*:\s*"([^"]+)"/.exec(have.raw), hv = /version\s*:\s*"([^"]+)"/.exec(have.raw); if (hp && hv) { path = hp[1]; mv = hv[1]; } }
    if (!path) {
      // same document: e<tab>::m<microversion>::  or a longer path that still ends that way (another document: d..::v..::e..::m..)
      var g = /(?:^|::)e([0-9a-f]+)::m([0-9a-f]+)::$/.exec(ns);
      if (g) { path = g[1]; mv = g[2]; notes.push('The import for ' + ns + ' was worked out from the tool names.'); }
    }
    // round 54k_e: the preset will be saved in ANOTHER document than Custom Cabinet Tool: import the tool tab from its saved document version
    // (path = <document>/<version>/<tab>, version = the tab's microversion at that document version) exactly as the Part Studio used it
    var dv = /^d([0-9a-f]+)::v([0-9a-f]+)::e([0-9a-f]+)::m([0-9a-f]+)::$/.exec(ns);
    // round 54k_f: 'auto' (the page) = a tool name d<document>::v<version>::e..::m.. means the tools come from a saved version of another document: import that version
    var useOther = opts.where === 'other' || (opts.where === 'auto' && !!dv);
    if (opts.where === 'auto' && !dv && !(opts.autoSaid)) { opts.autoSaid = true; notes.push('Saving: the tools in the pasted code are not from a saved document version, so the preset uses the tools of the Custom Cabinet Tool document. Save it in a Feature Studio there.'); }
    if (useOther) {
      if (dv) { path = dv[1] + '/' + dv[2] + '/' + dv[3]; mv = dv[4]; notes.push('The tools come from document version ' + dv[2] + ' of Custom Cabinet Tool, so the preset imports that same version (path ' + path + '). It can be saved in any document.'); }
      else if (!opts.toolImports) notes.unshift('PROBLEM: you said the preset will be saved in another document, but this Part Studio is inside Custom Cabinet Tool, so its code has no document version for the tools. Make the preset from a Part Studio in the other document, or choose "Custom Cabinet Tool".');
    }
    if (!(useOther && dv) && tables && tables.toolStudio && tables.studios) {
      // if the path is a tab from another document, use this project's own studio for the same tool, with a known microversion
      var re2 = new RegExp(ns.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([A-Za-z_]\\w*)\\(', 'g'), mt, studio = null;
      while ((mt = re2.exec(body.join('\n'))) !== null) { if (tables.toolStudio[mt[1]]) { studio = tables.toolStudio[mt[1]]; break; } }
      var localPath = studio && tables.studios[studio];
      if (localPath && (!path || !tables.studioVersions || !tables.studioVersions[path] || (tables.studios && Object.keys(tables.studios).some(function (k) { return tables.studios[k] === localPath; }) && path !== localPath))) {
        if (path && path !== localPath) {
          path = localPath;
          mv = (tables.studioVersions && tables.studioVersions[path]) || '';
          notes.push('The tools in the pasted code come from another document (' + ns.replace(/::$/, '') + '). The preset imports this project\'s own tool studio for them instead (' + studio.replace(/^\d+_/, '').replace(/\.fs$/, '').replace(/_/g, ' ') + ').');
        } else if (!path) {
          path = localPath;
          mv = (tables.studioVersions && tables.studioVersions[path]) || '';
          notes.push('The preset imports this project\'s own tool studio (' + studio.replace(/^\d+_/, '').replace(/\.fs$/, '').replace(/_/g, ' ') + ').');
        }
      }
    }
    if (path && (!mv) && tables && tables.studioVersions && tables.studioVersions[path]) mv = tables.studioVersions[path];
    if (!path) { notes.push('No import line found for ' + ns + ' - add one by hand: in the Feature Studio, use Import and pick the Cabinet Case (and Cabinet Openings if you use those tools) tab of this document.'); return; }
    if (!mv) { notes.unshift('PROBLEM: the import of tab ' + path + ' has no version. Onshape will reject it ("Module not found"). In the Feature Studio, delete that import line and use Import to pick the same tab from this document — Onshape fills in the version.'); }
    (byPath[path] = byPath[path] || []).push({ ns: ns, mv: mv });
  });
  // round 55one: opts.toolImports = { <tool tab element id>: { documentId, versionId, microversion } } pins every tool import to that saved
  // version of the tools document, whatever the Part Studio used (a workspace tab of the same document, or an older version). The preset
  // can then live in any document (the panel's presets document). The element id is the tool tab's id, the same in every version.
  if (opts.toolImports) {
    var moved = {};
    Object.keys(byPath).forEach(function (path) {
      var el = path.split('/').pop(), t = opts.toolImports[el];
      if (!t) return;
      var np = t.documentId + '/' + t.versionId + '/' + (t.elementId || el); // t.elementId: the same tool's tab in ANOTHER tools document (ids differ per document)
      byPath[path].forEach(function (x) { x.mv = t.microversion; });
      if (np !== path) notes.push('Tools: the import of tab ' + el + ' is pinned to version ' + t.versionId + ' of document ' + t.documentId + ' (was ' + path + ').');
      moved[np] = (moved[np] || []).concat(byPath[path]); delete byPath[path];
    });
    Object.keys(moved).forEach(function (k) { byPath[k] = moved[k]; });
  }
  Object.keys(byPath).forEach(function (path) {
    var list = byPath[path], use = list[0];
    if (list.length > 1) notes.push('The Part Studio used two different versions of the same tool studio (' + path + '); the preset uses just one. Update all tools in the Part Studio to the newest, then read the code again.');
    chosen[path] = use.mv;
    impLines.push('import(path : "' + path + '", version : "' + use.mv + '");');
  });
  (opts.imports || []).forEach(function (i) {
    if (i.ns === '' && !/^onshape\/std\//.test(i.path || '') && i.raw && !/^onshape\/std\//.test(i.raw.replace(/.*path\s*:\s*"/, '')) ) {
      var l = i.raw.replace(/^export\s+/, ''); if (impLines.indexOf(l) < 0 && /import\(/.test(l)) impLines.push(l);
    }
  });
  var ver = opts.stdVersion || opts.version || '3112';
  // round 55plain: Onshape's own features (extrude, transform ...) live in geometry.fs (which also brings everything common.fs has)
  var code = ['FeatureScript ' + ver + ';', 'import(path : "onshape/std/' + (plainUsed ? 'geometry' : 'common') + '.fs", version : "' + ver + '.0");'];
  if (plainCopied.length) notes.push('Onshape features copied into the preset as they were (same settings, same picks, same place in the order): ' + plainCopied.join(', ') + '. If one of them cannot be made when the preset runs (another size, or your own sketch made it miss what it picked), the cabinet is still built without it and the blue message says "NOT REBUILT" with its name.');
  impLines.forEach(function (l) { code.push(l); });
  code.push('');
  code.push('// Made by the Outback Preset Maker from a Part Studio\'s Show code (' + inc.length + ' tools). To change what the cabinet is,');
  code.push('// build a new Part Studio and make a new preset.');
  Object.keys(enumDecls).forEach(function (n) { code.push(''); code.push(enumDecls[n]); code.push(''); code.push(convFns[n]); });
  if (needFront) {
    code.push('');
    code.push('// the outer, big planar face of the cabinet\'s face blank (what the Face Frame tool needs). Found at run time because the Part Studio');
    code.push('// pick named an outline edge number of the ORIGINAL plan sketch, which can be another edge in a new sketch.');
    var FSL = ["function FN_frontFace(context is Context, shapeId is Id, baked is Query, k is number, side is number) returns Query", "{", "    var blanks = [];", "    var others = [];", "    var all = [];", "    for (var b in evaluateQuery(context, qBodyType(qCreatedBy(shapeId, EntityType.BODY), BodyType.SOLID)))", "    {", "        all = append(all, b);", "        const pa = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetPart\" });", "        if (size(pa) > 0 && pa[0].partType == \"FACE_BLANK\")", "            blanks = append(blanks, b);", "        else", "            others = append(others, b);", "    }", "    if (size(all) == 0)", "        throw regenError(\"The preset found no parts from Cabinet Shape at all. Check the plan outline.\", []);", "    // the Part Studio's pick, when it really is a flat face of one of the blanks (of any Cabinet Shape part when the Part Studio had no face blank)", "    var frontDir;", "    try silent", "    {", "        frontDir = getVariable(context, \"presetFrontDir\");", "    }", "    var bf = [];", "    try silent", "    {", "        bf = evaluateQuery(context, qGeometry(qEntityFilter(baked, EntityType.FACE), GeometryType.PLANE));", "    }", "    if (side < 0 && size(bf) > 0)", "        return qUnion(bf);", "    const pool = size(blanks) > 0 ? blanks : all;", "    if (size(bf) > 0)", "    {", "        var onBlank = true;", "        for (var f in bf)", "        {", "            if (isQueryEmpty(context, qIntersection([qOwnerBody(f), qUnion(pool)])))", "                onBlank = false;", "            else if (frontDir is Vector && dot(evPlane(context, { \"face\" : f }).normal, frontDir) < 0.9)", "                onBlank = false;", "        }", "        if (onBlank)", "            return qUnion(bf);", "    }", "    if (size(blanks) == 0)", "    {", "        // no front line, so no face blank: use the part on the side the Part Studio's Face Frame sat on", "        var sb = [];", "        if (side >= 0)", "        {", "            for (var b in all)", "            {", "                const pa = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetPart\" });", "                if (size(sb) == 0 && size(pa) > 0 && pa[0].edgeIndex == side)", "                    sb = [b];", "            }", "            if (size(sb) == 0)", "                sb = evaluateQuery(context, qBodyType(qCreatedBy(shapeId + (\"side\" ~ side), EntityType.BODY), BodyType.SOLID));", "        }", "        if (size(sb) == 0)", "            throw regenError(\"The preset found no face frame blank (the Cabinet Shape part with the face). Cabinet Shape made \" ~ size(others) ~ \" other part(s) and no face blank: it found no front line (face edge) on the sketch outline, and the part on side \" ~ side ~ \" (where the Part Studio's Face Frame sat) was not found. Check the plan and front line picks.\", []);", "        blanks = [sb[0]];", "        others = [];", "        for (var b in all)", "        {", "            if (isQueryEmpty(context, qIntersection([b, qUnion(blanks)])))", "                others = append(others, b);", "        }", "    }", "    var blank = blanks[0];", "    var named = false;", "    for (var b in blanks)", "    {", "        const na = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetPartName\" });", "        if (size(na) > 0 && na[0] == (\"Face \" ~ k ~ \" Frame Blank\"))", "        {", "            blank = b;", "            named = true;", "        }", "    }", "    if (!named && k == 1)", "    {", "        for (var b in blanks)", "        {", "            const na = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetPartName\" });", "            if (size(na) > 0 && !match(na[0], \"^Face ([2-9]|[1-4][0-9]) Frame Blank$\").hasMatch)", "                blank = b;", "        }", "    }", "    var cen = vector(0, 0, 0) * meter;", "    for (var o in others)", "        cen += evApproximateCentroid(context, { \"entities\" : o });", "    if (size(others) > 0)", "        cen = cen / size(others);", "    var best;", "    var bestD = -1 * meter;", "    var maxA = 0 * meter ^ 2;", "    for (var f in evaluateQuery(context, qGeometry(qOwnedByBody(blank, EntityType.FACE), GeometryType.PLANE)))", "        maxA = max(maxA, evArea(context, { \"entities\" : f }));", "    for (var f in evaluateQuery(context, qGeometry(qOwnedByBody(blank, EntityType.FACE), GeometryType.PLANE)))", "    {", "        if (evArea(context, { \"entities\" : f }) < 0.5 * maxA)", "            continue;", "        const dist = frontDir is Vector ? dot(evPlane(context, { \"face\" : f }).normal, frontDir) * meter : norm(evApproximateCentroid(context, { \"entities\" : f }) - cen);", "        if (dist > bestD)", "        {", "            bestD = dist;", "            best = f;", "        }", "    }", "    if (best == undefined)", "        throw regenError(\"The preset found no flat face on the part for the Face Frame.\", []);", "    return best;", "}"];
    FSL.forEach(function (l) { code.push(l.replace('FN_frontFace', fnName + '_frontFace')); });
  }
  if (needAuto) {
    var AUT = ["function FN_isKind(context is Context, b is Query, want is array) returns boolean", "{",
      "    const pa = getAttributes(context, { \"entities\" : b, \"name\" : \"cabinetPart\" });", "    if (size(pa) == 0)", "        return false;",
      "    for (var w in want)", "    {", "        if (pa[0].partType == w)", "            return true;", "    }", "    return false;", "}", "",
      "function FN_autoRef(context is Context, id is Id, baked is Query, spec is map) returns Query", "{",
      "    const edges = qEntityFilter(baked, EntityType.EDGE);",
      "    if (!isQueryEmpty(context, qSubtraction(baked, edges)))", "        return baked;",
      "    var want = [];",
      "    if (spec.role == \"STILE\")", "        want = [\"STILE\", \"MID_STILE\"];", "    else if (spec.role == \"RAIL\")", "        want = [\"RAIL\", \"MID_RAIL\"];",
      "    if (size(want) == 0)", "        return qNothing();",
      "    // 1. the same numbered member of the same tool as the original pick (the tools name their members m0, m1, ... or s0m1, ...)",
      "    for (var m in spec.members)", "    {",
      "        for (var b in evaluateQuery(context, qBodyType(qCreatedBy(id + m[0] + m[1], EntityType.BODY), BodyType.SOLID)))", "        {",
      "            if (FN_isKind(context, b, want))", "                return qUnion([b, edges]);", "        }", "    }",
      "    // 2. the only part of that kind the preset's tools made", "    var found = [];",
      "    for (var tf in spec.tools)", "    {",
      "        for (var b in evaluateQuery(context, qBodyType(qCreatedBy(id + tf, EntityType.BODY), BodyType.SOLID)))", "        {",
      "            if (FN_isKind(context, b, want))", "                found = append(found, b);", "        }", "    }",
      "    if (size(found) == 1)", "        return qUnion([found[0], edges]);", "    return qNothing();", "}"];
    code.push('');
    code.push('// Interior items: the rail / stile / face each item sits on is found in the cabinet this preset just built (nothing exists to pick before it runs).');
    AUT.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); });
  }
  code.push('');
  code.push('');
  FS_WHY.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); });
  code.push('');
  buildExpectedSettingsFs(fnName, inc.map(function (x) { return x.f && x.f.fn; }), tables).split('\n').forEach(function (l) { code.push(l); });
  // round 54j_d: named lines / points of a redrawn sketch are looked up through FN_skEnt (the sketch's wireOp step first)
  if (needSketchFace) { code.push(''); FS_SKETCHFACE.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needSketchEdge) { code.push(''); FS_SKETCHEDGE.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needMirrorOrigin) { code.push(''); FS_MIRRORORIGIN.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needSplitRef) { code.push(''); FS_SPLITREF.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needMcPlane) { code.push(''); FS_MCPLANE.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needMcMoved) { code.push(''); FS_MCMOVED.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needExtend) { code.push(''); FS_MOVE_EXTEND.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (sizePlan) { code.push(''); (sizePlan.groups.some(function (g) { return g.dep; }) ? FS_SIZES_DEP : FS_SIZES).forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); if (varValueLines.length) { code.push(''); varValueLines.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); } }
  if (needFollow) { code.push(''); FS_FOLLOW.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needProfile) { code.push(''); FS_PROFILE.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needOpenEdge || body.join('\n').indexOf('FN_skEnt(') >= 0) { code.push(''); FS_SKENT.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  code.push('');
  FS_NOTE.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); });
  if (needMove) { code.push(''); code.push('// plan outline picked in the box: the line picks and corner picks of the sketch the preset draws are moved onto its sides / corners (round 54g / 54h)'); FS_MOVE.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needOpenEdge) { code.push(''); code.push('// opening edges of the Face Frame / Interior marker sketches, asked for by id and line name (round 54j)'); FS_OPENEDGE.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needFaces) { code.push(''); FS_NEEDFACES.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needUserSizes) { code.push(''); FS_USERSIZES.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needRoom) { code.push(''); FS_ROOM.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  if (needJob) { code.push(''); FS_JOB.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
  // round 54k_j: per sketch "Saved sketch" / "My own sketch", and ONE reference point for the whole preset, on the reference sketch
  // (the first sketch Cabinet Shape is built from = the plan, Sketch 1; opts.refSketch can name another later). The other sketch builds off it.
  var PS = null;
  if (!legacy && planBoxName && szPlanX && (paramsSaved.length || paramsCustom.length)) {
    var hasProf = !!(szProfX && profBoxOf[szProfX.f.fid]);
    PS = { hasProf: hasProf, useEnum: fnName + 'SketchUse', refEnum: fnName + 'RefPoint', ref: szPlanX, other: hasProf ? szProfX : null,
      refPlane: 'p' + (inc.indexOf(szPlanX) + 1) + '_plane', otherPlane: hasProf ? ('p' + (inc.indexOf(szProfX) + 1) + '_plane') : null,
      planBox: planBoxName, planFront: planBoxName.replace(/Box$/, 'Front'), profBox: hasProf ? profBoxOf[szProfX.f.fid] : null };
    var refBlockAt = -1;
    body.forEach(function (b, i) { if (refBlockAt < 0 && b.indexOf('presetStage = ' + jsq(PS.ref.f.name + ' (step')) >= 0 || (refBlockAt < 0 && b.indexOf('presetStage = "' + PS.ref.f.name + ' (step') >= 0)) refBlockAt = i; });
    PS.blockAt = refBlockAt;
    var otherBlockAt = -1;
    if (PS.hasProf) body.forEach(function (b, i) { if (otherBlockAt < 0 && b.indexOf('presetStage = "' + PS.other.f.name + ' (step') >= 0) otherBlockAt = i; });
    PS.otherAt = otherBlockAt;
    PS.planLines = refBlockAt >= 0 ? sketchLinesOf(body[refBlockAt], sizePlan ? sizePlan.groups : []) : [];
    PS.profLines = (PS.hasProf && otherBlockAt >= 0) ? sketchLinesOf(body[otherBlockAt], sizePlan ? sizePlan.groups : []) : [];
    PS.points = refBlockAt >= 0 ? sketchRefPoints(body[refBlockAt].split('// round 54k_j end')[0], sizePlan ? sizePlan.groups : []) : [];
    var newSkRe = new RegExp('var sketch = newSketch\\(context, id \\+ ' + jsq(PS.ref.f.fid).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ', \\{ "sketchPlane" : ' + PS.refPlane + 'Q, "disableImprinting" : false \\}\\);');
    PS.canPlace = PS.points.length > 0 && refBlockAt >= 0 && newSkRe.test(body[refBlockAt]);
    if (PS.canPlace) {
      var refExpr = PS.points[PS.points.length - 1].expr;
      for (var ri = PS.points.length - 2; ri >= 0; ri--) refExpr = '(definition.planRef == ' + PS.refEnum + '.P' + ri + ' ? ' + PS.points[ri].expr + ' : ' + refExpr + ')';
      PS.refExpr = refExpr;
      var place = ['var ' + PS.refPlane + 'Place = undefined;',
        'if (definition.planUse == ' + PS.useEnum + '.SAVED && !isQueryEmpty(context, definition.planTarget))',
        '    ' + PS.refPlane + 'Place = ' + fnName + '_placePlane(context, ' + fnName + '_basePlane(context, ' + PS.refPlane + 'Q), definition.planTarget, ' + refExpr + ', !isQueryEmpty(context, definition.' + PS.refPlane + '), ' + jsq(PS.ref.f.name) + ', ["planTarget"]);'];
      // round 54k_l: turn the saved plan about its placed point
      place.push('if (definition.planUse == ' + PS.useEnum + '.SAVED && abs(definition.planAngle) > 1e-6 * degree)',
        '    ' + PS.refPlane + 'Place = ' + fnName + '_turnPlane(' + PS.refPlane + 'Place is Plane ? ' + PS.refPlane + 'Place : ' + fnName + '_basePlane(context, ' + PS.refPlane + 'Q), ' + refExpr + ', definition.planAngle);');
      var bt = body[refBlockAt];
      bt = bt.replace(newSkRe, function (m0) {
        return place.join('\n            ') + '\n            var sketch = ' + PS.refPlane + 'Place is Plane ? newSketchOnPlane(context, id + ' + jsq(PS.ref.f.fid) + ', { "sketchPlane" : ' + PS.refPlane + 'Place }) : newSketch(context, id + ' + jsq(PS.ref.f.fid) + ', { "sketchPlane" : ' + PS.refPlane + 'Q, "disableImprinting" : false });';
      });
      // a constraint to something outside the sketch (the origin ...) would pull a placed sketch back: only kept when it is not placed
      bt = bt.split('\n').map(function (l) { return /skConstraint\(sketch,[^\n]*"external(First|Second)"/.test(l) ? l.replace(/^(\s*)(.*)$/, '$1if (!(' + PS.refPlane + 'Place is Plane)) { $2 }') : l; }).join('\n');
      // round 54k_l: mirror (left / right hand) about the placed point: the plan's points are flipped across it; the saved side profile, which
      // stands on a plane worked out from a plan line (that line now runs the other way), is flipped across its own origin so it still faces the front
      PS.mirU = 'p' + (inc.indexOf(szPlanX) + 1) + '_mirU'; PS.mirP = 'p' + (inc.indexOf(szPlanX) + 1) + '_mirProf';
      bt = wrapSketchPoints(bt, function (e) { return fnName + '_mir(' + e + ', ' + PS.mirU + 'On, ' + PS.mirU + ')'; });
      bt = '        const ' + PS.mirU + 'On = definition.planUse == ' + PS.useEnum + '.SAVED && definition.planMirror;\n' +
        '        const ' + PS.mirU + ' = ' + PS.mirU + 'On ? (' + refExpr + ')[0] : 0 * inch;\n' +
        (PS.hasProf ? ('        const ' + PS.mirP + 'On = ' + PS.mirU + 'On && definition.profUse == ' + PS.useEnum + '.SAVED;\n') : '') + bt;
      if (PS.otherAt >= 0) body[PS.otherAt] = wrapSketchPoints(body[PS.otherAt], function (e) { return fnName + '_mir(' + e + ', ' + PS.mirP + 'On, 0 * inch)'; });
      code.push(''); FS_TURN.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); });
      // the reference point is shown as a sketch point of the saved plan
      var solveAt = bt.indexOf('skSolve(sketch);');
      if (solveAt >= 0) bt = bt.slice(0, solveAt) + 'if (definition.planUse == ' + PS.useEnum + '.SAVED) { skPoint(sketch, "presetRefPoint", { "position" : ' + refExpr + ' }); }\n            ' + bt.slice(solveAt);
      body[refBlockAt] = bt;
      needPlace = true;
      code.push(''); FS_PLACE.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); });
    } else notes.push(PS.ref.f.name + ': the preset could not work out its corners, so it cannot be placed by a point (it is drawn where the Part Studio had it).');
    var lineOf = function (arr, name) { var out = []; for (var k = 0; k + 1 < arr.length; k += 2) if (arr[k + 1].indexOf('definition.' + name + ' is ') === 0) out.push(arr[k], arr[k + 1]); return out; };
    var notIn = function (arr, names) { var out = []; for (var k = 0; k + 1 < arr.length; k += 2) { var nm = (/^definition\.(\w+) is /.exec(arr[k + 1]) || [])[1]; if (names.indexOf(nm) < 0) out.push(arr[k], arr[k + 1]); } return out; };
    PS.ownPlan = lineOf(paramsCustom, PS.planBox).concat(lineOf(paramsCustom, PS.planFront)).map(function (l) { return l.replace('"Your plan outline - pick the closed face of your plan sketch (the cabinet seen from above)"', '"Your plan sketch - pick its closed face (the cabinet seen from above); the cabinet is built where it is"'); });
    PS.ownProf = PS.hasProf ? lineOf(paramsCustom, PS.profBox).map(function (l) { return l.replace('"Your side profile - pick the closed face of your side-profile sketch (leave empty to use the saved side profile)"', '"Your side profile sketch - pick its closed face (draw it touching the plan, at an end of it)"'); }) : [];
    PS.savedPlan = lineOf(paramsSaved, PS.refPlane).map(function (l) { return l.replace(/"Name" : "[^"]*"/, '"Name" : "Plane to draw it on (leave empty: the Top plane, or the plane of the point you pick)"'); });
    PS.restSaved = notIn(paramsSaved, PS.hasProf ? [PS.refPlane, PS.otherPlane] : [PS.refPlane]);
    PS.restCustom = notIn(paramsCustom, PS.hasProf ? [PS.planBox, PS.planFront, PS.profBox] : [PS.planBox, PS.planFront]);
    PS.planDflt = 'OWN';
    PS.profDflt = (PS.hasProf && forcedSk.indexOf(PS.other.f.fid) >= 0) ? 'OWN' : 'SAVED';
    PS.dflt = PS.planDflt;
    PS.enumLines = [];
    PS.enumLines.push('');
    PS.enumLines.push('export enum ' + PS.useEnum);
    PS.enumLines.push('{');
    PS.enumLines.push('    annotation { "Name" : "Saved sketch" }');
    PS.enumLines.push('    SAVED,');
    PS.enumLines.push('    annotation { "Name" : "My own sketch" }');
    PS.enumLines.push('    OWN');
    PS.enumLines.push('}');
    if (PS.canPlace) {
      PS.enumLines.push('');
      PS.enumLines.push('export enum ' + PS.refEnum);
      PS.enumLines.push('{');
      PS.points.forEach(function (q, k) { PS.enumLines.push('    annotation { "Name" : ' + jsq(q.label) + ' }'); PS.enumLines.push('    P' + k + (k < PS.points.length - 1 ? ',' : '')); });
      PS.enumLines.push('}');
    }
    // round 54k_l: "Change edges" for the plan and the side profile. Off: every edge as saved (the code is not touched). On, saved sketch: one
    // box per line, starting on its saved role. On, your own sketch: a pick box per role; picked lines get that role, the rest are worked out.
    (function () {
      var shapeAt = -1;
      body.forEach(function (b, i) { if (shapeAt < 0 && /cabinetShape\(context, id \+ /.test(b)) shapeAt = i; });
      if (shapeAt < 0 || !PS.planLines.length) return;
      var PKEYS = ['faces', 'ends', 'finishedEnds', 'backs', 'finishedBacks', 'appliedPanels', 'noneEdges'];
      var PROLE = [['AUTO', '', 'Automatic (Cabinet Shape decides)'], ['FACE', 'faces', 'Face (front)'], ['END', 'ends', 'End'], ['FIN_END', 'finishedEnds', 'Finished end'], ['BACK', 'backs', 'Back'], ['FIN_BACK', 'finishedBacks', 'Finished back'], ['APPLIED', 'appliedPanels', 'Applied panel'], ['NONE', 'noneEdges', 'No part']];
      var QKEYS = ['pFace', 'pEnd', 'pFinEnd', 'pTop', 'pBottom', 'pBack', 'pFinBack', 'pApplied', 'pNone'];
      var QROLE = [['AUTO', '', 'Automatic (Cabinet Shape decides)'], ['FACE', 'pFace', 'Face (step front)'], ['END', 'pEnd', 'End'], ['FIN_END', 'pFinEnd', 'Finished end'], ['TOP', 'pTop', 'Top'], ['BOTTOM', 'pBottom', 'Bottom'], ['BACK', 'pBack', 'Back'], ['FIN_BACK', 'pFinBack', 'Finished back'], ['APPLIED', 'pApplied', 'Applied panel'], ['NONE', 'pNone', 'No part']];
      var PLAIN = { faces: 'Face (front) lines', ends: 'End lines', finishedEnds: 'Finished end lines', backs: 'Back lines', finishedBacks: 'Finished back lines', appliedPanels: 'Applied panel lines', noneEdges: 'No-part lines',
        pFace: 'Face (step front) lines', pEnd: 'End lines', pFinEnd: 'Finished end lines', pTop: 'Top lines', pBottom: 'Bottom lines', pBack: 'Back lines', pFinBack: 'Finished back lines', pApplied: 'Applied panel lines', pNone: 'No-part lines' };
      var st = body[shapeAt];
      // saved roles of the plan lines (the line picks the preset asks for by name) and of the profile lines
      var savedP = {}, savedQ = {}, mv, mm;
      var reV = /var p\d+_(faces|ends|finishedEnds|backs|finishedBacks|appliedPanels|noneEdges)Q = qUnion\(\[([^\n]*)\]\);/g;
      while ((mv = reV.exec(st))) { var r2 = /skEnt\(context, id \+ "([^"]+)", EntityType\.EDGE, "((?:[^"\\]|\\.)*)"\)/g; while ((mm = r2.exec(mv[2]))) if (mm[1] === PS.ref.f.fid) savedP[mm[2]] = mv[1]; }
      var pvAt = st.lastIndexOf('[{ "pFrom"');
      if (pvAt >= 0) {
        var seg = st.slice(pvAt, st.indexOf('\n', pvAt) < 0 ? undefined : st.indexOf('\n', pvAt));
        QKEYS.forEach(function (k) {
          var at = seg.indexOf('"' + k + '" : '); if (at < 0) return;
          var ex = grabExpr(seg, at + k.length + 5);
          (ex.match(/qCompressed\(1\.0,"[^"]*",id\)/g) || []).forEach(function (x) { var d = decodeSketchLinePick(pickText(x)); if (d && d.fid === PS.other.f.fid) savedQ[d.entity] = k; });
          var r3 = /skEnt\(context, id \+ "([^"]+)", EntityType\.EDGE, "((?:[^"\\]|\\.)*)"\)/g, m3; while ((m3 = r3.exec(ex))) if (m3[1] === PS.other.f.fid) savedQ[m3[2]] = k;
        });
      }
      // the Cabinet Shape call reads its edge roles and its profile rows from two variables the preset can change
      var L = st.split('\n'), ci = -1;
      L.forEach(function (l, i) { if (ci < 0 && /presetStageDef = \{/.test(l)) ci = i; });
      if (ci < 0) L.forEach(function (l, i) { if (ci < 0 && /cabinetShape\(context, id \+ /.test(l)) ci = i; });
      var ind = (/^(\s*)/.exec(L[ci]) || ['', ''])[1], orig = {}, origProf = null, bal = function (t) { var d = 0; for (var i = 0; i < t.length; i++) { var c = t[i]; if (c === '(' || c === '[' || c === '{') d++; else if (c === ')' || c === ']' || c === '}') d--; } return d === 0; };
      for (var j = ci + 1; j < L.length; j++) {
        var m4 = /^(\s*)"(faces|ends|finishedEnds|backs|finishedBacks|appliedPanels|noneEdges|profiles)" : (.*?)(,?)$/.exec(L[j]);
        if (m4 && bal(m4[3])) {
          if (m4[2] === 'profiles') { origProf = m4[3]; L[j] = m4[1] + '"profiles" : presetProfRows' + m4[4]; }
          else { orig[m4[2]] = m4[3]; L[j] = m4[1] + '"' + m4[2] + '" : presetPlanEdges[' + jsq(m4[2]) + ']' + m4[4]; }
        }
        if (/^\s*\}(\);|;)\s*$/.test(L[j])) break;
      }
      var PE = fnName + 'EdgeRole', QE = fnName + 'ProfRole', E = PS.useEnum;
      var ins = [];
      ins.push('var presetPlanEdges = { ' + PKEYS.map(function (k) { return jsq(k) + ' : ' + (orig[k] || 'qNothing()'); }).join(', ') + ' };');
      ins.push('if (definition.planUse == ' + E + '.OWN || definition.planEdges)', '{');
      ins.push('    presetPlanEdges = FN_pickRoles(context, presetPlanEdges, { ' + PKEYS.map(function (k) { return jsq(k) + ' : definition.planPick_' + k; }).join(', ') + ' });');
      ins.push('}');
      var profOk = origProf !== null && PS.profLines.length > 0;
      if (profOk) {
        ins.push('var presetProfRows = ' + origProf + ';');
        ins.push('if (definition.profEdges && size(presetProfRows) > 0)', '{');
        ins.push('    var presetProfRow = presetProfRows[0];', '    var presetProfSub = {};');
        ins.push('    for (var presetK in ' + JSON.stringify(QKEYS).replace(/,/g, ', ') + ')', '        presetProfSub[presetK] = presetProfRow[presetK] == undefined ? qNothing() : presetProfRow[presetK];');
        ins.push('    presetProfSub = FN_pickRoles(context, presetProfSub, { ' + QKEYS.map(function (k) { return jsq(k) + ' : definition.profPick_' + k; }).join(', ') + ' });');
        ins.push('    for (var presetK in ' + JSON.stringify(QKEYS).replace(/,/g, ', ') + ')', '        presetProfRow[presetK] = presetProfSub[presetK];', '    presetProfRows[0] = presetProfRow;', '}');
      } else L = L.map(function (l) { return l.replace('"profiles" : presetProfRows', '"profiles" : ' + origProf); });
      L.splice(ci, 0, ins.map(function (l) { return ind + l; }).join('\n'));
      body[shapeAt] = L.join('\n');
      var usedPKeys = PKEYS.filter(function (k) { return orig[k] && orig[k] !== 'qNothing()'; });
      var extraPKeys = PKEYS.filter(function (k) { return usedPKeys.indexOf(k) < 0; });
      PS.edgePlan = ['annotation { "Name" : "Change plan edges (ends, finished ends, backs, extra faces...)", "Default" : false }', 'definition.planEdges is boolean;', 'if (definition.planUse == ' + E + '.OWN || definition.planEdges)', '{'];
      usedPKeys.forEach(function (k) { PS.edgePlan.push('    annotation { "Name" : ' + jsq(PLAIN[k]) + ', "Filter" : EntityType.EDGE }', '    definition.planPick_' + k + ' is Query;'); });
      if (extraPKeys.length) {
        PS.edgePlan.push('    if (definition.planEdges)', '    {');
        extraPKeys.forEach(function (k) { PS.edgePlan.push('        annotation { "Name" : ' + jsq(PLAIN[k]) + ', "Filter" : EntityType.EDGE }', '        definition.planPick_' + k + ' is Query;'); });
        PS.edgePlan.push('    }');
      }
      PS.edgePlan.push('}');
      PS.edgeProf = [];
      if (profOk) {
        PS.edgeProf = ['annotation { "Name" : "Change side profile edges (face, end, finished end, top, bottom, back...)", "Default" : false }', 'definition.profEdges is boolean;', 'if (definition.profEdges)', '{'];
        QKEYS.forEach(function (k) { PS.edgeProf.push('    annotation { "Name" : ' + jsq(PLAIN[k]) + ', "Filter" : EntityType.EDGE }', '    definition.profPick_' + k + ' is Query;'); });
        PS.edgeProf.push('}');
      }
      code.push(''); FS_EDGES.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); });
      if (code.join('\n').indexOf(fnName + '_skEnt(context is Context') < 0) { code.push(''); FS_SKENT.forEach(function (l) { code.push(l.split('FN_').join(fnName + '_')); }); }
      body[shapeAt] = body[shapeAt].split('FN_lineRoles(').join(fnName + '_lineRoles(').split('FN_pickRoles(').join(fnName + '_pickRoles(');
      notes.push('Change edges: the plan and the side profile each have a "Change edges" box. Left off, every edge is as saved. Ticked with the saved sketch: one box per line, starting on its saved role (end, finished end, back ...). Ticked with your own sketch: a pick box per role; the lines you pick get that role, the rest are worked out as before.');
    })();
    // guards: plain words for the choice boxes
    guards = guards.map(function (l) { return l.replace('if (!definition.useSavedSketch && isQueryEmpty(context, definition.' + PS.planBox + '))', 'if (definition.planUse == ' + PS.useEnum + '.OWN && isQueryEmpty(context, definition.' + PS.planBox + '))').replace('Your plan outline: pick the closed face of your sketch in that box (or set Use saved sketches to Yes).', 'Plan (' + PS.ref.f.name + ') is set to My own sketch: pick the closed face of your plan sketch (or choose Saved sketch).'); });
    if (PS.hasProf) guards.push('if (definition.profUse == ' + PS.useEnum + '.OWN && isQueryEmpty(context, definition.' + PS.profBox + '))', '    throw regenError(' + jsq('Side profile (' + PS.other.f.name + ') is set to My own sketch: pick the closed face of your side-profile sketch (or choose Saved sketch).') + ', ["' + PS.profBox + '"]);');
    notes = notes.map(function (n) { return n.replace(/: the first box "Use saved sketches" starts as No\. Then you only pick your own plan outline and your own side profile/, ': Plan (Sketch 1) and Side profile (Sketch 2) start as "My own sketch". Then you only pick your own plan sketch and your own side profile'); });
    notes.push('Plan (Sketch 1) and Side profile (Sketch 2) each have "Saved sketch" / "My own sketch". Saved plan: pick which point of it (a corner) goes on a point you pick in the Part Studio (and a plane); that point shows as a sketch point. The side profile always builds off the plan (saved or yours); your own side profile has to be drawn touching the plan.');
  }
  if (needSuppMode) {
    code.push('', 'export enum ' + fnName + 'SuppMode', '{',
      '    annotation { "Name" : "Auto (dynamic expression)" }', '    AUTO,',
      '    annotation { "Name" : "Force on" }', '    ON,',
      '    annotation { "Name" : "Force off (suppressed)" }', '    OFF', '}');
  }
  code.push('');
  code.push('annotation { "Feature Type Name" : ' + jsq(opts.typeName || presetName) + ', "Feature Type Description" : ' + jsq(opts.description || ('Preset cabinet: runs ' + inc.length + ' tools with their values already set.')) + ' }');
  code.push('export const ' + fnName + ' = defineFeature(function(context is Context, id is Id, definition is map)');
  code.push('    precondition');
  code.push('    {');
  if (PS) {
    params.forEach(function (l) { code.push('        ' + l); });
    var E = PS.useEnum, pc = function (l) { code.push('            ' + l); };
    code.push('        annotation { "Name" : ' + jsq('Plan (' + PS.ref.f.name + ')') + ', "Default" : ' + E + '.' + PS.planDflt + ' }');
    code.push('        definition.planUse is ' + E + ';');
    code.push('        if (definition.planUse == ' + E + '.OWN)');
    code.push('        {');
    PS.ownPlan.forEach(pc);
    code.push('        }');
    code.push('        else');
    code.push('        {');
    if (PS.canPlace) {
      pc('annotation { "Name" : "Point of the saved plan that gets placed (it shows as a sketch point)", "Default" : ' + PS.refEnum + '.P0 }');
      pc('definition.planRef is ' + PS.refEnum + ';');
      pc('annotation { "Name" : "Put that point on (pick a sketch point, a corner or a mate connector; leave empty: the saved spot)", "Filter" : EntityType.VERTEX || (EntityType.BODY && BodyType.MATE_CONNECTOR), "MaxNumberOfPicks" : 1 }');
      pc('definition.planTarget is Query;');
    }
    PS.savedPlan.forEach(pc);
    if (PS.canPlace) {
      pc('annotation { "Name" : "Turn it (degrees, around the placed point; 90, 180, 270 or any angle)" }');
      pc('isAngle(definition.planAngle, { (degree) : [-360, 0, 360] } as AngleBoundSpec);');
      pc('annotation { "Name" : "Mirror it (the other hand: left and right swap, about the placed point)", "Default" : false }');
      pc('definition.planMirror is boolean;');
    }
    code.push('        }');
    (PS.edgePlan || []).forEach(function (l) { code.push('        ' + l); });
    if (PS.hasProf) {
      code.push('        annotation { "Name" : ' + jsq('Side profile (' + PS.other.f.name + ') - it always builds off the plan') + ', "Default" : ' + E + '.' + PS.profDflt + ' }');
      code.push('        definition.profUse is ' + E + ';');
      code.push('        if (definition.profUse == ' + E + '.OWN)');
      code.push('        {');
      PS.ownProf.forEach(pc);
      code.push('        }');
      (PS.edgeProf || []).forEach(function (l) { code.push('        ' + l); });
    }
    PS.restSaved.concat(PS.restCustom).forEach(function (l) { code.push('        ' + l); });
    pcount += 2;
  } else {
  if (paramsSaved.length || paramsCustom.length) {
    notes.unshift('The first box is "Use saved sketches". Yes (the usual way): the preset draws the sketches from the Part Studio, and you only pick a plane for each sketch that is actually in it. No: those plane boxes hide, and the plan outline / front line / your own side profile / obstacle boxes appear so you can use sketches you already drew.');
    params.unshift('annotation { "Name" : "Use saved sketches (yes = the preset draws the Part Studio\'s plan and side sketches, you only pick a plane for each; no = you draw your own plan and side-profile sketches and pick them below)", "Default" : ' + (forcedSk.length ? 'false' : 'true') + ' }', 'definition.useSavedSketch is boolean;');
    pcount++;
  }
  params.forEach(function (l) { code.push('        ' + l); });
  if (paramsSaved.length) {
    code.push('        if (definition.useSavedSketch)');
    code.push('        {');
    paramsSaved.forEach(function (l) { code.push('            ' + l); });
    code.push('        }');
  }
  if (paramsCustom.length) {
    code.push('        if (!definition.useSavedSketch)');
    code.push('        {');
    paramsCustom.forEach(function (l) { code.push('            ' + l); });
    code.push('        }');
  }
  }
  code.push('    }');
  code.push('    {');
  guards.forEach(function (l) { code.push('        ' + l); });
  // round 54f: any failure inside a tool is reported as "Preset stopped at <tool>: <reason>" instead of Onshape's bare "Error regenerating"
  code.push('        var presetStage = "starting";');
  code.push('        var presetStageId = undefined;');
  code.push('        var presetStageTool = "";');
  code.push('        var presetStageDef = undefined;');
  code.push('        try');
  code.push('        {');
  code.push('        ' + fnName + '_noteReset(context);');
  code.push('        setVariable(context, "presetCollectOn", definition.showBuildDetails == true);');
  var hasCabCaseImport = code.some(function (l) { return l.indexOf('fe69c4a464aa738d9c37f58f') >= 0; });
  if (hasCabCaseImport) code.push('        beginCabinetBatch(context);');
  // round 54k_m: Part Studio variables carry on into later features: an earlier preset's own-profile front direction (presetFrontDir) made a later
  // preset facing another way take its face blank's back face for the Face Frame (turned 180 / 270: a 2.75 in stile). Clear it at the start.
  code.push('        setVariable(context, "presetFrontDir", 0);');
  code.push('        setVariable(context, "presetPlanXform", 0);');
  code.push('        setVariable(context, "presetOwnFrontEdge", qNothing());');
  if (PS) {
    var E2 = PS.useEnum;
    if (PS.hasProf) code.push('        definition.' + PS.otherPlane + ' = qNothing();');
    code.push('        if (definition.planUse == ' + E2 + '.SAVED)');
    code.push('        {');
    code.push('            definition.' + PS.planBox + ' = qNothing();');
    code.push('            definition.' + PS.planFront + ' = qNothing();');
    code.push('        }');
    code.push('        else');
    code.push('        {');
    code.push('            definition.' + PS.refPlane + ' = ' + (hiddenSaved.indexOf(PS.refPlane) >= 0 ? 'qNothing()' : ('definition.' + PS.planBox)) + ';');
    if (PS.canPlace) code.push('            definition.planTarget = qNothing();', '            definition.planAngle = 0 * degree;', '            definition.planMirror = false;');
    if (PS.edgePlan && PS.edgePlan.length) code.push('            if (isQueryEmpty(context, definition.' + PS.planFront + ') && !isQueryEmpty(context, definition.planPick_faces))', '                definition.' + PS.planFront + ' = qNthElement(definition.planPick_faces, 0);');
    code.push('        }');
    if (PS.hasProf) {
      code.push('        if (definition.profUse == ' + E2 + '.SAVED)');
      code.push('            definition.' + PS.profBox + ' = qNothing();');
    }
  } else if (paramsSaved.length || paramsCustom.length) {
    code.push('        if (definition.useSavedSketch)');
    code.push('        {');
    hiddenCustom.forEach(function (n) {
      code.push('            definition.' + n + ' = qNothing();');
    });
    code.push('        }');
    code.push('        else');
    code.push('        {');
    hiddenSaved.forEach(function (n) { code.push('            definition.' + n + ' = qNothing();'); });
    code.push('        }');
  }
  // round 54k_i: declared at the top of the body (each sketch is its own { } block, and Cabinet Shape reads it after that block)
  if (profFreeVar) code.push('        var ' + profFreeVar + ' = false;');
  body.forEach(function (b) { code.push(b); });
  if (!legacy && (paramsSaved.length || paramsCustom.length) && (planBoxName || profFreeVar)) {
    // round 54k_i: with your own sketches the preset's copies of the saved sketches were only helpers: they are removed at the end, so only your sketches show
    var refIds = [];
    if (planBoxName && szPlanX) refIds.push('qCreatedBy(id + ' + jsq(szPlanX.f.fid) + ', EntityType.BODY)');
    if (szProfX && profBoxOf[szProfX.f.fid]) refIds.push('qCreatedBy(id + ' + jsq(szProfX.f.fid) + ', EntityType.BODY)');
    if (PS) {
      code.push('        try silent');
      code.push('        {');
      code.push('            if (definition.planUse == ' + PS.useEnum + '.OWN)');
      code.push('                opDeleteBodies(context, id + "presetRefPlan", { "entities" : qCreatedBy(id + ' + jsq(szPlanX.f.fid) + ', EntityType.BODY) });');
      if (PS.hasProf) code.push('            if (definition.profUse == ' + PS.useEnum + '.OWN)', '                opDeleteBodies(context, id + "presetRefProfile", { "entities" : qCreatedBy(id + ' + jsq(szProfX.f.fid) + ', EntityType.BODY) });');
      code.push('        }');
    } else if (refIds.length) {
      code.push('        if (!definition.useSavedSketch)');
      code.push('        {');
      code.push('            try silent');
      code.push('            {');
      code.push('                opDeleteBodies(context, id + "presetRefSketches", { "entities" : qUnion([' + refIds.join(', ') + ']) });');
      code.push('            }');
      code.push('        }');
    }
  }
  if (hasCabCaseImport) code.push('        endCabinetBatch(context, id + "presetBatch");');
  code.push('        ' + fnName + '_noteFlush(context, id);');
  code.push('        }');
  code.push('        catch (presetError)');
  code.push('        {');
  if (hasCabCaseImport) {
    code.push('            try silent');
    code.push('            {');
    code.push('                resetCabinetBatch(context);');
    code.push('            }');
  }
  // round 55plain: debugging aid (diagnostic builds only). A tool the preset runs that fails with a bare "Execution error" keeps its real reason (and the line numbers) in the
  // FeatureScript notices panel, which a re-thrown message hides. Add a Part Studio Variable named presetDebug = true above the preset (or make the
  // preset with the debug option) and the preset throws the caught error as it is, so the panel shows the tool's own error and stack. Off = as before.
  // OFF in the presets the page makes (a preset proven live stays byte for byte what it was); only a diagnostic build (opts.diagnose) has it:
  // diagnose: true = the Part Studio variable presetDebug switches it on, diagnose: 'always' (or the old name debugRethrow) = always rethrows.
  if (opts.diagnose || opts.debugRethrow) {
    var always = opts.diagnose === 'always' || opts.debugRethrow;
    code.push(always ? '            const presetDebug = true;' : '            var presetDebug = false;');
    if (!always) {
      code.push('            try silent');
      code.push('            {');
      code.push('                const presetDebugVar = getVariable(context, "presetDebug");');
      code.push('                presetDebug = presetDebugVar == true || presetDebugVar == 1;');
      code.push('            }');
    }
    code.push('            if (presetDebug)');
    code.push('                throw presetError;');
  }
  code.push('            // nothing half-built is left behind');
  code.push('            try silent');
  code.push('            {');
  code.push('                opDeleteBodies(context, id + "presetCleanup", { "entities" : qCreatedBy(id, EntityType.BODY) });');
  code.push('            }');
  code.push('            throw regenError("Preset stopped at " ~ presetStage ~ ": " ~ ' + fnName + '_whyStep(context, presetError, presetStageId, presetStageTool, presetStageDef), []);');
  code.push('        }');
  code.push('    });');
  // round 54: every pick a tool must have (plan outline, face, obstacle ...) is filled by the code the preset writes
  checkNeededPicks(neededCalls).forEach(function (n) { notes.unshift(n); });
  code = code.map(function (l) { return l.replace(/reportFeatureWarning\(context, id, /g, fnName + '_note(context, '); });
  // round 54k_c: helpers the feature does not call are left out (Onshape "Unused declaration")
  var featAt = -1;
  code.forEach(function (l, i) { if (featAt < 0 && l.indexOf('annotation { "Feature Type Name"') === 0) featAt = i; });
  var renameFn = function (t) { return t.split('FN_skEnt(').join(fnName + '_skEnt(').split('FN_whyStep(').join(fnName + '_whyStep(').split('FN_missingSettings(').join(fnName + '_missingSettings(').split('FN_expectedSettings(').join(fnName + '_expectedSettings(').split('FN_why(').join(fnName + '_why(').split('FN_mcPlaneMoved(').join(fnName + '_mcPlaneMoved(').split('FN_mcPlaneLike(').join(fnName + '_mcPlaneLike(').split('FN_mcPlane(').join(fnName + '_mcPlane('); };
  code = code.map(renameFn);
  if (featAt > 0) code = dropUnusedFunctions(code.slice(0, featAt), code.slice(featAt).join('\n')).concat(PS ? PS.enumLines.concat(['']) : [], [''], code.slice(featAt));
  var finalText = code.join('\n') + '\n';
  finalText = dropUnusedQueryVars(finalText);
  finalText = guardProfDimReads(finalText);
  finalText = addShowBuildDetails(finalText);
  finalText = addFeatureDefaults(finalText);
  if (finalText.indexOf('cabinetPanelTool(') >= 0 && planBoxName) {
    var wpG = wrapPanelToolCode(finalText, fnName, '!isQueryEmpty(context, definition.' + planBoxName + ')');
    if (wpG.used) {
      finalText = wpG.code;
      if (finalText.indexOf('function ' + fnName + '_prepPanelTool(') < 0) {
        finalText = finalText + '\n' + FS_PANELOWN.join('\n').replace(/\bFN_/g, fnName + '_') + '\n';
      }
      notes.push('Panel Tool: under Plan = My own sketch, stale dutchmen/extend picks are filtered and a Panel Tool error is left visible (no fallback panel).');
    }
  }
  finalText = dropUnreachedFunctions(finalText);
  Object.keys(usedNs).forEach(function (ns) { finalText = finalText.split(ns).join(''); });
  // last look: any name the code uses that nothing in it defines (it would only fail later, inside Onshape)
  var undef = undefinedNames(finalText, Object.keys(tables && tables.enums || {}));
  if (/\blookup\s*\(/.test(finalText)) notes.unshift('PROBLEM: the preset still uses lookup(), which only works in a Part Studio. Replace lookup(\'Name\') with getVariable(context, "Name").');
  if (/import\s*\([^)]*version\s*:\s*""/.test(finalText)) notes.unshift('PROBLEM: an import line has an empty version. Onshape will say "Module not found". Delete that line and use Import to pick the Cabinet Case tab of this document.');
  undef.forEach(function (u) { notes.unshift('PROBLEM: the preset code uses "' + u.name + '" (line ' + u.line + ') but nothing defines it. Onshape will reject this preset. Copy the Show code and send it with your question.'); });
  // round 55one: the parameter manifest (every box, default, enum) for the one-call insert, also written at the end of the code
  var manifest = presetManifest(finalText, { madeBy: 'Outback Preset Maker', sizeVars: sizePlan ? sizePlan.groups.map(function (g) { return g.names; }) : [], rooms: roomNames.slice() });
  manifest.problems.forEach(function (pr) { notes.unshift('PROBLEM (one-call insert): ' + pr); });
  if ((opts.where === 'other' || opts.toolImports) && !manifest.canLiveInAnotherDocument) notes.unshift('PROBLEM (one-call insert): the preset is meant for another document, but an import still points at a tab of the same document (' + manifest.imports.filter(function (x) { return !x.crossDocument; }).map(function (x) { return x.path; }).join(', ') + '). Give the tools version (toolImports) or make the preset from a Part Studio that uses a saved tools version.');
  if (opts.manifestInCode !== false) finalText += manifestComment(manifest) + '\n';
  return { code: finalText, notes: notes, fnName: fnName, params: pcount, features: inc.length, undefinedNames: undef, manifest: manifest, plainCopied: plainCopied, plainLeftOut: plainLeftOut };
}

// Interior list inside a preset: returns { pre : [lines that build the list], value : name }.
function interiorAuto(f, row, pname, includedFids, inc, fi, fnName, notes, noteNs) {
  var inner = row.text.trim().slice(1, -1), items = splitTop(inner).map(function (x) { return x.trim(); }).filter(Boolean);
  var v = 'list_' + pname, pre = ['var ' + v + ' = [];'];
  var toolIds = inc.slice(0, fi).filter(function (x) { return !x.f.sketchLike; }).map(function (x) { return jsq(x.f.fid); });
  function memberHints(text) {
    // the member a pick names: "<tool id>[blankN]<sub id ending in m<number>>" followed by clip (face frame) or sk (mid split / split sketches)
    var t = pickText(text), re = /(F[A-Za-z0-9]+_\d+)(?:blank\d+)?([A-Za-z0-9_]*?m\d+)(?:clip|sk)/g, m, out = [], seen = {};
    while ((m = re.exec(t)) !== null) {
      if (includedFids.indexOf(m[1]) < 0) continue;
      var k = m[1] + ':' + m[2]; if (seen[k]) continue; seen[k] = true;
      out.push('[' + jsq(m[1]) + ', ' + jsq(m[2]) + ']');
    }
    return out;
  }
  items.forEach(function (it, k) {
    if (it[0] !== '{') return;
    var ents = parseMapEntries(it.slice(1, -1)).filter(function (e) { return e.key; });
    var get = function (key) { for (var i = 0; i < ents.length; i++) if (ents[i].key === key) return ents[i]; return null; };
    var kindE = get('kind'), boxE = get('refIsBox');
    var isBox = !!boxE && /^true$/.test(boxE.value.trim());
    var role = isBox ? 'BOX' : (kindE && /\.PARTITION\s*$/.test(kindE.value.trim()) ? 'STILE' : 'RAIL');
    var label = 'Interior - item ' + (k + 1) + (kindE ? ' (' + kindE.value.trim().replace(/^.*\./, '').toLowerCase().replace(/_/g, ' ') + ')' : '');
    function spec(txt) { return '{ "role" : ' + jsq(role) + ', "tools" : [' + toolIds.join(', ') + '], "members" : [' + memberHints(txt).join(', ') + '] }'; }
    var refE = get('ref'), exE = get('extraRefs');
    var refTxt = refE ? inlineQueries(refE.value, f.qdefs) : 'qNothing()';
    var exEls = exE ? queryElements(inlineQueries(exE.value, f.qdefs)) : [];
    var lines = ['{', '    const refQ = ' + fnName + '_autoRef(context, id, ' + refTxt + ', ' + spec(refTxt) + ');', '    var extraQ = [];'];
    exEls.forEach(function (el, xi) {
      lines.push('    const ex' + xi + ' = ' + fnName + '_autoRef(context, id, ' + el + ', ' + spec(el) + ');');
      lines.push('    if (isQueryEmpty(context, ex' + xi + '))', '        reportFeatureWarning(context, id, ' + jsq(label + ': one "also add the same to" part was not found in the new cabinet and was left out.') + ');', '    else', '        extraQ = append(extraQ, ex' + xi + ');');
    });
    var parts = [];
    ents.forEach(function (e) {
      if (e.key === 'ref') parts.push('"ref" : refQ');
      else if (e.key === 'extraRefs') parts.push('"extraRefs" : qUnion(extraQ)');
      else { var tx = inlineQueries(e.value, f.qdefs); noteNs(tx); parts.push(jsq(e.key) + ' : ' + tx); }
    });
    noteNs(refTxt);
    lines.push('    if (isQueryEmpty(context, qSubtraction(refQ, qEntityFilter(refQ, EntityType.EDGE))))',
      '        reportFeatureWarning(context, id, ' + jsq(label + ' was skipped: its rail / stile / face was not found in the new cabinet.') + ');',
      '    else', '        ' + v + ' = append(' + v + ', { ' + parts.join(', ') + ' });', '}');
    lines.forEach(function (l) { pre.push(l); });
  });
  notes.push(f.name + ' / ' + row.key + ': the rails / stiles / faces the items sit on are found automatically in the cabinet the preset builds (nothing to pick). Items it cannot find are skipped with a warning on the feature.');
  return { pre: pre, value: v };
}

// a list with picks -> an array parameter in the dialog (one item per pick set); the call gets the list rebuilt at run time
function arrayParam(f, row, pname, tables, notes) {
  var inner = row.text.trim().slice(1, -1);
  var items = splitTop(inner).map(function (x) { return x.trim(); }).filter(Boolean);
  if (!items.length || items[0][0] !== '{') return null;
  var first = parseMapEntries(items[0].slice(1, -1)).filter(function (e) { return e.key; });
  var decl = [], parts = [], hasQ = false;
  var itemSpec = tables && tables.dialogItems && tables.dialogItems[f.fn] && tables.dialogItems[f.fn][row.key];
  decl.push('annotation { "Name" : ' + jsq(f.name + ' - ' + row.key + ' (add one per pick)') + ', "Item name" : "item" }');
  decl.push('definition.' + pname + ' is array;');
  decl.push('for (var item in definition.' + pname + ')');
  decl.push('{');
  first.forEach(function (e) {
    var c = classify(e.value, f.qdefs), lab = jsq(f.name + ' - ' + row.key + ' - ' + (itemSpec && itemSpec.p && itemSpec.p[e.key] && itemSpec.p[e.key].n || e.key)), nm = pname + '_' + e.key, ref = 'item.' + nm, lines = null;
    // round 57: a box the tool sets itself (hidden / read-out: "More than one", "Exactly two") is not a box of the preset; the tool works it out again from How many when it runs
    var internalItem = itemSpec && itemSpec.p && itemSpec.p[e.key] && (itemSpec.p[e.key].h || itemSpec.p[e.key].r);
    if (internalItem && c.kind !== 'query') { parts.push(jsq(e.key) + ' : ' + inlineQueries(e.value, f.qdefs)); return; }
    if (c.kind === 'query') {
      hasQ = true;
      lines = ['annotation { "Name" : ' + lab + ', "Filter" : ' + ((tables.filters && tables.filters[e.key]) || DEFAULT_FILTER) + ' }', ref + ' is Query;'];
    } else {
      var d = (function () {
        if (c.kind === 'length') return ['annotation { "Name" : ' + lab + ' }', 'isLength(' + ref + ', { (inch) : [-1000, ' + trim6(c.q.num) + ', 1000] } as LengthBoundSpec);'];
        if (c.kind === 'angle') return ['annotation { "Name" : ' + lab + ' }', 'isAngle(' + ref + ', { (degree) : [-360, ' + trim6(c.q.num) + ', 360] } as AngleBoundSpec);'];
        if (c.kind === 'int') return ['annotation { "Name" : ' + lab + ' }', 'isInteger(' + ref + ', { (unitless) : [-100000, ' + trim6(c.q.num) + ', 100000] } as IntegerBoundSpec);'];
        if (c.kind === 'number') return ['annotation { "Name" : ' + lab + ' }', 'isReal(' + ref + ', { (unitless) : [-100000, ' + trim6(c.q.num) + ', 100000] } as RealBoundSpec);'];
        if (c.kind === 'bool') return ['annotation { "Name" : ' + lab + ', "Default" : ' + (c.val ? 'true' : 'false') + ' }', ref + ' is boolean;'];
        if (c.kind === 'string') return ['annotation { "Name" : ' + lab + ', "Default" : "' + c.val + '" }', ref + ' is string;'];
        return null;
      })();
      lines = d;
    }
    if (lines) { lines.forEach(function (l) { decl.push('    ' + l); }); parts.push(jsq(e.key) + ' : ' + ref); }
    else parts.push(jsq(e.key) + ' : ' + inlineQueries(e.value, f.qdefs));
  });
  decl.push('}');
  if (!hasQ) return null;
  var v = 'list_' + pname;
  var pre = ['var ' + v + ' = [];', 'for (var item in definition.' + pname + ')', '    ' + v + ' = append(' + v + ', { ' + parts.join(', ') + ' });'];
  notes.push(f.name + ' / ' + row.key + ': becomes a list in the dialog (add one per pick set). Fixed (enum) values in each item copy the first original item.');
  return { decl: decl, pre: pre, value: v };
}

// round 54k_e: a variable feature the kept tools read (lookup('Panel') / #Panel) is kept automatically, its value as ONE box named after it.
// Variables only the sketches read (#Width, #Depth, #Height, #MidHeight) are not kept: the size variables box replaces them.
// sketches whose own dimensions are not used because the preset draws them from the size variables (role 'plan'):
// the Adjustable tick on such a dimension does nothing (the generator says so in a note)
function sizeDrivenSketches(features) {
  var out = {};
  try {
    var forcedSk = [];
    var shp0 = features.filter(function (x) { return x.include && x.f.fn === 'cabinetShape'; })[0];
    if (shp0 && shapeFromOf(shp0.rows) === 'TOP') {
      var shpAt = features.indexOf(shp0);
      var rt0 = function (k) { var r = shp0.rows.filter(function (r2) { return r2.key === k; })[0]; return r ? (r.text ? inlineQueries(r.text, shp0.f.qdefs) : '') + ' ' + (r.els || []).map(pickText).join(' ') : ''; };
      var txt0 = rt0('plan') + ' ' + rt0('profiles');
      features.forEach(function (y, iy) { if (y.include || iy >= shpAt || !y.f.sketchLike || !canRedraw(y.f)) return; if (txt0.indexOf(y.f.fid) >= 0) forcedSk.push(y); });
    }
    var inc = features.filter(function (x) { return (x.include || forcedSk.indexOf(x) >= 0) && x.f.fn !== 'cabinetJobSettings' && (!x.f.sketchLike || canRedraw(x.f)); });
    var shapeFx = inc.filter(function (x) { return x.f.fn === 'cabinetShape'; })[0] || null;
    if (!shapeFx || shapeFromOf(shapeFx.rows) !== 'TOP') return out;
    var szIdx = inc.indexOf(shapeFx), szPlanX = null, szProfX = null;
    var rowText = function (k) { var r = shapeFx.rows.filter(function (r2) { return r2.key === k; })[0]; return r ? (r.text ? inlineQueries(r.text, shapeFx.f.qdefs) : '') + ' ' + (r.els || []).map(pickText).join(' ') : ''; };
    inc.forEach(function (y, iy) { if (iy >= szIdx || !y.f.sketchLike) return; if (!szPlanX && rowText('plan').indexOf(y.f.fid) >= 0) szPlanX = y; });
    inc.forEach(function (y, iy) { if (iy >= szIdx || !y.f.sketchLike || y === szPlanX) return; if (!szProfX && rowText('profiles').indexOf(y.f.fid) >= 0) szProfX = y; });
    if (!szPlanX) return out;
    var sp = planSizeVars(szPlanX, szProfX);
    if (!sp.groups.length) return out;
    Object.keys(sp.sketches).forEach(function (fid) { if (sp.sketches[fid].role === 'plan') out[fid] = true; });
  } catch (e) { }
  return out;
}
function autoVariables(FX) {
  var nameOf = function (x) { var e = (x.f.entries || []).filter(function (en) { return en.key === 'name'; })[0], m = e && /^"((?:[^"\\]|\\.)*)"$/.exec(e.value.trim()); return m ? m[1] : null; };
  var vars = FX.filter(function (x) { return x.f.fn === 'assignVariable' && !x.f.suppressed && nameOf(x); });
  var used = {}, changed = true;
  var scanText = function (txt) { if (!txt) return; var re = /lookup\('([A-Za-z_]\w*)'\)|getVariable\(context, "([A-Za-z_]\w*)"\)/g, m; while ((m = re.exec(txt)) !== null) used[m[1] || m[2]] = true; };
  var scan = function (x) { (x.f.entries || []).forEach(function (en) { scanText(en.value); }); scanText(x.f.raw); };
  FX.forEach(function (x) { if (x.include && (x.f.isCustom || x.f.sketchLike)) scan(x); });
  while (changed) {
    changed = false;
    vars.forEach(function (x) { if (used[nameOf(x)] && !x.include) { x.include = true; x.auto = true; scan(x); changed = true; } });
  }
  return vars.filter(function (x) { return x.auto; }).map(nameOf);
}
// round 54k_l (tests): the code with the mirror wrappers taken off the sketch points (what it draws when "Mirror it" is off)
function stripMirror(code) {
  var re = /\w+_mir\(/g, m, out = '', at = 0;
  while ((m = re.exec(code))) {
    var from = m.index + m[0].length, e = grabExpr(code, from), close = matchClose(code, m.index + m[0].length - 1);
    if (close < 0 || code.slice(Math.max(0, m.index - 9), m.index) === 'function ') continue;
    out += code.slice(at, m.index) + e; at = close + 1; re.lastIndex = at;
  }
  return out + code.slice(at);
}
// ---------------------------------------------------------------------------------------------------------------------
// round 55one (Dec 7 2026): one-call insert. A preset added through the Onshape API gets ONLY the parameters the call
// sends (Onshape does not fill in the dialog defaults), and a missing one fails the precondition with a bare red
// "regen error" (proved live Dec 7: old Preset - Steps red with 2 of 8 boxes sent, blue once all 8 were sent; the odd
// cabinet preset built 20 parts from one POST with every box sent). So every preset carries a parameter manifest: the
// full list of its boxes (also the hidden ones), their types, defaults and the enum names. The panel turns it into the
// one POST body with apiParameters(). Read straight from the generated precondition, so it always matches the code.
var MANIFEST_TAG = '// PRESET-MANIFEST v1 ';
var QUANT_KIND = { isLength: 'length', isAngle: 'angle', isInteger: 'integer', isReal: 'real' };
var UNIT_TEXT = { inch: 'in', degree: 'deg', unitless: '', meter: 'm', millimeter: 'mm', centimeter: 'cm', foot: 'ft' };
function annotationMap(line) { // 'annotation { "Name" : "x", "Default" : E.A }' -> { Name: 'x', Default: 'E.A', ... } (values as text, strings unquoted)
  var i = line.indexOf('{'); if (i < 0) return {};
  var j = matchClose(line, i), out = {};
  parseMapEntries(line.slice(i + 1, j)).forEach(function (e) {
    if (!e.key) return;
    var k = e.key.trim().replace(/^"|"$/g, ''), v = e.value.trim();
    out[k] = /^"/.test(v) ? JSON.parse(v) : v;
  });
  return out;
}
function enumsOf(code) { // every 'export enum X { annotation {...} A, B }' -> { X: [{ id, label }] }
  var out = {}, re = /export enum (\w+)\s*\{/g, m;
  while ((m = re.exec(code)) !== null) {
    var a = code.indexOf('{', m.index), b = matchClose(code, a), inner = code.slice(a + 1, b), list = [], lab = null;
    inner.split('\n').forEach(function (l) {
      l = l.trim(); if (!l) return;
      if (/^annotation/.test(l)) { lab = annotationMap(l).Name || null; return; }
      var id = /^([A-Za-z_]\w*)\s*,?$/.exec(l); if (id) { list.push({ id: id[1], label: lab || id[1] }); lab = null; }
    });
    out[m[1]] = list;
  }
  return out;
}
function quantityDefault(kind, spec) { // '{ (inch) : [-1000, 30, 1000] } as LengthBoundSpec' -> { expression: '30 in', value: 30, unit: 'inch' }
  var m = /\{\s*\((\w+)\)\s*:\s*\[\s*([^,\]]+)\s*,\s*([^,\]]+)\s*,\s*([^,\]]+)\]/.exec(spec);
  if (!m) return null;
  var unit = m[1], v = Number(m[3]);
  if (!isFinite(v)) return null;
  var u = UNIT_TEXT[unit] === undefined ? unit : UNIT_TEXT[unit];
  return { unit: unit, value: v, min: Number(m[2]), max: Number(m[4]), expression: u ? trim6(v) + ' ' + u : trim6(v) };
}
function preconditionOf(code, fn) {
  var at = code.indexOf('export const ' + fn + ' = defineFeature');
  if (at < 0) return null;
  var p = code.indexOf('precondition', at), a = code.indexOf('{', p), b = matchClose(code, a);
  return code.slice(a + 1, b);
}
function presetManifest(code, extra) {
  extra = extra || {};
  var problems = [];
  var fm = /annotation \{ "Feature Type Name" : ((?:"(?:[^"\\]|\\.)*")).*\n\s*export const (\w+) = defineFeature/.exec(code);
  if (!fm) return { manifestVersion: 1, problems: ['no preset feature (defineFeature) found in the code'], params: [] };
  var fn = fm[2], typeName = JSON.parse(fm[1]);
  var enums = enumsOf(code), pre = preconditionOf(code, fn) || '';
  var lines = pre.split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l && !/^\/\//.test(l); });
  // walk the precondition: if / else blocks (conditions kept as text), annotations, declarations, array item blocks
  var params = [], stack = [], pendingCond = null, lastCond = null, ann = {}, arrayStack = [];
  function cur() { return arrayStack.length ? arrayStack[arrayStack.length - 1].items : params; }
  function conds() { return stack.filter(function (s) { return s.cond; }).map(function (s) { return s.cond; }); }
  function add(p) {
    p.label = ann.Name || p.id;
    var w = conds(); if (w.length) p.shownWhen = w;
    cur().push(p); ann = {};
  }
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i], m;
    if (/^annotation\b/.test(l)) { ann = annotationMap(l); continue; }
    if ((m = /^if \((.*)\)$/.exec(l))) { pendingCond = m[1]; continue; }
    if (l === 'else') { pendingCond = 'NOT (' + lastCond + ')'; continue; }
    if ((m = /^for \(var (\w+) in (?:definition|item)\.(\w+)\)$/.exec(l))) { pendingCond = '__array__'; continue; }
    if (l === '{') {
      if (pendingCond === '__array__') { var arr = cur()[cur().length - 1]; stack.push({ array: true }); arrayStack.push(arr); }
      else stack.push({ cond: pendingCond });
      pendingCond = null; continue;
    }
    if (l === '}') { var s = stack.pop(); if (s && s.array) arrayStack.pop(); else if (s) lastCond = s.cond; continue; }
    if ((m = /^(?:definition|item)\.(\w+) is (\w+);$/.exec(l))) {
      var id = m[1], t = m[2], p = { id: id };
      if (t === 'string') { p.type = 'string'; p['default'] = ann.Default !== undefined ? String(ann.Default) : ''; }
      else if (t === 'boolean') { p.type = 'boolean'; p['default'] = ann.Default === 'true'; if (ann.Default === undefined) p.defaultFrom = 'onshape (false)'; }
      else if (t === 'Query') { p.type = 'query'; p['default'] = []; if (ann.MaxNumberOfPicks) p.maxPicks = Number(ann.MaxNumberOfPicks); }
      else if (t === 'array') { p.type = 'array'; p['default'] = []; p.items = []; }
      else if (enums[t]) {
        p.type = 'enum'; p.enumName = t; p.values = enums[t].map(function (e) { return e.id; });
        var dv = ann.Default && new RegExp('^' + t + '\\.(\\w+)$').exec(ann.Default);
        if (dv && p.values.indexOf(dv[1]) >= 0) p['default'] = dv[1];
        else { p['default'] = p.values[0]; p.defaultFrom = 'first value (no Default in the dialog)'; }
      } else { p.type = 'unknown:' + t; problems.push('box ' + id + ' has type ' + t + ', which the panel cannot fill (no default)'); }
      add(p); continue;
    }
    if ((m = /^(isLength|isAngle|isInteger|isReal)\((?:definition|item)\.(\w+), (.*)\);$/.exec(l))) {
      var q = quantityDefault(m[1], m[3]), pq = { id: m[2], type: QUANT_KIND[m[1]] };
      if (!q) problems.push('box ' + m[2] + ' (' + m[1] + ') has bounds the manifest cannot read: ' + m[3]);
      else { pq['default'] = q.value; pq.unit = q.unit; pq.expression = q.expression; pq.min = q.min; pq.max = q.max; }
      add(pq); continue;
    }
    if (/definition\.|item\./.test(l)) problems.push('precondition line not understood: ' + l);
  }
  var ids = {}; (function walk(list) { list.forEach(function (p) { if (ids[p.id]) problems.push('box ' + p.id + ' is declared twice (in two branches); the panel sends it once'); ids[p.id] = true; if (p.items) walk(p.items); }); })(params);
  var imports = [], re = /^import\(path : "([^"]+)", version : "([^"]*)"\);$/gm, im;
  while ((im = re.exec(code)) !== null) {
    if (/^onshape\/std\//.test(im[1])) continue;
    var seg = im[1].split('/');
    imports.push(seg.length === 3 ? { path: im[1], documentId: seg[0], versionId: seg[1], elementId: seg[2], microversion: im[2], crossDocument: true } : { path: im[1], elementId: seg[seg.length - 1], microversion: im[2], crossDocument: false });
  }
  var std = /^FeatureScript (\d+);/.exec(code);
  var man = {
    manifestVersion: 1,
    featureType: fn,
    typeName: typeName,
    stdVersion: std ? Number(std[1]) : null,
    imports: imports,
    toolsFromVersion: imports.length > 0 && imports.every(function (x) { return x.crossDocument; }),
    canLiveInAnotherDocument: imports.length > 0 && imports.every(function (x) { return x.crossDocument; }),
    enums: Object.keys(enums).reduce(function (o, k) { o[k] = enums[k].map(function (e) { return e.id; }); return o; }, {}),
    params: params,
    problems: problems
  };
  Object.keys(extra).forEach(function (k) { man[k] = extra[k]; });
  return man;
}
function manifestComment(man) { return MANIFEST_TAG + JSON.stringify(man); }
function readManifest(code) { // the manifest written at the end of a generated preset (null for older presets: rebuild one with presetManifest(code))
  var i = code.lastIndexOf(MANIFEST_TAG); if (i < 0) return null;
  var e = code.indexOf('\n', i); try { return JSON.parse(code.slice(i + MANIFEST_TAG.length, e < 0 ? code.length : e)); } catch (x) { return null; }
}
// the ONE POST body's parameter list: every box (also the hidden ones) at its default, unless values[id] says otherwise.
// namespace: the preset's own namespace as the feature uses it (same document: e<tab>::m<microversion>; another document:
// d<doc>::v<version>::e<tab>::m<microversion>). Enum boxes need it too (their enums are declared in the preset).
// values: { id: value }  string / boolean / enum id / number (in the box's own unit) / expression text / query: [queryString,...]
function apiParameters(man, opts) {
  opts = opts || {};
  var vals = opts.values || {}, ns = opts.namespace || '', bad = [];
  function one(p, v) {
    if (p.type === 'string') return { btType: 'BTMParameterString-149', parameterId: p.id, value: String(v) };
    if (p.type === 'boolean') return { btType: 'BTMParameterBoolean-144', parameterId: p.id, value: !!v };
    if (p.type === 'enum') { if (p.values.indexOf(v) < 0) { bad.push(p.id + ': ' + v + ' is not one of ' + p.values.join('/')); v = p['default']; } return { btType: 'BTMParameterEnum-145', parameterId: p.id, enumName: p.enumName, value: v, namespace: ns }; }
    if (p.type === 'query') return { btType: 'BTMParameterQueryList-148', parameterId: p.id, queries: (v || []).map(function (q) { return typeof q === 'string' ? { btType: 'BTMIndividualQuery-138', queryString: q } : q; }) };
    if (p.type === 'length' || p.type === 'angle' || p.type === 'integer' || p.type === 'real') {
      var ex = typeof v === 'number' ? (function () { var u = UNIT_TEXT[p.unit] === undefined ? p.unit : UNIT_TEXT[p.unit]; return u ? trim6(v) + ' ' + u : trim6(v); })() : String(v);
      return { btType: 'BTMParameterQuantity-147', parameterId: p.id, expression: ex, isInteger: p.type === 'integer' };
    }
    if (p.type === 'array') return { btType: 'BTMParameterArray-2025', parameterId: p.id, items: (v || []).map(function (it) { return { btType: 'BTMArrayParameterItem-1843', parameters: p.items.map(function (c) { return one(c, it[c.id] !== undefined ? it[c.id] : c['default']); }) }; }) };
    bad.push(p.id + ': type ' + p.type + ' cannot be sent');
    return null;
  }
  Object.keys(vals).forEach(function (k) { if (!man.params.some(function (p) { return p.id === k; })) bad.push(k + ': no such box in ' + man.featureType); });
  var list = man.params.map(function (p) { return one(p, vals[p.id] !== undefined ? vals[p.id] : p['default']); }).filter(Boolean);
  apiParameters.problems = bad;
  return list;
}
// the whole one-call body for POST /api/partstudios/d/{did}/w/{wid}/e/{eid}/features
function apiFeatureBody(man, opts) {
  opts = opts || {};
  var ps = apiParameters(man, opts);
  return { btType: 'BTFeatureDefinitionCall-1406', feature: { btType: 'BTMFeature-134', featureType: man.featureType, name: opts.name || man.typeName, namespace: opts.namespace || '', parameters: ps } };
}
// namespace text for a preset tab: same document as the Part Studio -> e<tab>::m<mv>; another document's version -> d::v::e::m
function presetNamespace(where) { return where.documentId ? 'd' + where.documentId + '::v' + where.versionId + '::e' + where.elementId + '::m' + where.microversion : 'e' + where.elementId + '::m' + where.microversion; }

// ---------------------------------------------------------------------------------------------------------------------
// round 55one (Dec 8 2026): cabinets in a pasted Part Studio. A Part Studio can hold many cabinets. Each Cabinet Shape is the root of one:
// the features that hang off it (Face Frame, Mid Stile, Interior, Door / Drawer, Obstacle, Custom Part, ... and Onshape features on its parts) and
// the sketches it was drawn from belong to it. References are found by looking for other features' ids in a feature's own text (picks too,
// also the compressed ones). Nothing is guessed: a feature tied to two cabinets, or to none, is listed with a warning and left unticked.
var JOB_WIDE_FN = { cabinetJobSettings: 1, cabinetRoom: 1 };
function escRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function featureRefs(f, idRe) { // ids of OTHER features mentioned in this feature's text (own id and its own sub-features' ids left out)
  var own = {}; own[f.fid] = true; (f.subs || []).forEach(function (s) { own[s.fid] = true; });
  var t = pickText(f.raw || ''), out = {}, m; idRe.lastIndex = 0;
  while ((m = idRe.exec(t)) !== null) if (!own[m[1]]) out[m[1]] = true;
  return out;
}
function varNameOf(f) { var e = (f.entries || []).filter(function (x) { return x.key === 'name'; })[0], m = e && /^"((?:[^"\\]|\\.)*)"$/.exec(String(e.value).trim()); return m ? m[1] : null; }
function varsRead(text, names) { return names.filter(function (n) { return new RegExp('lookup\\(\\s*[\'"]' + escRe(n) + '[\'"]\\s*\\)|#' + escRe(n) + '(?![A-Za-z0-9_])').test(text); }); }
function groupCabinets(P) {
  var L = (P.features || []).filter(function (f) { return f.callee; }), notes = [];
  var pos = {}; L.forEach(function (f, i) { pos[f.fid] = i; });
  // an id can be followed straight by more text in Onshape's compact query text ("F1VtWd..._1side0skwireOp"), so only the start is checked
  var idRe = L.length ? new RegExp('(?:^|[^A-Za-z0-9_])(' + L.map(function (f) { return f.fid; }).sort(function (a, b) { return b.length - a.length; }).map(escRe).join('|') + ')', 'g') : /$^/g;
  var jobWide = {}; L.forEach(function (f) { if (JOB_WIDE_FN[f.fn]) jobWide[f.fid] = true; });
  var refs = {}; L.forEach(function (f) { var r = featureRefs(f, idRe); Object.keys(jobWide).forEach(function (j) { delete r[j]; }); refs[f.fid] = r; });
  var roots = L.filter(function (f) { return f.fn === 'cabinetShape' && !f.suppressed; });
  var isRoot = {}; roots.forEach(function (f) { isRoot[f.fid] = true; });
  var varFx = L.filter(function (f) { return f.fn === 'assignVariable'; });
  // owners: a feature belongs to the cabinets whose Cabinet Shape it (through the features it picks from) depends on
  var owners = {};
  L.forEach(function (f) {
    // a sketch is never owned: it is drawn again by every cabinet that picks from it, wherever it sits (it may be drawn on another cabinet's face)
    if (jobWide[f.fid] || f.fn === 'assignVariable' || f.sketchLike) { owners[f.fid] = {}; return; }
    var o = {};
    if (isRoot[f.fid]) o[f.fid] = true;
    else Object.keys(refs[f.fid]).forEach(function (r) { Object.keys(owners[r] || {}).forEach(function (k) { o[k] = true; }); });
    owners[f.fid] = o;
  });
  var cabinets = [], memberOf = {};
  roots.forEach(function (root, k) {
    var mem = {}, shared = {}, pend = [];
    L.forEach(function (f) { var o = Object.keys(owners[f.fid]); if (o.length === 1 && o[0] === root.fid) { mem[f.fid] = true; pend.push(f.fid); } });
    while (pend.length) { // the things its features pick from that no cabinet owns (sketches, Onshape features on sketches) come along
      var id = pend.pop();
      Object.keys(refs[id] || {}).forEach(function (r) {
        if (mem[r] || jobWide[r]) return;
        if (Object.keys(owners[r] || {}).length) return; // owned by another cabinet: the feature is then tied to two cabinets (reported below)
        mem[r] = true; pend.push(r);
      });
    }
    var name = '', num = '', ov = false;
    (root.entries || []).forEach(function (e) { var v = String(e.value).trim(); if (e.key === 'cabinetName') name = (/^"(.*)"$/.exec(v) || [])[1] || ''; if (e.key === 'cabinetNumber') num = (/^"(.*)"$/.exec(v) || [])[1] || ''; if (e.key === 'overrideNumber') ov = v === 'true'; });
    cabinets.push({ id: root.fid, rootFid: root.fid, ordinal: k + 1, number: ov && num ? num : String(k + 1), name: name, fids: [], members: mem, sharedSketches: [], variables: [], native: [], notes: [] });
  });
  // sketches (or anything unowned) used by two cabinets are shared: each preset draws its own copy
  cabinets.forEach(function (c) { Object.keys(c.members).forEach(function (id) { (memberOf[id] = memberOf[id] || []).push(c.id); }); });
  Object.keys(memberOf).forEach(function (id) { if (memberOf[id].length > 1) memberOf[id].forEach(function (cid) { cabinets.filter(function (c) { return c.id === cid; })[0].sharedSketches.push(id); }); });
  // variables (v2.4): a cabinet reads a Part Studio variable (lookup('Height') / #Height) as it was last set above each feature that reads it (including variables defined between its plan sketch and profile sketch)
  cabinets.forEach(function (c) {
    var names = {}; varFx.forEach(function (v) { var n = varNameOf(v); if (n) names[n] = true; });
    var allNames = Object.keys(names);
    var take = {}, queue = [], missed = {};
    Object.keys(c.members).forEach(function (id) {
      var at = pos[id];
      varsRead(L[at].raw || '', allNames).forEach(function (n) { queue.push({ n: n, before: at }); });
    });
    while (queue.length) {
      var item = queue.pop();
      var last = null;
      varFx.forEach(function (v) { if (varNameOf(v) === item.n && !v.suppressed && pos[v.fid] < item.before) last = v; });
      if (!last) {
        if (!missed[item.n]) { missed[item.n] = true; c.notes.push('Variable ' + item.n + ' is read but not set above this cabinet.'); }
        continue;
      }
      if (take[last.fid]) continue;
      take[last.fid] = true;
      varsRead(last.raw || '', allNames).forEach(function (m) { queue.push({ n: m, before: pos[last.fid] }); });
    }
    // one cabinet in the Part Studio: every variable is its own, as before grouping existed (a variable only a sketch's dimension reads is not visible in the code)
    c.variables = roots.length === 1 ? varFx.filter(function (v) { return !v.suppressed; }).map(function (v) { return v.fid; }) : Object.keys(take);
  });
  var cross = [], unassigned = [], native = {};
  L.forEach(function (f) {
    if (jobWide[f.fid] || f.fn === 'assignVariable') return;
    var o = Object.keys(owners[f.fid]);
    if (o.length > 1) { cross.push({ fid: f.fid, name: f.name, fn: f.fn, cabinets: o }); return; }
    if (o.length === 0 && !memberOf[f.fid]) unassigned.push({ fid: f.fid, name: f.name, fn: f.fn, sketch: !!f.sketchLike });
  });
  cabinets.forEach(function (c) {
    c.fids = L.filter(function (f) { return c.members[f.fid] || c.variables.indexOf(f.fid) >= 0; }).map(function (f) { return f.fid; });
    c.native = c.fids.filter(function (id) { return L[pos[id]].isStd && L[pos[id]].fn !== 'assignVariable'; }).map(function (id) { return { fid: id, name: L[pos[id]].name, fn: L[pos[id]].fn }; });
    c.label = (c.name || 'Cabinet') + ' [' + c.number + ']';
    c.pickLabel = 'Cab ' + c.number + (c.name ? ' \u2014 ' + c.name : '');
    if (roots.length > 1) { var left = varFx.filter(function (v) { return !v.suppressed && c.variables.indexOf(v.fid) < 0 && pos[v.fid] < Math.min.apply(null, c.fids.filter(function (id) { return L[pos[id]].fn !== 'assignVariable'; }).map(function (id) { return pos[id]; })); }); // set above this cabinet, not read by it
      if (left.length) c.notes.push(left.length + ' Part Studio variable' + (left.length > 1 ? 's' : '') + ' set above this cabinet (' + left.map(function (v) { return varNameOf(v); }).join(', ') + ') ' + (left.length > 1 ? 'are' : 'is') + ' not read by its tools and left unticked. Tick ' + (left.length > 1 ? 'them' : 'it') + ' if a sketch dimension uses ' + (left.length > 1 ? 'them' : 'it') + '.'); }
    // round 55plain: plain Onshape features of the cabinet are copied into its preset as they were; the ones that cannot be are named here
    c.native.forEach(function (x) { var pc = plainCopyable(L[pos[x.fid]]); x.copy = pc.ok; x.why = pc.why; });
    var cp = c.native.filter(function (x) { return x.copy; }), nc = c.native.filter(function (x) { return !x.copy; });
    if (cp.length) c.notes.push('Onshape features on this cabinet are copied into the preset as they were (same settings and picks): ' + cp.map(function (x) { return x.name + ' (' + x.fn + ')'; }).join(', ') + '.');
    if (nc.length) c.notes.push('NOT COPIED: ' + nc.map(function (x) { return x.name + ' (' + x.fn + ': ' + x.why + ')'; }).join(', ') + '. The preset is made without ' + (nc.length > 1 ? 'them' : 'it') + '.');
    if (c.sharedSketches.length) c.notes.push('Shares ' + c.sharedSketches.length + ' sketch' + (c.sharedSketches.length > 1 ? 'es' : '') + ' with another cabinet; the preset draws its own copy.');
    delete c.members;
  });
  if (cross.length) notes.push(cross.length + ' feature' + (cross.length > 1 ? 's use' : ' uses') + ' parts of more than one cabinet (' + cross.map(function (x) { return x.name + ' [' + x.fn + ']'; }).join(', ') + '). They are in no cabinet\'s list and are not copied unless you tick them by hand.');
  var uns = unassigned.filter(function (x) { return !x.sketch; });
  if (uns.length) notes.push(uns.length + ' feature' + (uns.length > 1 ? 's are' : ' is') + ' not tied to any cabinet (' + uns.map(function (x) { return x.name + ' [' + x.fn + ']'; }).join(', ') + '). Nothing was guessed: tick them by hand if they belong to a cabinet.');
  if (!roots.length) notes.push('No Cabinet Shape found, so there are no cabinets to pick from. Use the tick boxes.');
  return { cabinets: cabinets, jobWide: Object.keys(jobWide), cross: cross, unassigned: unassigned, notes: notes };
}
// which feature boxes to tick for one cabinet (the page ticks these; every box can still be changed)
// the boxes the page ticks by itself: our tools, the variables, the sketches it can draw again and (round 55plain) the plain Onshape features
// that can be copied (Job Settings and Room never)
function defaultInclude(f) {
  if (f.fn === 'cabinetJobSettings' || f.fn === 'cabinetRoom') return false;
  if (f.fn === 'cabinetShape' && f.suppressed && !f.dynamicSuppression) return false;
  return f.fn === 'assignVariable' || f.isCustom || (f.sketchLike && canRedraw(f)) || plainCopyable(f).ok;
}
// which feature boxes to tick for one cabinet (the page ticks these; every box can still be changed). cabinetId null = the old rule, everything.
function includeFor(FX, group, cabinetId) {
  var c = group && group.cabinets.filter(function (x) { return x.id === cabinetId; })[0], on = {};
  if (c) c.fids.forEach(function (id) { on[id] = true; });
  // round 55plain: a plain Onshape feature tied to two cabinets or to none is never ticked by itself (the page warns about it)
  var loose = {}; if (group) (group.cross || []).concat(group.unassigned || []).forEach(function (x) { loose[x.fid] = true; });
  FX.forEach(function (x) { x.include = defaultInclude(x.f) && (!c || !!on[x.f.fid]) && !(x.f.isStd && loose[x.f.fid]); });
  return FX.filter(function (x) { return x.include; }).length;
}

// round 55one: a "pack" = several presets in ONE Feature Studio, so saving one more cabinet rewrites one tab (1 call) instead of
// creating a tab + writing it (2 calls). Every top-level name of a preset starts with its feature name, so presets do not clash
// as long as their feature names differ. All presets of a pack must use the same FeatureScript version and the same tools imports.
function splitPresetCode(code) {
  var lines = code.split('\n'), head = [], imports = [], body = [], i = 0;
  for (; i < lines.length; i++) {
    var l = lines[i];
    if (/^FeatureScript \d+;$/.test(l)) { head.push(l); continue; }
    if (/^import\(path : "[^"]+", version : "[^"]*"\);$/.test(l)) { imports.push(l); continue; }
    if (l.trim() === '' && !body.length) continue;
    body.push(l);
  }
  return { std: head[0] || null, imports: imports, body: body.join('\n').replace(/\s+$/, '') };
}
function topLevelNames(body) { var out = [], re = /^(?:export )?(?:function|const|enum|type|predicate) ([A-Za-z_]\w*)/gm, m; while ((m = re.exec(body)) !== null) out.push(m[1]); return out; }
function packPresets(codes) {
  var problems = [], std = null, imports = [], bodies = [], names = {}, types = [];
  codes.forEach(function (code, k) {
    var s = splitPresetCode(code), man = readManifest(code) || presetManifest(code);
    if (std === null) std = s.std; else if (s.std !== std) problems.push('preset ' + (k + 1) + ' (' + man.featureType + ') uses ' + s.std + ', the pack uses ' + std);
    s.imports.forEach(function (l) {
      var p = /path : "([^"]+)", version : "([^"]*)"/.exec(l), el = p[1].split('/').pop(), same = imports.filter(function (x) { return /path : "([^"]+)"/.exec(x)[1].split('/').pop() === el; })[0];
      if (!same) imports.push(l); else if (same !== l) problems.push('preset ' + (k + 1) + ' (' + man.featureType + ') imports ' + p[1] + ' at another version than the pack (' + l + ')');
    });
    topLevelNames(s.body).forEach(function (n) { if (names[n]) problems.push('name ' + n + ' is in two presets (' + names[n] + ', ' + man.featureType + ')'); names[n] = man.featureType; });
    types.push(man.featureType);
    bodies.push(s.body);
  });
  // round 55plain: geometry.fs brings everything common.fs has; a pack with a preset that copies Onshape features imports geometry.fs only
  if (imports.some(function (l) { return /onshape\/std\/geometry\.fs"/.test(l); })) imports = imports.filter(function (l) { return !/onshape\/std\/common\.fs"/.test(l); });
  var code = [std || 'FeatureScript 3132;'].concat(imports, ['', '// PRESET-PACK v1 ' + JSON.stringify({ presets: types }), ''], bodies.join('\n\n').split('\n'), ['']).join('\n');
  return { code: code, presets: types, problems: problems };
}
function readManifests(code) { var out = [], re = /^\/\/ PRESET-MANIFEST v1 (.*)$/gm, m; while ((m = re.exec(code)) !== null) { try { out.push(JSON.parse(m[1])); } catch (x) { /* skip a broken line */ } } return out; }


// ============================================================================
// Update Existing Preset (standalone Preset Maker)
// Parses a generated preset's FeatureScript code directly from its Feature Studio tab,
// checks it against the current cabinet tools (imports, missing/removed/mismatched settings),
// lets the user toggle Adjustable vs Fixed on any parameter, edit suppression, and optionally
// bring back left-out features when the original Part Studio's Show code is also provided.
// ============================================================================

function isPresetCode(code) {
  if (!code || typeof code !== 'string') return false;
  return /export\s+const\s+[A-Za-z_]\w*\s*=\s*defineFeature\s*\(/.test(code) &&
    (/\/\/\s*PRESET-MANIFEST\s+v1\b/.test(code) || /Outback Preset Maker/.test(code) || /\bpresetStage\s*=/.test(code));
}

function specToDefaultExpr(spec) {
  if (!spec || typeof spec !== 'object') return '""';
  if (spec.t === 'len') return trim6(spec.v != null ? spec.v : 0) + ' * inch';
  if (spec.t === 'ang') return trim6(spec.v != null ? spec.v : 0) + ' * degree';
  if (spec.t === 'bool') return spec.v ? 'true' : 'false';
  if (spec.t === 'str') return jsq(spec.v != null ? String(spec.v) : '');
  if (spec.t === 'int' || spec.t === 'num' || spec.t === 'real') return trim6(spec.v != null ? spec.v : 0);
  if (spec.t === 'enum') return (spec.e ? spec.e + '.' : '') + (spec.v || '');
  if (spec.t === 'query') return 'qNothing()';
  if (spec.t === 'array') return '[]';
  return '""';
}

function isBuiltinPresetParam(name) {
  if (/^(sizePrefix|useSavedSketch|useSaved|planUse|planRef|planTarget|planAngle|planMirror|planEdges|profUse|profEdges)$/.test(name)) return true;
  if (/^(planPick_|profPick_)/.test(name)) return true;
  if (/^p\d+_(plane|roomBox|planBox|planFront|profileBox)$/.test(name)) return true;
  if (/^p\d+_ex(Edge|UpTo|Amount)_\d+$/.test(name) || /^p\d+_ext\d+_(edge|upTo|amount)$/.test(name)) return true;
  return false;
}

function parsePreconditionParams(code, preStart, preEnd) {
  var params = {}, order = [];
  var i = preStart;
  while (i < preEnd) {
    var m = /annotation\s*\{/.exec(code.slice(i, preEnd));
    if (!m) break;
    var annStart = i + m.index;
    var annOpen = annStart + m[0].length - 1;
    var annClose = matchClose(code, annOpen, '{', '}');
    if (annClose < 0 || annClose >= preEnd) break;
    var annText = code.slice(annOpen + 1, annClose);
    var stmtStart = annClose + 1;
    while (stmtStart < preEnd && /\s/.test(code[stmtStart])) stmtStart++;
    var semi = code.indexOf(';', stmtStart);
    if (semi < 0 || semi > preEnd) { i = annClose + 1; continue; }
    var stmt = code.slice(stmtStart, semi + 1).trim();
    if (!/\bdefinition\./.test(stmt)) { i = annClose + 1; continue; }
    var lineStart = annStart;
    while (lineStart > preStart && code[lineStart - 1] !== '\n') lineStart--;
    var lineEnd = semi + 1;
    while (lineEnd < preEnd && (code[lineEnd] === ' ' || code[lineEnd] === '\t')) lineEnd++;
    if (code[lineEnd] === '\n') lineEnd++;

    var depth = 0;
    for (var k = preStart; k < annStart; k++) {
      if (code[k] === '{') depth++;
      else if (code[k] === '}') depth--;
    }

    var nameM = /"Name"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(annText);
    var label = nameM ? nameM[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : '';
    var defM = /"Default"\s*:\s*([^,}]+)/.exec(annText);
    var defAnn = defM ? defM[1].trim() : null;

    var p = {
      name: null, label: label, kind: 'other', defaultExpr: null, num: null, unit: null,
      enumType: null, enumMember: null, rawStart: lineStart, rawEnd: lineEnd,
      rawText: code.slice(lineStart, lineEnd), topLevel: depth === 0,
      isBuiltin: false, isSupp: false, isProfDim: false
    };

    var lm = /^isLength\s*\(\s*definition\.(\w+)\s*,\s*\{\s*\((\w+)\)\s*:\s*\[\s*([^,\]]+)\s*,\s*([^,\]]+)\s*,\s*([^\]]+)\s*\]/.exec(stmt);
    var am = !lm && /^isAngle\s*\(\s*definition\.(\w+)\s*,\s*\{\s*\((\w+)\)\s*:\s*\[\s*([^,\]]+)\s*,\s*([^,\]]+)\s*,\s*([^\]]+)\s*\]/.exec(stmt);
    var im = !lm && !am && /^isInteger\s*\(\s*definition\.(\w+)\s*,\s*\{\s*\((\w+)\)\s*:\s*\[\s*([^,\]]+)\s*,\s*([^,\]]+)\s*,\s*([^\]]+)\s*\]/.exec(stmt);
    var rm = !lm && !am && !im && /^isReal\s*\(\s*definition\.(\w+)\s*,\s*\{\s*\((\w+)\)\s*:\s*\[\s*([^,\]]+)\s*,\s*([^,\]]+)\s*,\s*([^\]]+)\s*\]/.exec(stmt);
    var tm = !lm && !am && !im && !rm && /^definition\.(\w+)\s+is\s+([A-Za-z_]\w*)\s*;/.exec(stmt);

    if (lm) {
      p.name = lm[1]; p.kind = 'length'; p.unit = lm[2]; p.num = parseFloat(lm[4]);
      p.defaultExpr = trim6(p.num) + ' * ' + p.unit;
    } else if (am) {
      p.name = am[1]; p.kind = 'angle'; p.unit = am[2]; p.num = parseFloat(am[4]);
      p.defaultExpr = trim6(p.num) + ' * ' + p.unit;
    } else if (im) {
      p.name = im[1]; p.kind = 'int'; p.num = parseFloat(im[4]);
      p.defaultExpr = trim6(p.num);
    } else if (rm) {
      p.name = rm[1]; p.kind = 'number'; p.num = parseFloat(rm[4]);
      p.defaultExpr = trim6(p.num);
    } else if (tm) {
      p.name = tm[1];
      var tname = tm[2];
      if (tname === 'boolean') {
        p.kind = 'bool'; p.defaultExpr = (defAnn === 'true') ? 'true' : 'false';
      } else if (tname === 'string') {
        p.kind = 'string'; p.defaultExpr = (defAnn && /^"/.test(defAnn)) ? defAnn : '""';
      } else if (tname === 'Query') {
        p.kind = 'query'; p.defaultExpr = 'qNothing()';
      } else {
        p.kind = 'enum'; p.enumType = tname;
        if (defAnn && defAnn.indexOf('.') >= 0) {
          p.enumMember = defAnn.split('.').pop().trim();
          p.defaultExpr = defAnn;
        }
      }
    }

    if (p.name) {
      p.isBuiltin = isBuiltinPresetParam(p.name);
      p.isProfDim = /^profDim_/.test(p.name);
      p.isSupp = /^p\d+_(enabled|suppMode)$/.test(p.name);
      params[p.name] = p;
      order.push(p.name);
    }
    i = semi + 1;
  }
  return { byName: params, order: order };
}

function parsePresetCode(rawCode, tables, origShowCode) {
  var code = String(rawCode || '').replace(/\r\n/g, '\n');
  if (!isPresetCode(code)) {
    throw new Error('This does not look like a preset Feature Studio made by Outback Preset Maker (no defineFeature / presetStage found).');
  }
  tables = tables || {};
  var stdM = /^FeatureScript\s+(\d+)\s*;/m.exec(code);
  var stdVersion = stdM ? stdM[1] : '3132';
  var fnM = /export\s+const\s+([A-Za-z_]\w*)\s*=\s*defineFeature\s*\(/.exec(code);
  var fnName = fnM ? fnM[1] : 'preset';
  var typeM = /"Feature Type Name"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(code);
  var typeName = typeM ? typeM[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : fnName;
  var manifest = readManifest(code) || presetManifest(code);

  var studioByEl = {};
  if (tables.studios) {
    Object.keys(tables.studios).forEach(function (k) { studioByEl[tables.studios[k]] = k; });
  }
  var targetDoc = tables.toolsDocumentId || '52b729297d7bedfdf422e4c7';
  var targetVer = tables.toolsVersionId || (tables.boxesToolsVersions && tables.boxesToolsVersions[0]) || '';

  var imports = [];
  var impRe = /^import\s*\(\s*path\s*:\s*"([^"]+)"\s*,\s*version\s*:\s*"([^"]*)"\s*\)\s*;/gm;
  var im;
  while ((im = impRe.exec(code)) !== null) {
    var path = im[1], ver = im[2];
    var isStd = /^onshape\/std\//.test(path);
    var segs = path.split('/');
    var elementId = segs[segs.length - 1];
    var docId = segs.length === 3 ? segs[0] : '';
    var verId = segs.length === 3 ? segs[1] : '';
    var isCabinetTool = !isStd && !!(tables.studioVersions && tables.studioVersions[elementId]);
    var targetMv = isCabinetTool ? tables.studioVersions[elementId] : ver;
    var targetPath = isCabinetTool && targetVer ? (targetDoc + '/' + targetVer + '/' + elementId) : path;
    var needsUpdate = isCabinetTool && (path !== targetPath || ver !== targetMv);
    imports.push({
      raw: im[0], start: im.index, end: im.index + im[0].length,
      path: path, version: ver, documentId: docId, versionId: verId, elementId: elementId,
      studioName: studioByEl[elementId] || elementId,
      isStd: isStd, isCabinetTool: isCabinetTool,
      targetPath: targetPath, targetVersion: targetMv, targetVerId: targetVer,
      needsUpdate: needsUpdate
    });
  }

  var enumConverters = {};
  var convRe = /function\s+([A-Za-z_]\w*_to([A-Za-z_]\w*))\s*\(\s*\w+\s+is\s+([A-Za-z_]\w*)\s*\)\s*\{/g;
  var cm;
  while ((cm = convRe.exec(code)) !== null) {
    var cOpen = cm.index + cm[0].length - 1;
    var cClose = matchClose(code, cOpen, '{', '}');
    var cBody = cClose > cOpen ? code.slice(cOpen + 1, cClose) : '';
    var mapEntries = {};
    var emRe = /"(\w+)"\s*:\s*([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*\.\w+)/g, em;
    while ((em = emRe.exec(cBody)) !== null) mapEntries[em[1]] = em[2];
    enumConverters[cm[1]] = { convName: cm[1], origEnum: cm[2], localEnum: cm[3], map: mapEntries };
  }

  var defIdx = fnM.index;
  var preKw = code.indexOf('precondition', defIdx);
  if (preKw < 0) throw new Error('Could not find precondition block in preset.');
  var preOpen = code.indexOf('{', preKw);
  var preClose = matchClose(code, preOpen, '{', '}');
  if (preClose < 0) throw new Error('Could not find end of precondition block.');
  var bodyOpen = code.indexOf('{', preClose + 1);
  var bodyClose = matchClose(code, bodyOpen, '{', '}');
  if (bodyClose < 0) throw new Error('Could not find end of feature body.');

  var preInfo = parsePreconditionParams(code, preOpen + 1, preClose);
  var preParams = preInfo.byName;

  var tryM = /\btry\s*\{/.exec(code.slice(bodyOpen, bodyClose));
  var innerOpen = tryM ? (bodyOpen + tryM.index + tryM[0].length - 1) : bodyOpen;
  var innerClose = tryM ? matchClose(code, innerOpen, '{', '}') : bodyClose;
  if (innerClose < 0) innerClose = bodyClose;

  var steps = [];
  var innerText = code.slice(innerOpen + 1, innerClose);
  var baseOff = innerOpen + 1;

  var tailRe = /^[ \t]*(?:try\s+silent\s*\n[ \t]*\{\s*\n(?:[ \t]*if\s*\([^\n]*\)\s*\n)?[ \t]*opDeleteBodies\s*\(\s*context\s*,\s*id\s*\+\s*"presetRef|try\s+silent\s*\{\s*opDeleteBodies\s*\(\s*context\s*,\s*id\s*\+\s*"presetRef|opDeleteBodies\s*\(\s*context\s*,\s*id\s*\+\s*"presetRef|[A-Za-z_]\w*_noteFlush\s*\()/m;
  var tailM = tailRe.exec(innerText);
  var stepsEndRel = tailM ? tailM.index : innerText.length;

  var stepStarts = [];
  var lines = innerText.slice(0, stepsEndRel).split('\n');
  var lineOffs = [];
  var acc = 0;
  for (var li = 0; li < lines.length; li++) {
    lineOffs.push(acc);
    acc += lines[li].length + 1;
  }

  for (var li2 = 0; li2 < lines.length; li2++) {
    var ln = lines[li2];
    var supEnM = /^        if\s*\(\s*definition\.(p\d+_enabled)\s*\)\s*$/.exec(ln);
    var supDynM = !supEnM && /^        if\s*\(\s*definition\.(p\d+_suppMode)\s*==/.exec(ln);
    if (supEnM || supDynM) {
      var bracePos = code.indexOf('{', baseOff + lineOffs[li2]);
      var closePos = bracePos >= 0 ? matchClose(code, bracePos, '{', '}') : -1;
      var endRel = closePos >= 0 ? (closePos - baseOff + 1) : stepsEndRel;
      if (innerText[endRel] === '\n') endRel++;
      stepStarts.push({
        startRel: lineOffs[li2], endRel: endRel,
        wrapped: true, suppKind: supEnM ? 'checkbox' : 'dynamic',
        suppParam: (supEnM || supDynM)[1],
        innerStartRel: bracePos >= 0 ? (bracePos - baseOff + 1) : lineOffs[li2],
        innerEndRel: closePos >= 0 ? (closePos - baseOff) : endRel
      });
      while (li2 + 1 < lines.length && lineOffs[li2 + 1] < endRel) li2++;
      continue;
    }
    if (/^        \/\/\s+/.test(ln) && li2 + 1 < lines.length && /^        presetStage\s*=\s*"[^"]*\(step\s+\d+\s+of\s+\d+\)/.test(lines[li2 + 1])) {
      stepStarts.push({
        startRel: lineOffs[li2], endRel: null,
        wrapped: false, suppKind: 'none', suppParam: null,
        innerStartRel: lineOffs[li2], innerEndRel: null
      });
    }
  }
  for (var si = 0; si < stepStarts.length; si++) {
    if (stepStarts[si].endRel == null) {
      var nextStart = (si + 1 < stepStarts.length) ? stepStarts[si + 1].startRel : stepsEndRel;
      stepStarts[si].endRel = nextStart;
      stepStarts[si].innerEndRel = nextStart;
    }
  }

  var audit = {
    isOutOfDate: false,
    toolsDocumentId: targetDoc,
    toolsVersionId: targetVer,
    oldImports: [],
    outOfDateSteps: []
  };
  imports.forEach(function (imp) {
    if (imp.needsUpdate) {
      audit.isOutOfDate = true;
      audit.oldImports.push({
        studioName: imp.studioName, elementId: imp.elementId,
        currentPath: imp.path, currentVersion: imp.version, currentVerId: imp.versionId || '(same doc)',
        targetPath: imp.targetPath, targetVersion: imp.targetVersion, targetVerId: imp.targetVerId
      });
    }
  });

  stepStarts.forEach(function (ss, idx) {
    var rawStart = baseOff + ss.startRel;
    var rawEnd = baseOff + ss.endRel;
    var innerStart = baseOff + ss.innerStartRel;
    var innerEnd = baseOff + ss.innerEndRel;
    var block = code.slice(innerStart, innerEnd);

    var commentM = /^\s*\/\/\s*(.+?)\s*$/m.exec(block);
    var stageM = /presetStage\s*=\s*"([^"]+)"/.exec(block);
    var name = commentM ? commentM[1].replace(/\s*\((?:drawn again|Onshape [^)]*)\)[^]*$/, '').trim() : ('Step ' + (idx + 1));
    if (stageM) {
      var sm = /^(?:the preset's own checks before\s+)?(.+?)\s*\(step\s+(\d+)\s+of\s+\d+\)/.exec(stageM[1]);
      if (sm) name = sm[1].trim();
    }

    var suppExpr = '', suppPol = 'unsuppressed';
    if (ss.suppKind === 'dynamic' && ss.suppParam && preParams[ss.suppParam]) {
      var lbl = preParams[ss.suppParam].label || '';
      var dmNew = /(?:\u2014|-)\s*(Unsuppressed if|Suppressed if)\s+([\s\S]+)$/.exec(lbl);
      var dm = !dmNew && /\(dynamic suppression:\s*([\s\S]+)\)\s*$/.exec(lbl);
      if (dmNew) { suppPol = /Suppressed/i.test(dmNew[1]) ? 'suppressed' : 'unsuppressed'; suppExpr = dmNew[2].trim(); }
      else if (dm) { suppExpr = dm[1].trim(); suppPol = 'suppressed'; }
    }

    var cabCallM = /\b(cabinet[A-Za-z0-9_]*)\s*\(\s*context\s*,\s*id\s*\+\s*"([^"]+)"\s*,\s*\{/.exec(block);
    var cabDefM = !cabCallM && /\bpresetStageDef\s*=\s*\{/.exec(block);
    var cabDefCallM = cabDefM && /\b(cabinet[A-Za-z0-9_]*)\s*\(\s*context\s*,\s*id\s*\+\s*"([^"]+)"\s*,\s*presetStageDef\s*\)/.exec(block);
    var cabAnyM = cabCallM || cabDefCallM;
    var skCallM = !cabAnyM && /\bnewSketch(?:OnPlane)?\s*\(\s*context\s*,\s*id\s*\+\s*"([^"]+)"/.exec(block);
    var plainCallM = !cabAnyM && !skCallM && /\b([a-z][A-Za-z0-9_]*)\s*\(\s*context\s*,\s*id\s*\+\s*"([^"]+)"\s*,\s*\{/.exec(block);

    var origSuppLabel = (ss.suppKind === 'checkbox' && ss.suppParam && preParams[ss.suppParam]) ? (preParams[ss.suppParam].label || '') : '';
    var step = {
      index: idx,
      stepNum: idx + 1,
      name: name,
      origName: name,
      kind: cabAnyM ? 'tool' : (skCallM ? 'sketch' : 'plain'),
      fn: cabAnyM ? cabAnyM[1] : (skCallM ? 'newSketch' : (plainCallM ? plainCallM[1] : 'unknown')),
      fid: cabAnyM ? cabAnyM[2] : (skCallM ? skCallM[1] : (plainCallM ? plainCallM[2] : ('step_' + (idx + 1)))),
      callStyle: cabCallM ? 'inline' : (cabDefCallM ? 'stageDef' : 'none'),
      rawStart: rawStart, rawEnd: rawEnd,
      innerStart: innerStart, innerEnd: innerEnd,
      include: true,
      suppressionMode: ss.suppKind,
      dynamicSuppressionExpr: suppExpr,
      suppParamName: ss.suppParam,
      suppLabel: origSuppLabel,
      origSuppLabel: origSuppLabel,
      rows: [],
      missingInternals: [],
      profDims: [],
      callMapStart: -1,
      callMapEnd: -1,
      isRestoredCandidate: false
    };

    if (cabAnyM) {
      var mapOpen = cabCallM
        ? (innerStart + cabCallM.index + cabCallM[0].length - 1)
        : (innerStart + cabDefM.index + cabDefM[0].length - 1);
      var mapClose = matchClose(code, mapOpen, '{', '}');
      if (mapClose > mapOpen) {
        step.callMapStart = mapOpen;
        step.callMapEnd = mapClose;
        var mapBody = code.slice(mapOpen + 1, mapClose);
        var entries = parseMapEntries(mapBody);
        var defTab = (tables.defaults && tables.defaults[step.fn]) || {};
        var dlgTab = (tables.dialog && tables.dialog[step.fn]) || {};
        var seenKeys = {};
        var missingSettings = [];
        var removedSettings = [];
        var badEnumValues = [];

        if (/#[A-Za-z_]\w*/.test(step.name)) {
          step.name = cleanFeatureName(step.name, { fn: step.fn, entries: entries });
        }
        if (step.suppLabel && /#[A-Za-z_]\w*/.test(step.suppLabel)) {
          step.suppLabel = step.suppLabel.replace(/#cpName\b/g, step.name).replace(/\s*\(suppressed in Part Studio\)\s*$/i, '').trim();
        }
        if (step.suppressionMode === 'checkbox' && !step.suppLabel) {
          step.suppLabel = 'Include ' + step.name;
        }
        entries.forEach(function (e) {
          seenKeys[e.key] = true;
          var spec = defTab[e.key];
          var dlg = dlgTab[e.key];
          var defText = spec ? specToDefaultExpr(spec) : null;
          var rawVal = e.value.trim();

          var directM = /^definition\.(\w+)$/.exec(rawVal);
          var convM = !directM && /^([A-Za-z_]\w*_to[A-Za-z_]\w*)\s*\(\s*definition\.(\w+)\s*\)$/.exec(rawVal);
          var isExp = false, origParamName = null, valExpr = rawVal, label = '';

          if (directM && preParams[directM[1]] && !preParams[directM[1]].isBuiltin) {
            isExp = true;
            origParamName = directM[1];
            valExpr = preParams[origParamName].defaultExpr || defText || rawVal;
            label = preParams[origParamName].label || '';
          } else if (convM && preParams[convM[2]]) {
            isExp = true;
            origParamName = convM[2];
            var cv = enumConverters[convM[1]];
            var pp = preParams[origParamName];
            label = pp.label || '';
            if (cv && pp.enumMember && cv.map[pp.enumMember]) valExpr = cv.map[pp.enumMember];
            else if (cv && pp.enumMember) valExpr = cv.origEnum + '.' + pp.enumMember;
            else valExpr = defText || rawVal;
          }

          var cls = classify(valExpr);
          var isLocked = (!isExp && (cls.kind === 'query' || cls.kind === 'array' || cls.kind === 'map' || cls.kind === 'raw')) ||
            (directM && preParams[directM[1]] && preParams[directM[1]].isBuiltin);
          var canExpose = !isLocked && (cls.kind !== 'enum' || !!(tables.enums && tables.enums[cls.enumName]));
          var internal = !!(dlg && (dlg.h || dlg.r));
          var isDef = defText ? !isChangedFromDefault(valExpr, defText, cls.kind) : false;

          var row = {
            key: e.key,
            value: valExpr,
            origExpr: rawVal,
            cls: cls,
            kind: isLocked ? 'query' : cls.kind,
            locked: isLocked,
            expose: isExp,
            wasExposed: isExp,
            origParamName: origParamName,
            keep: true,
            canExpose: canExpose,
            internal: internal,
            defText: defText,
            defShown: defText ? displayValue({ cls: classify(defText), text: defText }) : null,
            isDefault: isDef,
            isNewFromTool: false,
            dialogName: dlg && dlg.n ? dlg.n : null,
            label: label || ''
          };
          if (!row.label) row.label = (dlg && dlg.n) ? dlg.n : e.key;

          var knownInTool = !!(spec || dlg || (tables.dialogItems && tables.dialogItems[step.fn] && tables.dialogItems[step.fn][e.key]) || (tables.boxes && tables.boxes[step.fn] && (Array.isArray(tables.boxes[step.fn]) ? tables.boxes[step.fn].indexOf(e.key) >= 0 : Object.prototype.hasOwnProperty.call(tables.boxes[step.fn], e.key))));
          if (Object.keys(defTab).length && !knownInTool) {
            row.isRemovedInTool = true;
            removedSettings.push({ key: e.key, label: row.dialogName || e.key });
          }
          if (cls.kind === 'enum' && tables.enums && tables.enums[cls.enumName]) {
            var validMembers = tables.enums[cls.enumName].map(function (m) { return m.id; });
            if (validMembers.indexOf(cls.member) < 0) {
              row.isBadEnum = true;
              badEnumValues.push({ key: e.key, label: row.dialogName || e.key, value: valExpr, enumName: cls.enumName });
            }
          }
          step.rows.push(row);
        });

        Object.keys(defTab).forEach(function (k) {
          if (seenKeys[k]) return;
          var spec = defTab[k];
          var dlg = dlgTab[k];
          var defText = specToDefaultExpr(spec);
          var internal = !!(dlg && (dlg.h || dlg.r));
          var isNonScalar = (spec.t === 'query' || spec.t === 'array');
          var lbl = (dlg && dlg.n) ? dlg.n : k;
          if (!internal) {
            missingSettings.push({ key: k, label: lbl, defaultText: defText, defaultShown: displayValue({ cls: classify(defText), text: defText }) });
          }
          if (isNonScalar || internal) {
            step.missingInternals.push({ key: k, defText: defText });
            return;
          }
          var cls = classify(defText);
          var canExpose = (cls.kind !== 'enum' || !!(tables.enums && tables.enums[cls.enumName]));
          var row = {
            key: k,
            value: defText,
            origExpr: null,
            cls: cls,
            kind: cls.kind,
            locked: false,
            expose: false,
            wasExposed: false,
            origParamName: null,
            keep: true,
            canExpose: canExpose,
            internal: false,
            defText: defText,
            defShown: displayValue({ cls: classify(defText), text: defText }),
            isDefault: true,
            isNewFromTool: true,
            dialogName: dlg && dlg.n ? dlg.n : null,
            label: lbl
          };
          step.rows.push(row);
        });

        try { markOffByToggle(step.rows, step.fn, tables); } catch (er) {}

        if (missingSettings.length || removedSettings.length || badEnumValues.length) {
          audit.isOutOfDate = true;
          audit.outOfDateSteps.push({
            stepNum: step.stepNum, name: step.name, fn: step.fn, fid: step.fid,
            missingSettings: missingSettings,
            removedSettings: removedSettings,
            badEnumValues: badEnumValues
          });
        }
      }
    }
    steps.push(step);
  });

  var profDimNames = preInfo.order.filter(function (n) { return preParams[n].isProfDim; });
  if (profDimNames.length) {
    var sketchSteps = steps.filter(function (s) { return s.kind === 'sketch'; });
    var targetSk = sketchSteps.length >= 2 ? sketchSteps[1] : sketchSteps[0];
    if (targetSk) {
      targetSk.profDims = profDimNames.map(function (pn) {
        var pp = preParams[pn];
        return {
          paramName: pn,
          dimName: pn.replace(/^profDim_/, ''),
          label: pp.label,
          defaultExpr: pp.defaultExpr,
          num: pp.num,
          unit: pp.unit || 'inch',
          expose: true,
          wasExposed: true
        };
      });
    }
  }

  var origInfo = { provided: false, matchedCabinet: null, restorableCount: 0, notes: [] };
  if (origShowCode && String(origShowCode).trim()) {
    origInfo.provided = true;
    var origP = parseShowCode(String(origShowCode));
    var origGroup = groupCabinets(origP);
    var existingFids = {};
    steps.forEach(function (s) { existingFids[s.fid] = true; });

    var bestCab = null, bestScore = 0;
    origGroup.cabinets.forEach(function (c) {
      var sc = c.fids.filter(function (fid) { return existingFids[fid]; }).length;
      if (sc > bestScore) { bestScore = sc; bestCab = c; }
    });
    var candFeatures = [];
    if (bestCab && bestScore > 0) {
      origInfo.matchedCabinet = bestCab.pickLabel;
      var cabSet = {};
      bestCab.fids.forEach(function (fid) { cabSet[fid] = true; });
      candFeatures = origP.features.filter(function (f) { return f.callee && cabSet[f.fid]; });
    } else if (origGroup.cabinets.length <= 1) {
      candFeatures = origP.features.filter(function (f) { return f.callee; });
      if (origGroup.cabinets.length === 1) origInfo.matchedCabinet = origGroup.cabinets[0].pickLabel;
    } else {
      origInfo.notes.push('Could not automatically match one cabinet in the pasted Show code to this preset (no matching feature IDs found). Showing non-Job-Settings features from the first cabinet.');
      var c0 = origGroup.cabinets[0], set0 = {};
      c0.fids.forEach(function (fid) { set0[fid] = true; });
      candFeatures = origP.features.filter(function (f) { return f.callee && set0[f.fid]; });
    }

    var lastSeenExistingFid = null;
    var toInsert = [];
    candFeatures.forEach(function (f) {
      if (existingFids[f.fid]) { lastSeenExistingFid = f.fid; return; }
      if (f.fn === 'cabinetJobSettings' || f.fn === 'assignVariable') return;
      var canRestore = f.isCustom || (!f.sketchLike && plainCopyable(f).ok);
      var rStep = {
        index: -1,
        stepNum: 0,
        name: f.name,
        kind: f.isCustom ? 'tool' : (f.sketchLike ? 'sketch' : 'plain'),
        fn: f.fn || f.callee,
        fid: f.fid,
        include: false,
        suppressionMode: f.dynamicSuppression ? 'dynamic' : (f.suppressed ? 'checkbox' : 'none'),
        dynamicSuppressionExpr: f.dynamicSuppression || '',
        suppParamName: null,
        rows: (function () {
          var rs = buildRows(f, tables);
          var defTab = (tables.defaults && tables.defaults[f.fn]) || {};
          var dlgTab = (tables.dialog && tables.dialog[f.fn]) || {};
          var have = {};
          rs.forEach(function (r) { have[r.key] = true; });
          Object.keys(defTab).forEach(function (k) {
            if (have[k]) return;
            var spec = defTab[k], dlg = dlgTab[k];
            if (!spec || spec.t === 'query' || spec.t === 'array' || (dlg && (dlg.h || dlg.r))) return;
            var defText = specToDefaultExpr(spec), cls = classify(defText);
            rs.push({
              key: k, value: defText, origExpr: null, cls: cls, kind: cls.kind, locked: false,
              expose: false, wasExposed: false, origParamName: null, keep: true,
              canExpose: (cls.kind !== 'enum' || !!(tables.enums && tables.enums[cls.enumName])),
              internal: false, defText: defText, defShown: displayValue({ cls: classify(defText), text: defText }),
              isDefault: true, isNewFromTool: true, dialogName: dlg && dlg.n ? dlg.n : null,
              label: (dlg && dlg.n) ? dlg.n : k
            });
          });
          return rs;
        })(),
        missingInternals: [],
        profDims: [],
        isRestoredCandidate: true,
        canRestore: canRestore,
        cannotRestoreWhy: f.sketchLike ? 'Sketches left out of the original preset cannot be added back into an existing preset automatically — remake the preset from the Show code if you need that sketch.' : (!canRestore ? ('Cannot copy ' + (f.fn || f.callee) + ' (' + plainCopyable(f).why + ')') : ''),
        origFeature: f,
        insertAfterFid: lastSeenExistingFid
      };
      if (canRestore) origInfo.restorableCount++;
      toInsert.push(rStep);
    });

    toInsert.forEach(function (cand) {
      var pos = steps.length;
      if (cand.insertAfterFid) {
        for (var k = 0; k < steps.length; k++) {
          if (steps[k].fid === cand.insertAfterFid) { pos = k + 1; break; }
        }
      }
      steps.splice(pos, 0, cand);
    });
  }

  return {
    raw: code,
    stdVersion: stdVersion,
    fnName: fnName,
    typeName: typeName,
    manifest: manifest,
    imports: imports,
    enumConverters: enumConverters,
    precondition: { open: preOpen, close: preClose },
    body: { open: bodyOpen, close: bodyClose, innerOpen: innerOpen, innerClose: innerClose, stepsEnd: baseOff + stepsEndRel },
    preParams: preParams,
    preParamOrder: preInfo.order,
    steps: steps,
    audit: audit,
    origInfo: origInfo
  };
}

// Dec 21, 2026: "Update an existing preset" brings an old preset up to the sketch-dimension and tied-profile fixes, even when no Show code is pasted.
// - Step Wall: a saved side profile tied to the plan corners spans the plan depth. The old "Side profile width" box is dropped and the span follows the depth.
// - Steps - 3: the old floor-up "Side profile height 2 / 3" boxes (and the "Side profile run 1" box tied to the notch) are replaced by one
//   "Middle step height" box; height2 / height3 / run1 are worked out from Height, the notch and the middle step, as a fresh preset does.
function removeProfDimBox(code, pn) {
  var re = new RegExp('\\n[ \\t]*annotation \\{ "Name" : "(?:[^"\\\\]|\\\\.)*" \\}\\n[ \\t]*isLength\\(definition\\.' + pn + ',[^\\n]*\\);');
  code = code.replace(re, '');
  var key = pn.replace(/^profDim_/, '');
  var val = '(?:definition\\.' + pn + '|\\(definition\\.' + pn + ' != undefined \\? definition\\.' + pn + ' : [^()]*\\))';
  code = code.replace(new RegExp(',\\s*"' + key + '"\\s*:\\s*' + val), '');
  code = code.replace(new RegExp('"' + key + '"\\s*:\\s*' + val + '\\s*,\\s*'), '');
  code = code.replace(new RegExp('\\{\\s*"' + pn.replace(/^profDim_/, '') + '"\\s*:\\s*definition\\.' + pn + '\\s*,\\s*'), '{');
  return code;
}
function sizeGroupBase(code, name) {
  var re = /\{ "names" : \[([^\]]*)\], "base" : \[([^\]]*)\]/g, m;
  while ((m = re.exec(code))) {
    var names = m[1].split(',').map(function (s) { return s.trim().replace(/^"|"$/g, ''); });
    var bases = m[2].split(',').map(function (s) { return s.trim(); });
    var i = names.indexOf(name);
    if (i < 0) continue;
    var b = bases[i], mm = /^(-?[\d.eE+-]+)\s*\*\s*(inch|meter|millimeter|foot)$/.exec(b);
    if (!mm) return null;
    var k = { inch: 1, meter: 1 / 0.0254, millimeter: 1 / 25.4, foot: 12 }[mm[2]];
    return parseFloat(mm[1]) * k;
  }
  return null;
}
// Dec 21, 2026: a preset feature placed before an update keeps its old parameter list, so a box the update adds
// (Steps - 3 "Middle step height") is missing on that placed feature. Read such a box through its saved default instead of failing.
// v1.2 (Dec 21, 2026): "Show build details" checkbox (off by default) on every preset. The blue info banner with the
// build notes is only shown when it is checked; unchecked or missing (older placed features) shows no banner.
// v1.2 (Dec 21, 2026): defineFeature defaults map. Onshape merges these into a placed feature's definition before the
// precondition runs (mergeMaps(defaults, definition)), so a feature placed before an update that added a box (for example
// "Show build details" or Steps - 3 "Middle step height") gets that box's default instead of failing the precondition.
function addFeatureDefaults(code) {
  var lines = code.split('\n'), fi = -1;
  for (var i = 0; i < lines.length; i++) if (/^export const \w+ = defineFeature\(function\(context is Context, id is Id, definition is map\)/.test(lines[i])) { fi = i; break; }
  if (fi < 0) return code;
  // end of the defineFeature call: the matching "    });" (or "    }, { ... });" from an earlier run)
  var end = -1, oldEnd2 = -1;
  for (var j = fi + 1; j < lines.length; j++) {
    if (/^\s*\}\);\s*$/.test(lines[j])) { end = j; break; }
    if (/^\s*\}, \{.*\}\);\s*$/.test(lines[j])) { end = j; break; }
    if (/^\/\/ PRESET-MANIFEST/.test(lines[j])) break;
  }
  if (end < 0) return code;
  var defs = [], seen = {};
  var pre = lines.slice(fi, end).join('\n');
  var re = /is(Length|Angle)\(definition\.(profDim_\w+), \{ \((inch|degree)\) : \[[^,\]]*, ([^,\]]+), /g, m;
  while ((m = re.exec(pre))) { if (!seen[m[2]]) { seen[m[2]] = true; defs.push('"' + m[2] + '" : ' + m[4].trim() + ' * ' + m[3]); } }
  var enRe = /definition\.(p\d+_enabled) is boolean/g, enm;
  while ((enm = enRe.exec(pre))) { if (!seen[enm[1]]) { seen[enm[1]] = true; defs.push('"' + enm[1] + '" : false'); } }
  var lsRe = /definition\.(p\d+_lineScribes) is array/g, lsm;
  while ((lsm = lsRe.exec(pre))) {
    if (seen[lsm[1]]) continue;
    seen[lsm[1]] = true;
    var lsDefArr = '[]';
    var callIdx = code.indexOf(', definition.' + lsm[1] + ')');
    if (callIdx > 0) {
      var callStart = code.lastIndexOf('_moveScribes(', callIdx);
      if (callStart >= 0) {
        var callSlice = code.slice(callStart, callIdx);
        var arrAt = callSlice.indexOf('[{');
        if (arrAt >= 0) {
          var savedArr = callSlice.slice(arrAt).trim();
          var amts = [];
          var amtRe = /"amount"\s*:\s*(?:\{\s*'value'\s*:\s*try\(([^)]+)\)[^}]*\}\.value|([^,}]+))/g, am;
          while ((am = amtRe.exec(savedArr))) {
            var expr = (am[1] || am[2] || '0 * inch').trim();
            amts.push('{ "lsEdges" : qNothing(), "lsAmount" : ' + expr + ' }');
          }
          if (amts.length) lsDefArr = '[' + amts.join(', ') + ']';
        }
      }
    }
    defs.push('"' + lsm[1] + '" : ' + lsDefArr);
  }
  if (/definition\.showBuildDetails is boolean/.test(pre)) defs.push('"showBuildDetails" : false');
  if (!defs.length) return code;
  lines[end] = '    }, { ' + defs.join(', ') + ' });';
  return lines.join('\n');
}
// Dec 26 (Eli): Onshape "Unused declaration" warnings. Helpers appended after the earlier unused-helper pass (the Panel Tool
// helpers, which carried FN_finishPanel and FN_hasFinishedPanel that nothing calls) stayed in the preset. Last step of
// generate and updatePreset: drop every top-level helper function that the finished code never reaches.
function dropUnreachedFunctions(code) {
  var lines = code.split('\n');
  function braces(l) {
    var t = l.replace(/"(?:[^"\\\\]|\\\\.)*"/g, '""').replace(/\/\/.*$/, ''), d = 0;
    for (var i = 0; i < t.length; i++) { if (t[i] === '{') d++; else if (t[i] === '}') d--; }
    return d;
  }
  // top-level helper functions: from the declaration line through the line where its braces close
  var blocks = [], k = 0;
  while (k < lines.length) {
    var m = /^(export\s+)?function\s+(\w+)\s*\(/.exec(lines[k]);
    if (!m) { k++; continue; }
    var d = 0, opened = false, e = k;
    for (; e < lines.length; e++) {
      d += braces(lines[e]);
      if (lines[e].indexOf('{') >= 0) opened = true;
      if (opened && d <= 0) break;
    }
    if (e >= lines.length) return code; // unbalanced: leave the code alone
    blocks.push({ name: m[2], start: k, end: e, exported: !!m[1] });
    k = e + 1;
  }
  if (!blocks.length) return code;
  var inBlock = {};
  blocks.forEach(function (b) { for (var i = b.start; i <= b.end; i++) inBlock[i] = true; });
  var outside = lines.filter(function (l, i) { return !inBlock[i]; }).join('\n');
  var names = [];
  blocks.forEach(function (b) { if (names.indexOf(b.name) < 0) names.push(b.name); });
  var bodyOf = {};
  blocks.forEach(function (b) { bodyOf[b.name] = (bodyOf[b.name] || '') + '\n' + lines.slice(b.start, b.end + 1).join('\n'); });
  var want = {};
  function scan(t) {
    names.forEach(function (n) {
      if (want[n]) return;
      var re = new RegExp('\\b' + n + '\\b', 'g'), mm;
      while ((mm = re.exec(t))) {
        if (/function\s+$/.test(t.slice(Math.max(0, mm.index - 12), mm.index))) continue; // its own declaration
        want[n] = true;
        return;
      }
    });
  }
  blocks.forEach(function (b) { if (b.exported) want[b.name] = true; });
  scan(outside);
  var grew = true;
  while (grew) {
    grew = false;
    var before = Object.keys(want).length;
    names.forEach(function (n) { if (want[n]) scan(bodyOf[n]); });
    if (Object.keys(want).length > before) grew = true;
  }
  var dropAt = {};
  var dropped = [];
  blocks.forEach(function (b) {
    if (want[b.name]) return;
    dropped.push(b.name);
    for (var i = b.start; i <= b.end; i++) dropAt[i] = true;
    // drop the blank line that separated this helper from the one before
    if (b.start > 0 && lines[b.start - 1].trim() === '' && !dropAt[b.start - 1]) dropAt[b.start - 1] = true;
  });
  if (!dropped.length) return code;
  return lines.filter(function (l, i) { return !dropAt[i]; }).join('\n');
}

function dropUnusedQueryVars(code) {
  var declRe = /^[ \t]*var\s+([A-Za-z_]\w*_query)\s*;\s*$/gm, m, cands = [];
  while ((m = declRe.exec(code))) cands.push(m[1]);
  if (!cands.length) return code;
  var out = code;
  cands.forEach(function (qn) {
    var reUse = new RegExp('\\b' + qn + '\\b', 'g');
    var stripped = out.replace(new RegExp('^[ \\t]*var\\s+' + qn + '\\s*;\\s*\\r?\\n?', 'gm'), '')
                      .replace(new RegExp('^[ \\t]*' + qn + '\\s*=[^;]*;\\s*\\r?\\n?', 'gm'), '');
    if (!reUse.test(stripped)) out = stripped;
  });
  return out;
}
function addShowBuildDetails(code) {
  if (!/defineFeature\s*\(/.test(code)) return code;
  if (!/definition\.showBuildDetails is boolean/.test(code)) {
    var lines = code.split('\n'), start = -1;
    for (var i = 0; i < lines.length; i++) if (/^\s*precondition\s*$/.test(lines[i])) { start = i; break; }
    if (start >= 0) {
      var depth = 0, seen = false, end = -1;
      for (var j = start + 1; j < lines.length; j++) {
        for (var c = 0; c < lines[j].length; c++) { if (lines[j][c] === '{') { depth++; seen = true; } else if (lines[j][c] === '}') depth--; }
        if (seen && depth <= 0) { end = j; break; }
      }
      if (end > 0) {
        var ind = (/^(\s*)/.exec(lines[end]))[1] + '    ';
        lines.splice(end, 0, ind + 'annotation { "Name" : "Show build details", "Default" : false }', ind + 'definition.showBuildDetails is boolean;');
        code = lines.join('\n');
      }
    }
  }
  code = code.replace(/\n([ \t]*)(\w+_noteFlush\(context, id\);)/g, function (m, ind, call, off, str) {
    var prev = str.slice(0, off).split('\n').pop();
    if (/showBuildDetails == true/.test(prev)) return m;
    return '\n' + ind + 'if (definition.showBuildDetails == true)\n' + ind + '    ' + call;
  });
  var defIdx = code.indexOf('defineFeature(');
  if (defIdx >= 0) {
    code = code.slice(0, defIdx) + code.slice(defIdx).replace(/\n([ \t]*)(reportFeatureInfo\([^;]+;)/g, function (m, ind, call, off, str) {
      var prev = str.slice(0, off).split('\n').pop();
      if (/showBuildDetails == true/.test(prev)) return m;
      return '\n' + ind + 'if (definition.showBuildDetails == true)\n' + ind + '    ' + call;
    });
  }
  return code;
}
function guardProfDimReads(code) {
  var defs = {};
  code.replace(/is(Length|Angle)\(definition\.(profDim_\w+), \{ \((inch|degree)\) : \[[^,\]]*, ([^,\]]+), /g, function (_, kind, id, unit, dflt) {
    defs[id] = dflt.trim() + ' * ' + unit;
    return _;
  });
  var lines = code.split("\n"), inPre = false, changed = false, depth = 0, seen = false;
  for (var i = 0; i < lines.length; i++) {
    var L = lines[i];
    if (!inPre && /^\s*precondition\s*$/.test(L)) { inPre = true; depth = 0; seen = false; }
    if (inPre) {
      for (var c = 0; c < L.length; c++) { if (L[c] === '{') { depth++; seen = true; } else if (L[c] === '}') depth--; }
    }
    var wasPre = inPre;
    if (inPre && seen && depth <= 0) inPre = false;
    if (wasPre || /^\s*\/\/ PRESET-MANIFEST/.test(L)) continue;
    var N = L.replace(/(?<![\w.])definition\.(profDim_\w+)\b/g, function (m, id, off, str) {
      if (defs[id] === undefined) return m;
      // already guarded
      if (/\?\s*$/.test(str.slice(Math.max(0, off - 6), off))) return m;
      if (/^\s*!= undefined \?/.test(str.slice(off + m.length, off + m.length + 20))) return m;
      changed = true;
      return '(definition.' + id + ' != undefined ? definition.' + id + ' : ' + defs[id] + ')';
    });
    lines[i] = N;
  }
  return changed ? lines.join('\n') : code;
}
function patchUpdatedPresetSketchFixes(code, fnName, notes) {
  var useSaved = 'definition.profUse == ' + fnName + 'SketchUse.SAVED';
  // ---- tied profile span (Step Wall)
  var tied = /preset-sketch-ext-span/.test(code) || /sketchEntityIdSc[.\d]*\$[A-Za-z0-9]+(right|left|top|bottom)(start|end)"/.test(code);
  if (tied && /"profileWidth"/.test(code) && sizeGroupBase(code, 'depth') !== null) {
    var changed = false;
    if (/definition\.profDim_profileWidth\b/.test(code)) {
      var base = sizeGroupBase(code, 'profileWidth');
      code = removeProfDimBox(code, 'profDim_profileWidth');
      code = code.replace(/\bdefinition\.profDim_profileWidth\b/g, base !== null ? trim6(base) + ' * inch' : 'presetSizes["depth"]');
      changed = true;
    }
    var spanLine = '        if (' + useSaved + ') presetSizes["profileWidth"] = presetSizes["depth"];';
    var oldFollow = new RegExp('\\n[ \\t]*if \\(' + useSaved.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\) presetSizes\\["profileWidth"\\] = presetSizes\\["profileWidth"\\] \\+ \\(presetSizes\\["(depth|width)"\\] - [^\\n]*;');
    if (oldFollow.test(code)) { code = code.replace(oldFollow, '\n' + spanLine); changed = true; }
    else if (code.indexOf('presetSizes["profileWidth"] = presetSizes["depth"]') < 0) {
      var szRe = /\n([ \t]*)(const|var) presetSizes = /;
      var sm = szRe.exec(code);
      if (sm) {
        var lineEnd = code.indexOf('\n', sm.index + 1);
        code = code.slice(0, lineEnd) + '\n' + spanLine + code.slice(lineEnd);
        changed = true;
      }
    }
    if (changed) {
      code = code.replace(/\n([ \t]*)const presetSizes = /, '\n$1var presetSizes = ');
      notes.push('Side profile: it is tied to the plan corners, so it now spans the plan depth (on the saved plan and on your own plan). The old "Side profile width" box is removed.');
    }
  }
  // ---- Steps - 3 style: floor-up height boxes that the sketch works out from the middle step and EQUAL risers
  if (/definition\.profDim_height2\b/.test(code) && /definition\.profDim_height3\b/.test(code) && !/definition\.profDim_step1\b/.test(code)) {
    var H = sizeGroupBase(code, 'height'), h2 = sizeGroupBase(code, 'height2'), h3 = sizeGroupBase(code, 'height3');
    if (H !== null && h2 !== null && h3 !== null && Math.abs(h2 - (H - h3)) < 0.01 && h3 - h2 > 0.01) {
      var mid = Math.round((h3 - h2) * 10000) / 10000;
      var anchorRe = /(\n[ \t]*annotation \{ "Name" : "(?:[^"\\]|\\.)*" \}\n[ \t]*isLength\(definition\.profDim_height1,[^\n]*\);)/;
      if (!anchorRe.test(code)) anchorRe = /(\n[ \t]*isLength\(definition\.profDim_height,[^\n]*\);)/;
      code = code.replace(anchorRe, '$1\n        annotation { "Name" : "Middle step height" }\n        isLength(definition.profDim_step1, { (inch) : [0, ' + trim6(mid) + ', 1000] } as LengthBoundSpec);');
      code = removeProfDimBox(code, 'profDim_height3');
      code = removeProfDimBox(code, 'profDim_height2');
      var run1Tied = /definition\.profDim_run1\b/.test(code) && /definition\.profDim_height1\b/.test(code);
      if (run1Tied) code = removeProfDimBox(code, 'profDim_run1');
      var h1 = /definition\.profDim_height1\b/.test(code) ? 'definition.profDim_height1' : 'presetSizes["height1"]';
      var rules = [
        '        if (' + useSaved + ') presetSizes["height1"] = ' + h1 + ';',
        '        if (' + useSaved + ') presetSizes["height2"] = presetSizes["height"] / 2 - definition.profDim_step1 / 2;',
        '        if (' + useSaved + ') presetSizes["height3"] = presetSizes["height"] / 2 + definition.profDim_step1 / 2;'
      ];
      if (run1Tied || /presetSizes\["run1"\]/.test(code)) rules.push('        if (' + useSaved + ') presetSizes["run1"] = presetSizes["height1"];');
      var szRe2 = /\n([ \t]*)(const|var) presetSizes = /;
      var sm2 = szRe2.exec(code);
      if (sm2) {
        var le2 = code.indexOf('\n', sm2.index + 1);
        // keep them after any span line already placed right after the sizes line
        var nextLine = code.slice(le2 + 1, code.indexOf('\n', le2 + 1));
        if (/presetSizes\["profileWidth"\] = /.test(nextLine)) le2 = code.indexOf('\n', le2 + 1);
        code = code.slice(0, le2) + '\n' + rules.join('\n') + code.slice(le2);
      }
      code = code.replace(/\n([ \t]*)const presetSizes = /, '\n$1var presetSizes = ');
      notes.push('Side profile: the sketch dimensions the middle step (' + trim6(mid) + ' in) and holds the bottom and top risers EQUAL, so the old "Side profile height 2" / "Side profile height 3" boxes' + (run1Tied ? ' and the "Side profile run 1" box' : '') + ' are replaced by one "Middle step height" box; those levels are worked out from Height, the notch and the middle step.');
    }
  }
  // ---- v1.2 (Dec 21, 2026): Step Wall style. The notch run (run1) is held EQUAL to the notch height (height1) in the sketch,
  // so the old "Side profile run 1" box goes and run1 follows the notch box (saved profile only).
  if (/definition\.profDim_run1\b/.test(code) && /definition\.profDim_height1\b/.test(code) && !/presetSizes\["run1"\] = presetSizes\["height1"\]/.test(code)) {
    var r1 = sizeGroupBase(code, 'run1'), h1b = sizeGroupBase(code, 'height1');
    if (r1 !== null && h1b !== null && Math.abs(r1 - h1b) < 0.001) {
      code = removeProfDimBox(code, 'profDim_run1');
      var run1Rule = '        if (' + useSaved + ') presetSizes["run1"] = presetSizes["height1"];';
      var szRe3 = /\n([ \t]*)(const|var) presetSizes = /;
      var sm3 = szRe3.exec(code);
      if (sm3) {
        var le3 = code.indexOf('\n', sm3.index + 1);
        // after any rules already placed right after the sizes line
        while (true) {
          var nlEnd = code.indexOf('\n', le3 + 1);
          var nl = code.slice(le3 + 1, nlEnd < 0 ? undefined : nlEnd);
          if (nlEnd > 0 && /^\s*if \(definition\.profUse == \w+SketchUse\.SAVED\) presetSizes\[/.test(nl)) le3 = nlEnd; else break;
        }
        code = code.slice(0, le3) + '\n' + run1Rule + code.slice(le3);
      }
      code = code.replace(/\n([ \t]*)const presetSizes = /, '\n$1var presetSizes = ');
      notes.push('Side profile: the notch run is held EQUAL to the notch height in the sketch, so the old "Side profile run 1" box is removed and the run follows the notch box.');
    }
  }
  return code;
}
function patchPresetSpeedups(code, fnName, notes) {
  var out = code;
  // 1. Replace O(N) qEverything solidCount in _noteReset / _collect with O(1) qCreatedBy(toolId)
  var nrRe = new RegExp('setVariable\\(context, "presetPartsNow", ' + escRe(fnName) + '_solidCount\\(context\\)\\);\\s*\\n?', 'g');
  if (nrRe.test(out)) {
    out = out.replace(nrRe, '');
  }
  var colRe = new RegExp(
    'const nowCount = ' + escRe(fnName) + '_solidCount\\(context\\);[\\s\\S]*?setVariable\\(context, "presetPartsNow", nowCount\\);'
  );
  if (colRe.test(out)) {
    out = out.replace(colRe, [
      'const addedCount = size(evaluateQuery(context, qBodyType(qCreatedBy(toolId, EntityType.BODY), BodyType.SOLID)));',
      '        var partsList = [];',
      '        try silent',
      '        {',
      '            partsList = getVariable(context, "presetParts");',
      '        }',
      '        partsList = append(partsList, toolName ~ " +" ~ addedCount);',
      '        setVariable(context, "presetParts", partsList);'
    ].join('\n'));
    if (notes) notes.push('Speed-up: replaced per-step full-studio solidCount scan with O(1) step count.');
  }
  // 2. Wrap preset body in beginCabinetBatch / endCabinetBatch / resetCabinetBatch when Cabinet Case is imported
  if (out.indexOf('fe69c4a464aa738d9c37f58f') >= 0 && out.indexOf('beginCabinetBatch(') < 0) {
    var resetCall = fnName + '_noteReset(context);';
    var flushCall = fnName + '_noteFlush(context, id);';
    if (out.indexOf(resetCall) >= 0 && out.indexOf(flushCall) >= 0) {
      out = out.replace(resetCall, resetCall + '\n        beginCabinetBatch(context);');
      // Put endCabinetBatch AFTER the flush call: older presets guard the flush with
      // if (definition.showBuildDetails == true), which only covers the next statement,
      // so an end placed before the flush would be skipped and the batch would never close.
      out = out.replace(flushCall, flushCall + '\n        endCabinetBatch(context, id + "presetBatch");');
      out = out.replace(/catch\s*\(presetError\)\s*\n\s*\{/, function (m) {
        return m + '\n            try silent\n            {\n                resetCabinetBatch(context);\n            }';
      });
      if (notes) notes.push('Speed-up: batched composite adds, orphan/face-frame syncs, and cutlist rebuilds to run once at the end of the preset.');
    }
  }
  // 3. Skip per-step _collect queries when Show build details is off (the default)
  var colFnRe = new RegExp('(function ' + escRe(fnName) + '_collect\\(context is Context, toolId is Id, toolName is string\\)\\s*\\n\\{\\n)');
  if (colFnRe.test(out) && out.indexOf('presetCollectOn') < 0) {
    out = out.replace(colFnRe, '$1    var collectOn = false;\n    try silent { collectOn = getVariable(context, "presetCollectOn") == true; }\n    if (!collectOn)\n        return;\n');
    var nrCall = fnName + '_noteReset(context);';
    if (out.indexOf(nrCall) >= 0) {
      out = out.replace(nrCall, nrCall + '\n        setVariable(context, "presetCollectOn", definition.showBuildDetails == true);');
    }
    if (notes) notes.push('Speed-up: skip per-step _collect queries when Show build details is off.');
  }
  return out;
}

function updatePreset(U, opts) {
  opts = opts || {};
  var tables = opts.tables || {};
  var newTypeName = (opts.name || U.typeName || 'Preset').trim();
  var fnName = U.fnName;
  var notes = [];
  var summary = {
    importsUpdated: 0,
    importsAdded: 0,
    settingsAdded: 0,
    madeAdjustable: 0,
    madeFixed: 0,
    suppressionChanged: 0,
    stepsRemoved: 0,
    stepsRestored: 0
  };

  var targetDoc = tables.toolsDocumentId || '52b729297d7bedfdf422e4c7';
  var targetVer = tables.toolsVersionId || (tables.boxesToolsVersions && tables.boxesToolsVersions[0]) || '';

  var usedParamNames = {};
  U.preParamOrder.forEach(function (n) { usedParamNames[n] = true; });
  function allocParam(base) {
    var cand = base.replace(/[^A-Za-z0-9_]/g, '_');
    if (!usedParamNames[cand]) { usedParamNames[cand] = true; return cand; }
    var n = 2;
    while (usedParamNames[cand + '_' + n]) n++;
    usedParamNames[cand + '_' + n] = true;
    return cand + '_' + n;
  }

  var extraEnums = {};
  var extraConvs = {};
  var needSuppModeEnum = false;
  var needSketchFaceUpd = false;
  var needSketchEdgeUpd = false;
  var needMirrorOriginUpd = false, needSplitRefUpd = false, needScribesUpd = false;
  var hasSuppModeEnum = new RegExp('export\\s+enum\\s+' + escRe(fnName + 'SuppMode') + '\\b').test(U.raw);

  function ensureLocalEnum(enumName) {
    var local = fnName + enumName;
    var conv = fnName + '_to' + enumName;
    var tab = (tables.enums && tables.enums[enumName]) || [];
    var shown = tab.filter(function (m) { return !m.hidden; });
    if (!U.enumConverters[conv] && !extraEnums[local] && !new RegExp('export\\s+enum\\s+' + escRe(local) + '\\b').test(U.raw)) {
      var elines = ['export enum ' + local, '{'];
      shown.forEach(function (m, i) {
        elines.push('    annotation { "Name" : ' + jsq(m.label || m.id) + ' }');
        elines.push('    ' + m.id + (i < shown.length - 1 ? ',' : ''));
      });
      elines.push('}');
      extraEnums[local] = elines.join('\n');
      var clines = ['function ' + conv + '(v is ' + local + ')', '{', '    const m = {'];
      shown.forEach(function (m, i) {
        clines.push('        ' + jsq(m.id) + ' : ' + enumName + '.' + m.id + (i < shown.length - 1 ? ',' : ''));
      });
      clines.push('    };', '    return m[toString(v)];', '}');
      extraConvs[local] = clines.join('\n');
    }
    return { local: local, conv: conv, shown: shown };
  }

  function makeParamDeclLines(pname, row, lab) {
    var c = row.cls || classify(row.value);
    if (c.kind === 'enum') {
      var ue = ensureLocalEnum(c.enumName);
      var memb = ue.shown.some(function (m) { return m.id === c.member; });
      var defMem = memb ? c.member : (ue.shown[0] ? ue.shown[0].id : c.member);
      return {
        decl: '        annotation { "Name" : ' + jsq(lab) + (defMem ? ', "Default" : ' + ue.local + '.' + defMem : '') + ' }\n        definition.' + pname + ' is ' + ue.local + ';\n',
        expr: ue.conv + '(definition.' + pname + ')'
      };
    }
    if (c.kind === 'length') {
      return {
        decl: '        annotation { "Name" : ' + jsq(lab) + ' }\n        isLength(definition.' + pname + ', { (inch) : [-1000, ' + trim6(c.q.num) + ', 1000] } as LengthBoundSpec);\n',
        expr: 'definition.' + pname
      };
    }
    if (c.kind === 'angle') {
      return {
        decl: '        annotation { "Name" : ' + jsq(lab) + ' }\n        isAngle(definition.' + pname + ', { (degree) : [-360, ' + trim6(c.q.num) + ', 360] } as AngleBoundSpec);\n',
        expr: 'definition.' + pname
      };
    }
    if (c.kind === 'int') {
      return {
        decl: '        annotation { "Name" : ' + jsq(lab) + ' }\n        isInteger(definition.' + pname + ', { (unitless) : [-100000, ' + trim6(c.q.num) + ', 100000] } as IntegerBoundSpec);\n',
        expr: 'definition.' + pname
      };
    }
    if (c.kind === 'number') {
      return {
        decl: '        annotation { "Name" : ' + jsq(lab) + ' }\n        isReal(definition.' + pname + ', { (unitless) : [-100000, ' + trim6(c.q.num) + ', 100000] } as RealBoundSpec);\n',
        expr: 'definition.' + pname
      };
    }
    if (c.kind === 'bool') {
      return {
        decl: '        annotation { "Name" : ' + jsq(lab) + ', "Default" : ' + (c.val ? 'true' : 'false') + ' }\n        definition.' + pname + ' is boolean;\n',
        expr: 'definition.' + pname
      };
    }
    if (c.kind === 'string') {
      return {
        decl: '        annotation { "Name" : ' + jsq(lab) + ', "Default" : ' + jsq(c.val) + ' }\n        definition.' + pname + ' is string;\n',
        expr: 'definition.' + pname
      };
    }
    return null;
  }

  var edits = [];
  var newPreDecls = [];
  var preRemovals = {};
  var preLabelUpdates = {};
  var profDimFixed = {};
  var neededStudios = {};
  var needGeometryStd = false;

  var activeSteps = U.steps.filter(function (s) { return s.include; });
  var totalActive = activeSteps.length;
  var existingFidSet = {};
  U.steps.forEach(function (s) { if (!s.isRestoredCandidate && s.include) existingFidSet[s.fid] = true; });
  var shapeStep = U.steps.filter(function (s) { return !s.isRestoredCandidate && s.fn === 'cabinetShape'; })[0];

  function rewriteQueryIds(qExpr) {
    return String(qExpr).replace(/\b[A-Za-z_]\w*::/g, '');
  }

  function wrapStepWithSuppression(innerText, step, stepNum) {
    var trimmed = innerText.replace(/^\n+/, '').replace(/\n+$/, '');
    if (step.suppressionMode === 'checkbox') {
      var enParam = (step.suppParamName && /_enabled$/.test(step.suppParamName)) ? step.suppParamName : allocParam('p' + stepNum + '_enabled');
      var cbLabel = (step.suppLabel && step.suppLabel.trim()) ? step.suppLabel.trim() : ('Include ' + step.name);
      var cbDecl = '        annotation { "Name" : ' + jsq(cbLabel) + ', "Default" : false }\n        definition.' + enParam + ' is boolean;\n';
      if (!U.preParams[enParam]) {
        newPreDecls.push(cbDecl);
      } else if (cbLabel !== (U.preParams[enParam].label || '')) {
        preLabelUpdates[enParam] = cbDecl;
      }
      var indented = trimmed.split('\n').map(function (l) { return '    ' + l; }).join('\n');
      return '        if (definition.' + enParam + ')\n        {\n' + indented + '\n        }';
    }
    if (step.suppressionMode === 'dynamic') {
      needSuppModeEnum = true;
      var spParam = (step.suppParamName && /_suppMode$/.test(step.suppParamName)) ? step.suppParamName : allocParam('p' + stepNum + '_suppMode');
      var dynText = (step.dynamicSuppressionExpr || '').trim() || 'false';
      var rawPol = step.dynamicSuppressionPolarity || 'unsuppressed';
      var mUnU = /^(?:unsuppressed\s+if|run\s+(?:if|when))\s*:?\s*/i.exec(dynText);
      var mSuU = /^(?:suppressed?\s+(?:if|when))\s*:?\s*/i.exec(dynText);
      if (mUnU) { rawPol = 'unsuppressed'; dynText = dynText.slice(mUnU[0].length).trim(); }
      else if (mSuU) { rawPol = 'suppressed'; dynText = dynText.slice(mSuU[0].length).trim(); }
      var compiled = vsToFs(dynText || 'false', function (vn) { return 'try(getVariable(context, ' + jsq(vn) + '))'; });
      var condExpr = compiled ? (rawPol === 'suppressed' ? ('!(try(' + compiled + ') == true)') : ('(try(' + compiled + ') == true)')) : 'true';
      var lblText = step.name + ' - ' + (rawPol === 'suppressed' ? 'Suppressed if ' : 'Unsuppressed if ') + (dynText || 'false');
      var declText = '        annotation { "Name" : ' + jsq(lblText) + ', "Default" : ' + fnName + 'SuppMode.AUTO, "UIHint" : UIHint.SHOW_LABEL }\n        definition.' + spParam + ' is ' + fnName + 'SuppMode;\n';
      if (U.preParams[spParam]) {
        preLabelUpdates[spParam] = declText;
      } else {
        newPreDecls.push(declText);
      }
      var indentedD = trimmed.split('\n').map(function (l) { return '    ' + l; }).join('\n');
      return '        if (definition.' + spParam + ' == ' + fnName + 'SuppMode.ON || (definition.' + spParam + ' == ' + fnName + 'SuppMode.AUTO && (' + condExpr + ')))\n        {\n' + indentedD + '\n        }';
    }
    return trimmed;
  }

  function buildRestoredStepCode(step, stepNum) {
    var f = step.origFeature;
    var fPrefix = 'p' + stepNum + '_';
    if (f.isCustom && tables.toolStudio && tables.toolStudio[f.fn] && tables.studios) {
      var el = tables.studios[tables.toolStudio[f.fn]];
      if (el) neededStudios[el] = true;
    } else if (!f.isCustom) {
      needGeometryStd = true;
    }

    var mapLines = [];
    var seen = {};
    var defTab = (tables.defaults && tables.defaults[f.fn]) || {};

    step.rows.forEach(function (r) {
      seen[r.key] = true;
      var val;
      if (r.kind === 'query') {
        var qs = queryStatus(f, r, existingFidSet);
        if (qs.status === 'baked' && qs.inn.length) {
          var innerTxt = qs.inn.map(function (x) { return rewriteQueryIds(x); });
          if (f.fn === 'cabinetFaceFrame' && r.key === 'face' && shapeStep && new RegExp('\\b' + escRe(fnName + '_frontFace') + '\\s*\\(').test(U.raw)) {
            val = fnName + '_frontFace(context, id + ' + jsq(shapeStep.fid) + ', qUnion([' + innerTxt.join(', ') + ']), 1, -1)';
          } else {
            val = 'qUnion([' + innerTxt.join(', ') + '])';
          }
        } else {
          val = 'qNothing()';
          if (qs.ext && qs.ext.length) notes.push('Restored "' + f.name + '" / ' + r.key + ': original selection pointed outside this cabinet, so it was cleared.');
        }
      } else if (r.kind === 'pickArray') {
        val = r.value || '[]';
      } else if (r.expose) {
        var pname = allocParam(fPrefix + r.key);
        var mk = makeParamDeclLines(pname, r, r.label || niceCaption(r, f.name));
        if (mk) { newPreDecls.push(mk.decl); val = mk.expr; summary.madeAdjustable++; }
        else val = r.value;
      } else if (r.keep === false && r.defText) {
        val = r.defText;
      } else {
        val = r.value;
      }
      mapLines.push('            ' + jsq(r.key) + ' : ' + val);
    });

    Object.keys(defTab).forEach(function (k) {
      if (seen[k]) return;
      mapLines.push('            ' + jsq(k) + ' : ' + specToDefaultExpr(defTab[k]));
    });

    var stageText = f.name + ' (step ' + stepNum + ' of ' + totalActive + ')';
    var innerLines = /^cabinet[A-Za-z0-9_]*$/.test(f.fn || '') ? [
      '        // ' + f.name + ' (restored from original Show code)',
      '        presetStage = ' + jsq(stageText) + ';',
      '        presetStageId = id + ' + jsq(f.fid) + ';',
      '        {',
      '            presetStageTool = ' + jsq(f.fn) + ';',
      '            presetStageDef = {',
      mapLines.join(',\n') + ' };',
      '            ' + f.fn + '(context, id + ' + jsq(f.fid) + ', presetStageDef);',
      '            presetStageTool = "";',
      '            presetStageDef = undefined;',
      '        }',
      '        ' + fnName + '_collect(context, id + ' + jsq(f.fid) + ', ' + jsq(f.name) + ');'
    ] : [
      '        // ' + f.name + ' (restored from original Show code)',
      '        presetStage = ' + jsq(stageText) + ';',
      '        presetStageId = id + ' + jsq(f.fid) + ';',
      '        ' + f.fn + '(context, id + ' + jsq(f.fid) + ', {',
      mapLines.join(',\n') + ' });',
      '        ' + fnName + '_collect(context, id + ' + jsq(f.fid) + ', ' + jsq(f.name) + ');'
    ];
    return wrapStepWithSuppression(innerLines.join('\n'), step, stepNum) + '\n';
  }

  var restoredAfter = {};
  var restoredAtEnd = [];
  U.steps.forEach(function (s) {
    if (!s.isRestoredCandidate || !s.include) return;
    summary.stepsRestored++;
    if (s.insertAfterFid && existingFidSet[s.insertAfterFid]) {
      restoredAfter[s.insertAfterFid] = restoredAfter[s.insertAfterFid] || [];
      restoredAfter[s.insertAfterFid].push(s);
    } else {
      restoredAtEnd.push(s);
    }
  });

  var activeCounter = 0;
  U.steps.forEach(function (step) {
    if (step.isRestoredCandidate) return;

    if (step.profDims && step.profDims.length) {
      step.profDims.forEach(function (pd) {
        if (pd.wasExposed && !pd.expose) {
          preRemovals[pd.paramName] = true;
          profDimFixed[pd.paramName] = pd.defaultExpr;
          summary.madeFixed++;
        } else if (pd.wasExposed && pd.expose && U.preParams[pd.paramName] && pd.label !== U.preParams[pd.paramName].label) {
          var oldT = U.preParams[pd.paramName].rawText;
          preLabelUpdates[pd.paramName] = oldT.replace(/"Name"\s*:\s*"(?:[^"\\]|\\.)*"/, '"Name" : ' + jsq(pd.label));
        }
      });
    }

    if (!step.include) {
      summary.stepsRemoved++;
      if (step.suppParamName) preRemovals[step.suppParamName] = true;
      step.rows.forEach(function (r) { if (r.wasExposed && r.origParamName) preRemovals[r.origParamName] = true; });
      edits.push({ start: step.rawStart, end: step.rawEnd, text: '' });
      notes.push('Removed step "' + step.name + '".');
      return;
    }

    activeCounter++;
    var origSupp = step.suppParamName ? (/_enabled$/.test(step.suppParamName) ? 'checkbox' : 'dynamic') : 'none';
    if (step.suppressionMode !== origSupp) {
      summary.suppressionChanged++;
      if (step.suppParamName) preRemovals[step.suppParamName] = true;
    }

    var innerText = U.raw.slice(step.innerStart, step.innerEnd);
    if (origSupp !== 'none') {
      innerText = innerText.replace(/^\n/, '').replace(/\n[ \t]*$/, '').split('\n').map(function (l) {
        return l.indexOf('    ') === 0 ? l.slice(4) : l;
      }).join('\n');
    }

    if (step.origName && step.origName !== step.name && /#[A-Za-z_]\w*/.test(step.origName)) {
      var origRe = new RegExp(escRe(step.origName), 'g');
      innerText = innerText.replace(origRe, step.name);
    }
    if (innerText.indexOf('mirror(') >= 0 && (innerText.indexOf('mateConnector(') >= 0 || innerText.indexOf('_mirrorOrigin(') >= 0)) {
      var shapeStU = U.steps.filter(function (st) { return !st.isRestoredCandidate && st.kind === 'tool' && st.fn === 'cabinetShape'; })[0];
      var planBoxM = null;
      if (U.preParams) {
        Object.keys(U.preParams).forEach(function (pk) { if (!planBoxM && /_planBox$/.test(pk)) planBoxM = pk; });
      }
      var planOwnM = planBoxM ? ('!isQueryEmpty(context, definition.' + planBoxM + ')') : 'false';
      if (shapeStU && shapeStU.fid) {
        var wmU = wrapMirrorOriginCode(innerText, fnName, shapeStU.fid, planOwnM);
        if (wmU.used) {
          innerText = wmU.code;
          needSketchFaceUpd = true;
          needSketchEdgeUpd = true;
          needMirrorOriginUpd = true;
        }
      }
    }
    if (step.kind === 'sketch' && step.stepNum > 1) {
      var priorStAll = U.steps.filter(function (st) { return !st.isRestoredCandidate && st.include && st.index < step.index; });
      var plVarM = /var\s+(p\d+_planeQ)\s*=/.exec(innerText);
      var hostPlVar = plVarM ? plVarM[1] : null;
      var planStepU = U.steps.filter(function (st) { return !st.isRestoredCandidate && st.kind === 'sketch' && st.stepNum === 1; })[0];
      var planBoxU = null;
      if (U.preParams) {
        Object.keys(U.preParams).forEach(function (pk) { if (!planBoxU && /_planBox$/.test(pk)) planBoxU = pk; });
      }
      var planOwnU = planBoxU ? ('!isQueryEmpty(context, definition.' + planBoxU + ')') : 'false';
      if (planBoxU && innerText.indexOf('_mcPlaneMoved(') >= 0) {
        innerText = innerText.replace(/(^|\n)([ \t]*)(skConstraint\([^;\n]*"external(?:First|Second|Entity1|Entity2)"[^;\n]*;)/g, function (all, nl, ind, call) {
          return nl + ind + 'if (isQueryEmpty(context, definition.' + planBoxU + ')) { ' + call + ' }';
        });
      }
      var upgU = upgradeSecondarySketchConstraints(innerText, fnName, hostPlVar, priorStAll, planStepU ? planStepU.fid : null, planOwnU);
      innerText = upgU.body;
      if (upgU.usedEdge) needSketchEdgeUpd = true;
      innerText = stripUnusedQueryVars(innerText);
      var plM = /(var\s+(p\d+_planeQ)\s*=\s*definition\.(p\d+_plane);\s*\n\s*if\s*\(isQueryEmpty\(context,\s*\2\)\)\s*\n\s*\2\s*=\s*)([^;]+)(;)/.exec(innerText);
      if (plM) {
        var savedPlExpr = plM[4].trim();
        if (savedPlExpr.indexOf('_sketchFace(') < 0) {
          var priorSt = U.steps.filter(function (st) { return !st.isRestoredCandidate && st.include && st.index < step.index; });
          var hs = describeHostFace(savedPlExpr, priorSt);
          if (hs) {
            needSketchFaceUpd = true;
            var wrappedPl = fnName + '_sketchFace(context, id, ' + savedPlExpr + ', { "owner" : ' + jsq(hs.owner) + ', "sub" : ' + jsq(hs.sub) + ', "fallback" : ' + jsq(hs.fallback) + ', "side" : ' + jsq(hs.side) + ' })';
            innerText = innerText.slice(0, plM.index) + plM[1] + wrappedPl + plM[5] + innerText.slice(plM.index + plM[0].length);
            plM = /(var\s+(p\d+_planeQ)\s*=\s*definition\.(p\d+_plane);\s*\n\s*if\s*\(isQueryEmpty\(context,\s*\2\)\)\s*\n\s*\2\s*=\s*)([^;]+)(;)/.exec(innerText);
          }
        }
        if (plM && innerText.indexOf('could not find the cabinet face to draw it on') < 0 && innerText.indexOf('the saved face on this cabinet was not found') < 0) {
          var guardIns = '\n        if (isQueryEmpty(context, ' + plM[2] + '))\n            throw regenError(' + jsq(step.name + ': could not find the cabinet face to draw it on. Pick a face or plane in "' + step.name + ' - plane to draw it on".') + ', ["' + plM[3] + '"]);';
          innerText = innerText.slice(0, plM.index + plM[0].length) + guardIns + innerText.slice(plM.index + plM[0].length);
        }
      }
    }
    if (step.kind === 'tool' && step.callMapStart >= 0 && step.callMapEnd > step.callMapStart) {
      var relMapStart = step.callMapStart - step.innerStart;
      var relMapEnd = step.callMapEnd - step.innerStart;
      var mapLines = [];
      step.rows.forEach(function (r) {
        if (r.isNewFromTool) summary.settingsAdded++;
        var valExpr;
        if (r.locked) {
          valExpr = r.origExpr;
        } else if (r.expose) {
          if (r.wasExposed && r.origParamName) {
            valExpr = r.origExpr;
            if (U.preParams[r.origParamName] && r.label !== U.preParams[r.origParamName].label) {
              preLabelUpdates[r.origParamName] = U.preParams[r.origParamName].rawText.replace(/"Name"\s*:\s*"(?:[^"\\]|\\.)*"/, '"Name" : ' + jsq(r.label));
            }
          } else {
            var pname = allocParam('p' + step.stepNum + '_' + r.key);
            var mk = makeParamDeclLines(pname, r, r.label || niceCaption(r, step.name));
            if (mk) {
              newPreDecls.push(mk.decl);
              valExpr = mk.expr;
              summary.madeAdjustable++;
            } else {
              valExpr = r.value;
            }
          }
        } else {
          if (r.wasExposed && r.origParamName) {
            preRemovals[r.origParamName] = true;
            summary.madeFixed++;
          }
          valExpr = (r.keep === false && r.defText) ? r.defText : r.value;
        }
        mapLines.push('            ' + jsq(r.key) + ' : ' + valExpr);
      });
      (step.missingInternals || []).forEach(function (mi) {
        summary.settingsAdded++;
        mapLines.push('            ' + jsq(mi.key) + ' : ' + mi.defText);
      });

      var newMapText = '{\n' + mapLines.join(',\n') + ' }';
      var stagedBlock = '{\n            presetStageTool = ' + jsq(step.fn) + ';\n            presetStageDef = ' + newMapText + ';\n            ' + step.fn + '(context, id + ' + jsq(step.fid) + ', presetStageDef);\n            presetStageTool = "";\n            presetStageDef = undefined;\n        }';
      if (step.callStyle === 'stageDef') {
        var dm2 = /\bpresetStageDef\s*=\s*\{/.exec(innerText);
        if (dm2) {
          var mo2 = dm2.index + dm2[0].length - 1;
          var mc2 = matchClose(innerText, mo2, '{', '}');
          if (mc2 > mo2) innerText = innerText.slice(0, mo2) + newMapText + innerText.slice(mc2 + 1);
        }
      } else {
        var cm2 = new RegExp('\\b' + escRe(step.fn) + '\\s*\\(\\s*context\\s*,\\s*id\\s*\\+\\s*' + escRe(jsq(step.fid)) + '\\s*,\\s*\\{').exec(innerText);
        if (cm2) {
          var mo2 = cm2.index + cm2[0].length - 1;
          var mc2 = matchClose(innerText, mo2, '{', '}');
          var callEnd = mc2 + 1;
          while (callEnd < innerText.length && /\s/.test(innerText[callEnd])) callEnd++;
          if (innerText[callEnd] === ')') callEnd++;
          while (callEnd < innerText.length && /\s/.test(innerText[callEnd])) callEnd++;
          if (innerText[callEnd] === ';') callEnd++;
          if (mc2 > mo2) innerText = innerText.slice(0, cm2.index) + stagedBlock + innerText.slice(callEnd);
        }
      }
    }

    if (step.kind === 'tool' && (step.fn === 'cabinetCustomPart' || step.fn === 'cabinetCountertop') && innerText.indexOf('_regionsQ') < 0) {
      var rgM = /"(regions|ctRegion)"\s*:\s*qUnion\(\[qSketchRegion\(id \+ "([^"]+)", true\)\]\)/.exec(innerText);
      if (rgM) {
        var rgKey = rgM[1], rgSkFid = rgM[2], rgVar = 'p' + step.stepNum + '_' + rgKey + 'Q';
        var rgSkStep = U.steps.filter(function (st) { return st.fid === rgSkFid; })[0];
        var rgSkName = rgSkStep ? rgSkStep.name : rgSkFid;
        var rgPlaneParam = rgSkStep ? ('p' + rgSkStep.stepNum + '_plane') : null;
        var rgFault = (rgPlaneParam && U.preParams[rgPlaneParam]) ? ('["' + rgPlaneParam + '"]') : '[]';
        var rgPre = '        var ' + rgVar + ' = qUnion([qSketchRegion(id + ' + jsq(rgSkFid) + ', true)]);\n'
          + '        if (isQueryEmpty(context, ' + rgVar + '))\n'
          + '            ' + rgVar + ' = qUnion([qSketchRegion(id + ' + jsq(rgSkFid) + ', false)]);\n'
          + '        if (isQueryEmpty(context, ' + rgVar + '))\n'
          + '            throw regenError(' + jsq(step.name + ': the sketch ' + rgSkName + ' made no closed region (') + ' ~ size(evaluateQuery(context, qCreatedBy(id + ' + jsq(rgSkFid) + ', EntityType.EDGE))) ~ " sketch edge(s) and " ~ size(evaluateQuery(context, qCreatedBy(id + ' + jsq(rgSkFid) + ', EntityType.FACE))) ~ ' + jsq(' region(s)). Check that ' + rgSkName + ' solved cleanly or pick its plane.') + ', ' + rgFault + ');\n';
        innerText = innerText.replace(rgM[0], '"' + rgKey + '" : ' + rgVar);
        var stgAt = innerText.indexOf('presetStageTool =');
        if (stgAt >= 0) {
          var lineStart = innerText.lastIndexOf('\n', stgAt);
          innerText = innerText.slice(0, lineStart + 1) + rgPre + innerText.slice(lineStart + 1);
        }
      }
    }
    if (step.kind === 'tool' && step.fn === 'cabinetShape') {
      var lsParamU = 'p' + step.stepNum + '_lineScribes';
      if (!U.preParams[lsParamU] && innerText.indexOf('definition.' + lsParamU) < 0) {
        var lsKeyRe = /"lineScribes"\s*:\s*/;
        var lsKeyM = lsKeyRe.exec(innerText);
        if (lsKeyM) {
          var vStart = lsKeyM.index + lsKeyM[0].length;
          var depth = 0, inStr = false, esc = false, vEnd = vStart;
          for (var vi = vStart; vi < innerText.length; vi++) {
            var ch = innerText[vi];
            if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === inStr) inStr = false; continue; }
            if (ch === '"' || ch === "'") { inStr = ch; continue; }
            if (ch === '(' || ch === '[' || ch === '{') depth++;
            else if (ch === ')' || ch === ']' || ch === '}') { if (depth === 0) { vEnd = vi; break; } depth--; }
            else if (ch === ',' && depth === 0) { vEnd = vi; break; }
            vEnd = vi + 1;
          }
          var oldLsVal = innerText.slice(vStart, vEnd).trim();
          var savedLsExpr = '[]';
          var msCallPrefix = null;
          if (/^\[/.test(oldLsVal)) {
            savedLsExpr = oldLsVal;
          } else if (oldLsVal.indexOf('_moveScribes(') >= 0) {
            var arrPos = oldLsVal.indexOf('[');
            var lastClose = oldLsVal.lastIndexOf(')');
            if (arrPos >= 0 && lastClose > arrPos) {
              msCallPrefix = oldLsVal.slice(0, arrPos);
              savedLsExpr = oldLsVal.slice(arrPos, lastClose).trim();
            }
          }
          var lsDefAmtU = 0.5;
          var amtMU = /"amount"\s*:\s*(?:\{\s*'value'\s*:\s*try\(\s*(-?[\d.]+)\s*\*\s*inch|(-?[\d.]+)\s*\*\s*inch)/.exec(savedLsExpr);
          if (amtMU) lsDefAmtU = Number(amtMU[1] || amtMU[2]);
          if (!isFinite(lsDefAmtU)) lsDefAmtU = 0.5;
          var uVarU = 'false', oQU = 'qNothing()', pVarU = 'qNothing()', fPickU = 'qNothing()', oFacesU = 'qNothing()';
          if (msCallPrefix) {
            var newLsExpr = msCallPrefix + savedLsExpr + ', definition.' + lsParamU + ')';
            innerText = innerText.slice(0, vStart) + newLsExpr + innerText.slice(vEnd);
          } else {
            var pfxU = 'p' + step.stepNum + '_';
            if (innerText.indexOf(pfxU + 'planQUser') >= 0) uVarU = pfxU + 'planQUser';
            if (innerText.indexOf(pfxU + 'planQ') >= 0) pVarU = pfxU + 'planQ';
            if (U.preParams[pfxU + 'planFront']) fPickU = 'definition.' + pfxU + 'planFront';
            if (innerText.indexOf(pfxU + 'ownFacesQ') >= 0) oFacesU = pfxU + 'ownFacesQ';
            var newLsExpr2 = fnName + '_moveScribes(context, id, ' + uVarU + ', ' + oQU + ', ' + pVarU + ', ' + fPickU + ', ' + oFacesU + ', ' + savedLsExpr + ', definition.' + lsParamU + ')';
            innerText = innerText.slice(0, vStart) + newLsExpr2 + innerText.slice(vEnd);
          }
          newPreDecls.push(
            '        annotation { "Name" : "Line scribes", "Item name" : "Line scribe", "Item label template" : "#lsAmount" }\n' +
            '        definition.' + lsParamU + ' is array;\n' +
            '        for (var item in definition.' + lsParamU + ')\n' +
            '        {\n' +
            '            annotation { "Name" : "Cabinet shape line(s) (leave empty for saved line)", "Filter" : EntityType.EDGE && GeometryType.LINE }\n' +
            '            item.lsEdges is Query;\n' +
            '            annotation { "Name" : "Scribe" }\n' +
            '            isLength(item.lsAmount, { (inch) : [-100, ' + lsDefAmtU + ', 100] } as LengthBoundSpec);\n' +
            '        }\n'
          );
          needScribesUpd = true;
          summary.madeAdjustable++;
          notes.push('Upgraded Line scribes on ' + step.name + ' to an adjustable list (pick lines, set amounts, add/remove; pre-filled with saved scribes).');
        }
      }
    }
    if (step.kind === 'tool' && step.fn === 'cabinetCustomPart' && shapeStep && innerText.indexOf('_cabinetQ') < 0) {
      var cbM = /"cabinet"\s*:\s*(qUnion\(\[[^\]]+\]\))/.exec(innerText);
      if (cbM) {
        var cbVar = 'p' + step.stepNum + '_cabinetQ';
        var cbPre = '        var ' + cbVar + ' = ' + cbM[1] + ';\n'
          + '        if (isQueryEmpty(context, ' + cbVar + '))\n'
          + '            ' + cbVar + ' = qBodyType(qCreatedBy(id + ' + jsq(shapeStep.fid) + ', EntityType.BODY), BodyType.SOLID);\n';
        innerText = innerText.replace(cbM[0], '"cabinet" : ' + cbVar);
        var stgAtC = innerText.indexOf('presetStageTool =');
        if (stgAtC >= 0) {
          var lsC = innerText.lastIndexOf('\n', stgAtC);
          innerText = innerText.slice(0, lsC + 1) + cbPre + innerText.slice(lsC + 1);
        }
      }
    }
    if (step.kind === 'tool' && step.fn === 'cabinetRemoveParts') {
      var shapeStS = U.steps.filter(function (st) { return !st.isRestoredCandidate && st.kind === 'tool' && st.fn === 'cabinetShape'; })[0];
      var planBoxS = null;
      if (U.preParams) Object.keys(U.preParams).forEach(function (pk) { if (!planBoxS && /_planBox$/.test(pk)) planBoxS = pk; });
      var planOwnS = planBoxS ? ('!isQueryEmpty(context, definition.' + planBoxS + ')') : 'false';
      if (shapeStS && shapeStS.fid) {
        var wsU = wrapSplitCode(innerText, fnName, shapeStS.fid, planOwnS, splitRoleFor(U.raw, fnName + ' ' + (U.typeName || '') + ' ' + (U.name || '')));
        if (wsU.used) { innerText = wsU.code; needSplitRefUpd = true; }
      }
    }
    var finalStepText = wrapStepWithSuppression(innerText, step, step.stepNum) + '\n';
    if (step.kind === 'sketch' && step.stepNum > 1 && step.suppressionMode === 'none' && !/^\s*if\s*\(definition\.p\d+_enabled/.test(finalStepText)) {
      var skGateParams = [], skAllCb = true;
      for (var ci2 = step.index + 1; ci2 < U.steps.length; ci2++) {
        var cs2 = U.steps[ci2];
        if (!cs2.include) continue;
        var csRaw = cs2.isRestoredCandidate ? '' : U.raw.slice(cs2.innerStart, cs2.innerEnd);
        if (csRaw.indexOf(step.fid) >= 0) {
          if (cs2.kind === 'sketch' || cs2.suppressionMode !== 'checkbox') { skAllCb = false; break; }
          var gp2 = (cs2.suppParamName && /_enabled$/.test(cs2.suppParamName)) ? cs2.suppParamName : ('p' + cs2.stepNum + '_enabled');
          if (skGateParams.indexOf(gp2) < 0) skGateParams.push(gp2);
        }
      }
      if (skAllCb && skGateParams.length) {
        var skCond2 = skGateParams.map(function (g) { return 'definition.' + g; }).join(' || ');
        var skTrim = finalStepText.replace(/^\n+/, '').replace(/\n+$/, '');
        var skInd = skTrim.split('\n').map(function (l) { return '    ' + l; }).join('\n');
        finalStepText = '        if (' + skCond2 + ')\n        {\n' + skInd + '\n        }\n';
      }
    }
    if (restoredAfter[step.fid]) {
      restoredAfter[step.fid].forEach(function (rs) {
        activeCounter++;
        finalStepText += buildRestoredStepCode(rs, activeCounter);
      });
    }
    edits.push({ start: step.rawStart, end: step.rawEnd, text: finalStepText });
  });

  if (restoredAtEnd.length) {
    var tailRestored = '';
    restoredAtEnd.forEach(function (rs) {
      activeCounter++;
      tailRestored += buildRestoredStepCode(rs, activeCounter);
    });
    edits.push({ start: U.body.stepsEnd, end: U.body.stepsEnd, text: tailRestored });
  }

  // Ensure sketch defaults: main planUse -> OWN, secondary profUse -> SAVED
  if (U.preParams && U.preParams.planUse) {
    var puRaw = U.raw.slice(U.preParams.planUse.rawStart, U.preParams.planUse.rawEnd);
    var puFixed = puRaw.replace(/("Default"\s*:\s*[A-Za-z_]\w*\.)SAVED\b/, '$1OWN');
    if (puFixed !== puRaw) {
      edits.push({ start: U.preParams.planUse.rawStart, end: U.preParams.planUse.rawEnd, text: puFixed });
      notes.push('Set Plan sketch default to My own sketch.');
    }
  }
  if (U.preParams && U.preParams.profUse) {
    var prRaw = U.raw.slice(U.preParams.profUse.rawStart, U.preParams.profUse.rawEnd);
    var prFixed = prRaw.replace(/("Default"\s*:\s*[A-Za-z_]\w*\.)OWN\b/, '$1SAVED');
    if (prFixed !== prRaw) {
      edits.push({ start: U.preParams.profUse.rawStart, end: U.preParams.profUse.rawEnd, text: prFixed });
      notes.push('Set Side profile sketch default to Saved sketch.');
    }
  }

  var typeM2 = /"Feature Type Name"\s*:\s*"(?:[^"\\]|\\.)*"/.exec(U.raw);
  if (typeM2 && newTypeName !== U.typeName) {
    edits.push({ start: typeM2.index, end: typeM2.index + typeM2[0].length, text: '"Feature Type Name" : ' + jsq(newTypeName) });
  }

  var importedEls = {};
  var lastImpEnd = 0;
  U.imports.forEach(function (imp) {
    importedEls[imp.elementId] = true;
    if (imp.end > lastImpEnd) lastImpEnd = imp.end;
    if (imp.isStd && needGeometryStd && /common\.fs$/.test(imp.path)) {
      edits.push({ start: imp.start, end: imp.end, text: 'import(path : "onshape/std/geometry.fs", version : "' + imp.version + '");' });
    } else if (imp.needsUpdate) {
      summary.importsUpdated++;
      edits.push({ start: imp.start, end: imp.end, text: 'import(path : "' + imp.targetPath + '", version : "' + imp.targetVersion + '");' });
    }
  });
  var addImps = [];
  Object.keys(neededStudios).forEach(function (el) {
    if (importedEls[el]) return;
    var mv = (tables.studioVersions && tables.studioVersions[el]) || '';
    if (mv && targetVer) {
      summary.importsAdded++;
      addImps.push('import(path : "' + targetDoc + '/' + targetVer + '/' + el + '", version : "' + mv + '");');
    }
  });
  if (addImps.length && lastImpEnd > 0) {
    edits.push({ start: lastImpEnd, end: lastImpEnd, text: '\n' + addImps.join('\n') });
  }

  var activeToolFns = [];
  U.steps.forEach(function (st) {
    if (st.include && st.kind === 'tool' && st.fn) activeToolFns.push(st.fn);
  });
  var expectedBlock = buildExpectedSettingsFs(fnName, activeToolFns, tables);
  var skFaceBlock = (needSketchFaceUpd && U.raw.indexOf('function ' + fnName + '_sketchFace(') < 0) ? ('\n\n' + FS_SKETCHFACE.join('\n').replace(/\bFN_/g, fnName + '_')) : '';
  var hasOldSkEdge = U.raw.indexOf('function ' + fnName + '_sketchEdge(') >= 0;
  var upgradeSkEdge = needSketchEdgeUpd || hasOldSkEdge;
  var skEdgeBlock = upgradeSkEdge ? ('\n\n' + FS_SKETCHEDGE.join('\n').replace(/\bFN_/g, fnName + '_')) : '';
  var mirrorOrigBlock = needMirrorOriginUpd ? ('\n\n' + FS_MIRRORORIGIN.join('\n').replace(/\bFN_/g, fnName + '_')) : '';
  var splitRefBlock = (needSplitRefUpd && U.raw.indexOf('function ' + fnName + '_splitRef(') < 0) ? ('\n\n' + FS_SPLITREF.join('\n').replace(/\bFN_/g, fnName + '_')) : '';
  var hasOldMcMoved = U.raw.indexOf('function ' + fnName + '_mcPlaneMoved(') >= 0;
  var mcMovedBlock = hasOldMcMoved ? ('\n\n' + FS_MCMOVED.join('\n').replace(/\bFN_/g, fnName + '_')) : '';
  var hasOldScribes = U.raw.indexOf('function ' + fnName + '_moveScribes(') >= 0;
  var upgradeScribes = needScribesUpd || hasOldScribes;
  var scribesBlock = upgradeScribes ? ('\n\n' + FS_MOVE_SCRIBES.join('\n').replace(/\bFN_/g, fnName + '_')) : '';
  var hasOldExtend = U.raw.indexOf('function ' + fnName + '_moveExtend(') >= 0;
  var extendBlock = hasOldExtend ? ('\n\n' + FS_MOVE_EXTEND.join('\n').replace(/\bFN_/g, fnName + '_')) : '';
  var newWhyBlock = FS_WHY.filter(function (l) { return !/^\/\//.test(l); }).join('\n').replace(/\bFN_/g, fnName + '_') + '\n\n' + expectedBlock + skFaceBlock + skEdgeBlock + mirrorOrigBlock + mcMovedBlock + splitRefBlock + scribesBlock + extendBlock;
  var cleanHelpers = [fnName + '_whyStep', fnName + '_expectedSettings', fnName + '_missingSettings'];
  if (upgradeSkEdge) cleanHelpers.push(fnName + '_sketchEdge', fnName + '_safeCoEdge');
  if (needMirrorOriginUpd) cleanHelpers.push(fnName + '_mirrorOrigin');
  if (hasOldMcMoved) cleanHelpers.push(fnName + '_mcPlaneMoved');
  if (upgradeScribes) cleanHelpers.push(fnName + '_moveScribes');
  if (hasOldExtend) cleanHelpers.push(fnName + '_moveExtend');
  cleanHelpers.forEach(function (hname) {
    var hRe = new RegExp('function\\s+' + escRe(hname) + '\\s*\\([^)]*\\)(?:\\s*returns\\s+[A-Za-z_\\w]+)?\\s*\\{');
    var hM = hRe.exec(U.raw);
    if (hM) {
      var hOpen = hM.index + hM[0].length - 1;
      var hClose = matchClose(U.raw, hOpen, '{', '}');
      if (hClose > hOpen) {
        var rmEnd = hClose + 1;
        while (rmEnd < U.raw.length && (U.raw[rmEnd] === '\n' || U.raw[rmEnd] === '\r')) rmEnd++;
        edits.push({ start: hM.index, end: rmEnd, text: '' });
      }
    }
  });
  var whyRe = new RegExp('function\\s+' + escRe(fnName + '_why') + '\\s*\\([^)]*\\)\\s*returns\\s+string\\s*\\{');
  var whyM = whyRe.exec(U.raw);
  if (whyM) {
    var wOpen = whyM.index + whyM[0].length - 1;
    var wClose = matchClose(U.raw, wOpen, '{', '}');
    if (wClose > wOpen) {
      var hadMissingCheck = U.raw.indexOf(fnName + '_missingSettings(') >= 0;
      edits.push({ start: whyM.index, end: wClose + 1, text: newWhyBlock });
      if (!hadMissingCheck) {
        notes.push('Upgraded the preset failure message so out-of-date tool errors name missing settings and point to the Update tab.');
      }
    }
  }
  if (!/\bvar\s+presetStageTool\b/.test(U.raw)) {
    var stIdM = /var\s+presetStageId\s*=\s*undefined\s*;/.exec(U.raw);
    if (stIdM) {
      var insPos = stIdM.index + stIdM[0].length;
      edits.push({ start: insPos, end: insPos, text: '\n        var presetStageTool = "";\n        var presetStageDef = undefined;' });
    }
  }
  var catchCallRe = new RegExp(escRe(fnName + '_why') + '\\s*\\(\\s*context\\s*,\\s*presetError\\s*,\\s*presetStageId\\s*\\)');
  var catchCallM = catchCallRe.exec(U.raw);
  if (catchCallM) {
    edits.push({
      start: catchCallM.index,
      end: catchCallM.index + catchCallM[0].length,
      text: fnName + '_whyStep(context, presetError, presetStageId, presetStageTool, presetStageDef)'
    });
  }

  Object.keys(preRemovals).forEach(function (pn) {
    var pp = U.preParams[pn];
    if (pp && pp.topLevel) edits.push({ start: pp.rawStart, end: pp.rawEnd, text: '' });
  });
  Object.keys(preLabelUpdates).forEach(function (pn) {
    var pp = U.preParams[pn];
    if (pp && !preRemovals[pn]) edits.push({ start: pp.rawStart, end: pp.rawEnd, text: preLabelUpdates[pn] });
  });
  if (newPreDecls.length) {
    var insertAt = U.precondition.close;
    while (insertAt > U.precondition.open && (U.raw[insertAt - 1] === ' ' || U.raw[insertAt - 1] === '\t')) insertAt--;
    edits.push({ start: insertAt, end: insertAt, text: newPreDecls.join('') });
  }

  var extraBlocks = [];
  if (needSuppModeEnum && !hasSuppModeEnum) {
    extraBlocks.push([
      'export enum ' + fnName + 'SuppMode',
      '{',
      '    annotation { "Name" : "Auto (from expression)" }',
      '    AUTO,',
      '    annotation { "Name" : "Force on" }',
      '    ON,',
      '    annotation { "Name" : "Force off (suppressed)" }',
      '    OFF',
      '}'
    ].join('\n'));
  }
  Object.keys(extraEnums).forEach(function (k) { extraBlocks.push(extraEnums[k]); });
  Object.keys(extraConvs).forEach(function (k) { extraBlocks.push(extraConvs[k]); });
  if (extraBlocks.length) {
    var featAnnIdx = U.raw.indexOf('annotation { "Feature Type Name"');
    if (featAnnIdx >= 0) {
      edits.push({ start: featAnnIdx, end: featAnnIdx, text: extraBlocks.join('\n\n') + '\n\n' });
    }
  }

  edits.sort(function (a, b) { return b.start - a.start || b.end - a.end; });
  var outCode = U.raw;
  edits.forEach(function (ed) {
    outCode = outCode.slice(0, ed.start) + ed.text + outCode.slice(ed.end);
  });

  Object.keys(profDimFixed).forEach(function (pn) {
    outCode = outCode.replace(new RegExp('\\bdefinition\\.' + escRe(pn) + '\\b', 'g'), profDimFixed[pn]);
  });
  outCode = patchUpdatedPresetSketchFixes(outCode, fnName, notes);
  outCode = guardProfDimReads(outCode);
  outCode = addShowBuildDetails(outCode);
  outCode = addFeatureDefaults(outCode);

  outCode = outCode.replace(/\n*\/\/\s*PRESET-MANIFEST\s+v1\s+[^\n]*\s*$/m, '').replace(/\s+$/, '') + '\n';
  var oldMan = U.manifest || {};
  var freshMan = presetManifest(outCode, {
    madeBy: 'Outback Preset Maker',
    sizeVars: oldMan.sizeVars || [],
    rooms: oldMan.rooms || []
  });
  outCode = outCode + '\n' + manifestComment(freshMan) + '\n';

  // v2.3: Remove / Split Parts on a cabinet side - wrap its picks so Plan = My own sketch finds the part by role and the split faces on it
  if (/"splitParts"\s*:\s*true/.test(outCode) && outCode.indexOf(fnName + '_splitRef(') < 0) {
    var csM = /presetStageTool = "cabinetShape";[\s\S]{0,200}?cabinetShape\(context,\s*id \+ "([^"]+)"/.exec(outCode) || /cabinetShape\(context,\s*id \+ "([^"]+)"/.exec(outCode);
    var pbM = /definition\.(p\d+_planBox)\b/.exec(outCode);
    if (csM) {
      var poS = pbM ? ('!isQueryEmpty(context, definition.' + pbM[1] + ')') : 'false';
      var wsP = wrapSplitCode(outCode, fnName, csM[1], poS, splitRoleFor(outCode, fnName + ' ' + (U.typeName || '')));
      if (wsP.used) {
        outCode = wsP.code;
        if (outCode.indexOf('function ' + fnName + '_splitRef(') < 0) {
          var anchorFn = new RegExp('\\nfunction\\s+' + escRe(fnName) + '\\s*\\(');
          var af = anchorFn.exec(outCode);
          var helperTxt = '\n' + FS_SPLITREF.join('\n').replace(/\bFN_/g, fnName + '_') + '\n';
          if (af) outCode = outCode.slice(0, af.index) + '\n' + helperTxt + outCode.slice(af.index);
          else outCode = outCode + helperTxt;
        }
        notes.push('Remove / Split Parts: under Plan = My own sketch, the part to split is found by its role (Back) and the split face and side pick are found again on that part, so the split no longer depends on the side numbers of the saved plan.');
      }
    }
  }
  if (outCode.indexOf('cabinetPanelTool(') >= 0 && outCode.indexOf(fnName + '_prepPanelTool(') < 0) {
    var pbP = /definition\.(p\d+_planBox)\b/.exec(outCode);
    if (pbP) {
      var wpU = wrapPanelToolCode(outCode, fnName, '!isQueryEmpty(context, definition.' + pbP[1] + ')');
      if (wpU.used) {
        outCode = wpU.code;
        if (outCode.indexOf('function ' + fnName + '_prepPanelTool(') < 0) {
          var pHelperTxt = '\n' + FS_PANELOWN.join('\n').replace(/\bFN_/g, fnName + '_') + '\n';
          var manAt = outCode.indexOf('// PRESET-MANIFEST');
          if (manAt >= 0) outCode = outCode.slice(0, manAt) + pHelperTxt + '\n' + outCode.slice(manAt);
          else outCode = outCode + pHelperTxt;
        }
        notes.push('Panel Tool: under Plan = My own sketch, stale dutchmen/extend picks are filtered and a Panel Tool error is left visible (no fallback panel).');
      }
    }
  }
  outCode = patchPresetSpeedups(outCode, fnName, notes);
  outCode = dropUnreachedFunctions(outCode);
  return {
    code: outCode,
    notes: notes,
    summary: summary,
    features: totalActive,
    params: (freshMan.params || []).length
  };
}

var api = { outsideTies: outsideTies, findDxfToOriginFor: findDxfToOriginFor, sizeDrivenSketches: sizeDrivenSketches, isPresetCode: isPresetCode, parsePresetCode: parsePresetCode, updatePreset: updatePreset, sketchDimCanTick: sketchDimCanTick, sketchDimRows: sketchDimRows, showCond: showCond, markOffByToggle: markOffByToggle, decodeSketchCurves: decodeSketchCurves, vsCircleOf3: vsCircleOf3, vsArcMid: vsArcMid, sketchTieList: sketchTieList, solveVariableSketches: solveVariableSketches, plainCopyable: plainCopyable, plainPick: plainPick, PLAIN_NEVER: PLAIN_NEVER, groupCabinets: groupCabinets, includeFor: includeFor, defaultInclude: defaultInclude, packPresets: packPresets, readManifests: readManifests, splitPresetCode: splitPresetCode, presetManifest: presetManifest, manifestComment: manifestComment, readManifest: readManifest, apiParameters: apiParameters, apiFeatureBody: apiFeatureBody, presetNamespace: presetNamespace, enumsOf: enumsOf, stripMirror: stripMirror, autoVariables: autoVariables, sizeEntities: sizeEntities, planSizeVars: planSizeVars, profileSegmentPlan, sizedSketchBody: sizedSketchBody, levelsOf: levelsOf, decodeSketchEntityPick: decodeSketchEntityPick, planeNameOf: planeNameOf, mateConnectorCall: mateConnectorCall, completeItems: completeItems, decodeSketchLinePick: decodeSketchLinePick, readSavedString: readSavedString, sketchGeometry: sketchGeometry, collectGuessDecls: collectGuessDecls, keepSolverGuess: keepSolverGuess, isPartStudioBound: isPartStudioBound, rewritePartStudioExpr: rewritePartStudioExpr, exprUndefinedNames: exprUndefinedNames, unsafeCallValue: unsafeCallValue, checkNeededPicks: checkNeededPicks, sketchHasClosedShape: sketchHasClosedShape, parseShowCode: parseShowCode, cleanFeatureName: cleanFeatureName, isScalarRow: isScalarRow, isChangedFromDefault: isChangedFromDefault, isListed: isListed, valueNice: valueNice, niceCaption: niceCaption, defaultFromSpec: defaultFromSpec, displayValue: displayValue, overrideCaption: overrideCaption, buildRows: buildRows, queryStatus: queryStatus, arrayStatus: arrayStatus, isExposed: isExposed, generate: generate, classify: classify, quantityOf: quantityOf,
            pickText: pickText, canRedraw: canRedraw, undefinedNames: undefinedNames, stripSolverGuess: stripSolverGuess, splitTop: splitTop, parseMapEntries: parseMapEntries, matchClose: matchClose, camel: camel, pascal: pascal, DEFAULT_FILTER: DEFAULT_FILTER };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PresetCore = api;
})(typeof window !== 'undefined' ? window : this);


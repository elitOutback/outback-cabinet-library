# Test helper: writes Part Studio "Show code"-style text (the layout Onshape documents for Show code) from a features JSON
# (GET /partstudios/.../features), so the Preset Maker can be tested on Eli's real cabinets without a browser.
import json, re, sys
UNIT = {'in': 'inch', 'mm': 'millimeter', 'cm': 'centimeter', 'm': 'meter', 'ft': 'foot', 'deg': 'degree', 'rad': 'radian', 'yd': 'yard'}
def formula(ex):
    # a Part Studio formula as Show code writes it: #Panel==30?11.125in:10.25in -> lookup('Panel') == 30 ? 11.125 * inch : 10.25 * inch
    s = re.sub(r"#([A-Za-z_]\w*)", lambda m: "lookup('%s')" % m.group(1), ex)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*(in|mm|cm|ft|deg)\b", lambda m: "%s * %s" % (m.group(1), UNIT[m.group(2)]), s)
    return s.replace('==', ' == ').replace('?', ' ? ').replace(':', ' : ')
def qty(p):
    ex = (p.get('expression') or '').strip()
    if '#' in ex:
        return "{ 'value' : try(%s), 'expression' : %s }.value" % (formula(ex), json.dumps(ex))
    if p.get('isInteger'):
        return re.sub(r'\s+', '', ex) or str(int(p.get('value', 0)))
    m = re.match(r'^(-?[\d.]+(?:[eE][-+]?\d+)?)\s*\*?\s*([A-Za-z]+)?$', ex)
    if m:
        num, u = m.group(1), m.group(2)
        if u and u in UNIT:
            return "{ 'value' : try(%s * %s), 'expression' : \"%s\" }.value" % (num, UNIT[u], ex)
        if not u:
            return num
    return "{ 'value' : try(%s), 'expression' : \"%s\" }.value" % (p.get('value', 0), ex)
class R:
    def __init__(self): self.qv = []; self.n = 0
    def query(self, p):
        names = []
        for q in p.get('queries', []):
            qs = q.get('queryString')
            if not qs: continue
            qs = re.sub(r'^\s*query\s*=\s*', '', qs, count=1)
            if qs.endswith(');') : qs = qs[:-1]
            if not qs.rstrip().endswith(',id)') and qs.startswith('qCompressed'):
                qs = qs[:-1] + ',id)' if qs.endswith(')') else qs
            self.n += 1; nm = 'qv%d_query' % self.n
            self.qv.append('var %s;\n%s=%s;' % (nm, nm, qs.rstrip(';')))
            names.append(nm)
        return 'qUnion([%s])' % ', '.join(names)
    def param(self, p):
        t = p['btType']
        if t.startswith('BTMParameterQuantity'): return qty(p)
        if t.startswith('BTMParameterBoolean'): return 'true' if p['value'] else 'false'
        if t.startswith('BTMParameterString'): return json.dumps(p['value'])
        if t.startswith('BTMParameterEnum'):
            ns = p.get('namespace') or ''
            return (ns + '::' if ns else '') + p['enumName'] + '.' + p['value']
        if t.startswith('BTMParameterQueryList'): return self.query(p)
        if t.startswith('BTMParameterArray'):
            items = []
            for it in p['items']:
                items.append('{ ' + ', '.join('%s : %s' % (json.dumps(x['parameterId']), self.param(x)) for x in it['parameters']) + ' }')
            return '[' + ', '.join(items) + ']'
        return None
def sketch_calls(f):
    # the drawing calls of a sketch feature, written the way the FeatureScript sketch functions take them (round 53 test helper)
    ents = {e['entityId']: e for e in f.get('entities', []) if (e.get('geometry') or {}).get('btType', '').startswith('BTCurveGeometryLine')}
    def ends(e):
        g = e['geometry']; sp, ep = e['startParam'], e['endParam']
        return (g['pntX'] + g['dirX'] * sp, g['pntY'] + g['dirY'] * sp), (g['pntX'] + g['dirX'] * ep, g['pntY'] + g['dirY'] * ep)
    def v(pt): return 'vector(%.9g, %.9g) * meter' % pt
    out = []; used = set()
    for eid in list(ents):
        base = eid.rsplit('.', 1)[0] if '.' in eid else None
        if base and all((base + '.' + k) in ents for k in ('bottom', 'top', 'left', 'right')):
            if base in used: continue
            used.add(base)
            b0, b1 = ends(ents[base + '.bottom']); t0, t1 = ends(ents[base + '.top'])
            out.append('skRectangle(sketch, "%s", { "firstCorner" : %s, "secondCorner" : %s });' % (base, v((b0[0], b0[1])), v((b1[0], t0[1]))))
            continue
        if base and base in used: continue
        a, b = ends(ents[eid])
        out.append('skLineSegment(sketch, "%s", { "start" : %s, "end" : %s%s });' % (eid, v(a), v(b), ', "construction" : true' if ents[eid].get('isConstruction') else ''))
    # round 55plain: circles / arcs and points too (skCircle / skArc / skPoint)
    import math
    for e in f.get('entities', []):
        g = e.get('geometry') or {}
        if g.get('btType', '').startswith('BTCurveGeometryCircle'):
            cx, cy, r = g['xCenter'], g['yCenter'], g['radius']
            dx, dy = g.get('xDir', 1.0), g.get('yDir', 0.0)
            sgn = -1 if g.get('clockwise') else 1
            sp, ep = e.get('startParam', 0.0), e.get('endParam', 2 * math.pi)
            if e['btType'].startswith('BTMSketchCurve-') or abs(ep - sp - 2 * math.pi) < 1e-9:
                out.append('skCircle(sketch, "%s", { "center" : %s, "radius" : %.9g * meter%s });' % (e['entityId'], v((cx, cy)), r, ', "construction" : true' if e.get('isConstruction') else ''))
                continue
            def at(t):
                a0 = math.atan2(dy, dx) + sgn * t
                return (cx + r * math.cos(a0), cy + r * math.sin(a0))
            out.append('skArc(sketch, "%s", { "start" : %s, "mid" : %s, "end" : %s%s });' % (e['entityId'], v(at(sp)), v(at((sp + ep) / 2)), v(at(ep)), ', "construction" : true' if e.get('isConstruction') else ''))
        elif e.get('btType', '').startswith('BTMSketchPoint'):
            out.append('skPoint(sketch, "%s", { "position" : %s });' % (e['entityId'], v((e['x'], e['y']))))
    out.append('skSolve(sketch);')
    return '\n'.join(out)
def render(doc, only=None):
    out = ['FeatureScript 3132;', 'import(path : "onshape/std/geometry.fs", version : "3132.0");']
    nss = []
    for f in doc['features']:
        ns = f.get('namespace')
        if ns and ns not in nss: nss.append(ns)
    for ns in nss:
        m = re.match(r'e([0-9a-f]+)::m([0-9a-f]+)', ns)
        if m: out.append('%s::import(path : "%s", version : "%s");' % (ns, m.group(1), m.group(2)))
        # a tool from ANOTHER document (d<doc>::v<version>::e<tab>::m<mv>) has no import line in a real Show code
    out += ['', 'annotation { "Default Units" : ["inch"] }', 'export function main()', '{', '    return build({});', '}', '',
            'const buildPrivate = definePartStudio(function(context is Context, configuration is map, lookup is function)', '    precondition', '    {', '    }', '    {',
            '        const id is Id = newId();', "        annotation { 'unused' : true }", '        var features = {};']
    for f in doc['features']:
        fid = f['featureId']
        if only and fid not in only: continue
        r = R()
        if f['featureType'] == 'assignVariable':
            d = {x['parameterId']: x for x in f['parameters']}
            kind = (d.get('variableType') or {}).get('value', 'LENGTH')
            vp = d.get({'LENGTH': 'lengthValue', 'NUMBER': 'numberValue', 'ANGLE': 'angleValue'}.get(kind, 'anyValue')) or d['value']
            ex = (vp.get('expression') or '0').strip()
            if '#' in ex or not re.match(r'^-?[\d.]+\s*[A-Za-z]*$', ex):
                val = "{ 'value' : try(%s), 'expression' : %s }.value" % (formula(ex), json.dumps(ex))
            else:
                val = qty(vp)
            ent = {'LENGTH': 'lengthValue', 'NUMBER': 'numberValue', 'ANGLE': 'angleValue', 'ANY': 'anyValue'}.get(kind, 'anyValue')
            zero = "{ 'value' : try(0), 'expression' : \"0\" }.value"
            parts = ['"mode" : VariableMode.ASSIGNED', '"variableType" : VariableType.%s' % kind, '"name" : %s' % json.dumps(d['name']['value'])]
            for k in ('lengthValue', 'angleValue', 'numberValue', 'anyValue'): parts.append('"%s" : %s' % (k, val if k == ent else zero))
            parts += ['"value" : ' + zero, '"rowIndex" : ' + zero, '"columnIndex" : ' + zero, '"conversionFactor" : ' + zero, '"description" : "%s"' % (d.get('description') or {}).get('value', '')]
            call = 'assignVariable(context, id + "%s", { %s });' % (fid, ', '.join(parts))
        elif f['featureType'] == 'newSketch':
            call = 'var sketch = newSketch(context, id + "%s", { "sketchPlane" : %s, "disableImprinting" : false });\n%s' % (fid, r.query(f['parameters'][0]) if f.get('parameters') and f['parameters'][0].get('queries') else 'qUnion([])', sketch_calls(f))
        else:  # round 55plain: every other feature (our tools and every plain Onshape feature: extrude, transform, compositePart ...)
            ents = []
            for p in f['parameters']:
                v = r.param(p)
                if v is not None: ents.append('%s : %s' % (json.dumps(p['parameterId']), v))
            ns = f.get('namespace')
            fn = ((ns + '::') if ns else '') + f['featureType']
            call = '%s(context, id + "%s", { %s });' % (fn, fid, ', '.join(ents))
        subout = []
        for sf in f.get('subFeatures') or []:
            if sf.get('featureType') != 'mateConnector' and not sf.get('name', '').startswith('Mate'): continue
            r2 = R(); ents2 = []
            for pp in sf['parameters']:
                vv = r2.param(pp)
                if vv is not None: ents2.append('%s : %s' % (json.dumps(pp['parameterId']), vv))
            sid = sf['featureId']
            subout += ['                    {', '                        features.%s = function(id)' % sid, '                            {', "                                annotation { 'unused' : true }", '                                var features = features;', '                                if (true)', '                                {', '                                    {\n                                    }']
            for qv in r2.qv: subout.append('                                    ' + qv.replace('\n', '\n                                    '))
            subout += ['                                    annotation { "Feature Name" : %s }' % json.dumps(sf['name']), '                                    mateConnector(context, id + "%s", { %s });' % (sid, ', '.join(ents2)), '                                }', '                            };', '                        try(features.%s(id));' % sid, '                    }']
        out.append('        features.%s = function(id)' % fid)
        out.append('            {')
        out.append("                annotation { 'unused' : true }")
        out.append('                var features = features;')
        out.append('                if (%s)' % ('false' if f.get('suppressed') else 'true'))
        out.append('                {')
        if subout: out.extend(subout)
        else: out.append('                    {\n                    }')
        for qv in r.qv: out.append('                    ' + qv.replace('\n', '\n                    '))
        out.append('                    annotation { "Feature Name" : %s }' % json.dumps(f['name']))
        out.append('                    ' + call.replace('\n', '\n                    '))
        out.append('                }')
        out.append('            };')
        out.append('        try(features.%s(id));' % fid)
    out += ['        return context;', '    }, inch, {});', '']
    return '\n'.join(out)
if __name__ == '__main__':
    doc = json.load(open(sys.argv[1]))
    only = set(sys.argv[3].split(',')) if len(sys.argv) > 3 else None
    open(sys.argv[2], 'w').write(render(doc, only)); print('written', sys.argv[2])

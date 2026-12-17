FeatureScript 3132;
import(path : "onshape/std/common.fs", version : "3132.0");
import(path : "52b729297d7bedfdf422e4c7/e93a0d40855c25c1df8d3e3e/fe69c4a464aa738d9c37f58f", version : "b2f0801fd7630df554adeba0");

// Made by the Outback Preset Maker from a Part Studio's Show code (6 tools). To change what the cabinet is,
// build a new Part Studio and make a new preset.

// the outer, big planar face of the cabinet's face blank (what the Face Frame tool needs). Found at run time because the Part Studio
// pick named an outline edge number of the ORIGINAL plan sketch, which can be another edge in a new sketch.
function presetCTEST_frontFace(context is Context, shapeId is Id, baked is Query, k is number, side is number) returns Query
{
    var blanks = [];
    var others = [];
    var all = [];
    for (var b in evaluateQuery(context, qBodyType(qCreatedBy(shapeId, EntityType.BODY), BodyType.SOLID)))
    {
        all = append(all, b);
        const pa = getAttributes(context, { "entities" : b, "name" : "cabinetPart" });
        if (size(pa) > 0 && pa[0].partType == "FACE_BLANK")
            blanks = append(blanks, b);
        else
            others = append(others, b);
    }
    if (size(all) == 0)
        throw regenError("The preset found no parts from Cabinet Shape at all. Check the plan outline.", []);
    // the Part Studio's pick, when it really is a flat face of one of the blanks (of any Cabinet Shape part when the Part Studio had no face blank)
    var frontDir;
    try silent
    {
        frontDir = getVariable(context, "presetFrontDir");
    }
    var bf = [];
    try silent
    {
        bf = evaluateQuery(context, qGeometry(qEntityFilter(baked, EntityType.FACE), GeometryType.PLANE));
    }
    const pool = size(blanks) > 0 ? blanks : all;
    if (size(bf) > 0)
    {
        var onBlank = true;
        for (var f in bf)
        {
            if (isQueryEmpty(context, qIntersection([qOwnerBody(f), qUnion(pool)])))
                onBlank = false;
            else if (frontDir is Vector && dot(evPlane(context, { "face" : f }).normal, frontDir) < 0.9)
                onBlank = false;
        }
        if (onBlank)
            return qUnion(bf);
    }
    if (size(blanks) == 0)
    {
        // no front line, so no face blank: use the part on the side the Part Studio's Face Frame sat on
        var sb = [];
        if (side >= 0)
        {
            for (var b in all)
            {
                const pa = getAttributes(context, { "entities" : b, "name" : "cabinetPart" });
                if (size(sb) == 0 && size(pa) > 0 && pa[0].edgeIndex == side)
                    sb = [b];
            }
            if (size(sb) == 0)
                sb = evaluateQuery(context, qBodyType(qCreatedBy(shapeId + ("side" ~ side), EntityType.BODY), BodyType.SOLID));
        }
        if (size(sb) == 0)
            throw regenError("The preset found no face frame blank (the Cabinet Shape part with the face). Cabinet Shape made " ~ size(others) ~ " other part(s) and no face blank: it found no front line (face edge) on the sketch outline, and the part on side " ~ side ~ " (where the Part Studio's Face Frame sat) was not found. Check the plan and front line picks.", []);
        blanks = [sb[0]];
        others = [];
        for (var b in all)
        {
            if (isQueryEmpty(context, qIntersection([b, qUnion(blanks)])))
                others = append(others, b);
        }
    }
    var blank = blanks[0];
    var named = false;
    for (var b in blanks)
    {
        const na = getAttributes(context, { "entities" : b, "name" : "cabinetPartName" });
        if (size(na) > 0 && na[0] == ("Face " ~ k ~ " Frame Blank"))
        {
            blank = b;
            named = true;
        }
    }
    if (!named && k == 1)
    {
        for (var b in blanks)
        {
            const na = getAttributes(context, { "entities" : b, "name" : "cabinetPartName" });
            if (size(na) > 0 && !match(na[0], "^Face ([2-9]|[1-4][0-9]) Frame Blank$").hasMatch)
                blank = b;
        }
    }
    var cen = vector(0, 0, 0) * meter;
    for (var o in others)
        cen += evApproximateCentroid(context, { "entities" : o });
    if (size(others) > 0)
        cen = cen / size(others);
    var best;
    var bestD = -1 * meter;
    var maxA = 0 * meter ^ 2;
    for (var f in evaluateQuery(context, qGeometry(qOwnedByBody(blank, EntityType.FACE), GeometryType.PLANE)))
        maxA = max(maxA, evArea(context, { "entities" : f }));
    for (var f in evaluateQuery(context, qGeometry(qOwnedByBody(blank, EntityType.FACE), GeometryType.PLANE)))
    {
        if (evArea(context, { "entities" : f }) < 0.5 * maxA)
            continue;
        const dist = frontDir is Vector ? dot(evPlane(context, { "face" : f }).normal, frontDir) * meter : norm(evApproximateCentroid(context, { "entities" : f }) - cen);
        if (dist > bestD)
        {
            bestD = dist;
            best = f;
        }
    }
    if (best == undefined)
        throw regenError("The preset found no flat face on the part for the Face Frame.", []);
    return best;
}


// the reason text of whatever a tool threw. Onshape's own errors keep their text in "customMessage" (the "message" is only the word
// CUSTOM_ERROR). A tool called from inside the preset that fails only throws the bare word "Execution error"; its real reason is on that tool's
// own status line, so the failing tool's id (stageId: one id, or a list of ids) is asked for it. Whatever text the error itself carried is
// always added at the end, so nothing is hidden.
function presetCTEST_why(context is Context, e, stageId) returns string
{
    if (e is map && e.customMessage is string && e.customMessage != "")
        return e.customMessage;
    var raw = "";
    if (e is string)
        raw = e;
    else if (e is map)
    {
        if (e.message is string && e.message != "CUSTOM_ERROR")
            raw = e.message;
        else if (e.message != undefined && toString(e.message) != "CUSTOM_ERROR")
            raw = toString(e.message);
    }
    else if (e != undefined)
    {
        try silent
        {
            raw = toString(e);
        }
    }
    var ids = [];
    if (stageId is Id)
        ids = [stageId];
    else if (stageId is array)
        ids = stageId;
    var got = "";
    for (var sid in ids)
    {
        if (!(sid is Id))
            continue;
        try silent
        {
            const g = getFeatureError(context, sid);
            if (g is string && g != "" && g != "CUSTOM_ERROR")
                got = g;
            else if (g != undefined && !(g is string) && toString(g) != "CUSTOM_ERROR")
                got = toString(g);
        }
        if (got == "")
        {
            try silent
            {
                const st = getFeatureStatus(context, sid);
                if (st != undefined && st.statusMsg is string && st.statusMsg != "")
                    got = st.statusMsg;
            }
        }
        if (got != "")
            break;
    }
    // the whole caught error, printed as text (some internal operations give no status at all, only "Execution error")
    var detail = "";
    try silent
    {
        detail = toString(e);
        if (size(detail) > 500)
            detail = substring(detail, 0, 500) ~ "...";
    }
    if (got != "")
        return got ~ ((raw != "" && raw != got) ? " (Onshape also said: " ~ raw ~ ")" : "") ~ ((detail != "" && detail != raw && detail != got) ? " [caught error: " ~ detail ~ "]" : "");
    if (raw != "")
        return raw ~ " (that is all Onshape reported for this step)" ~ ((detail != "" && detail != raw) ? " [caught error: " ~ detail ~ "]" : "");
    if (detail != "")
        return "the tool stopped with an error that has no text [caught error: " ~ detail ~ "]";
    return "Onshape gave no reason (a value a tool needs is missing or of the wrong kind)";
}

// round 54k: size variables. Each size is read from a variable named <prefix><name> (a Variable feature above this preset, or a Variable
// Studio); one that is not there keeps the size drawn in the Part Studio, and a size in between that is not there moves in proportion with its
// overall size. Every size used is set again as a variable with the same name, so features after the preset can use #<prefix><name> too.
function presetCTEST_sizeVar(context is Context, name is string)
{
    var v = undefined;
    try silent
    {
        v = getVariable(context, name);
    }
    return v;
}

function presetCTEST_inch(v is ValueWithUnits) returns string
{
    return roundToPrecision(v / inch, 4) ~ " in";
}

function presetCTEST_sizeRead(context is Context, name is string)
{
    const v = presetCTEST_sizeVar(context, name);
    if (v == undefined)
        return undefined;
    if (!isLength(v))
        throw regenError("Size variable " ~ name ~ " has to be a length (for example 36 in); it is " ~ toString(v) ~ ".", ["sizePrefix"]);
    if (v <= 0 * meter)
        throw regenError("Size variable " ~ name ~ " has to be more than 0 (it is " ~ presetCTEST_inch(v) ~ ").", ["sizePrefix"]);
    return v;
}

function presetCTEST_sizes(context is Context, prefix is string, groups is array, over is map) returns map
{
    if (prefix != "" && !match(prefix, "^[A-Za-z][A-Za-z0-9_]*$").hasMatch)
        throw regenError("Size variables: the start of the names (\"" ~ prefix ~ "\") may only use letters, numbers and _, and must start with a letter.", ["sizePrefix"]);
    var out = {};
    var said = [];
    // overall sizes first (the plan's width can be shared by the side profile)
    for (var g in groups)
    {
        const last = size(g.names) - 1;
        const n = g.names[last];
        if (out[n] != undefined)
            continue;
        const v = over[n] != undefined ? over[n] : presetCTEST_sizeRead(context, prefix ~ n);
        out[n] = v == undefined ? g.base[last] : v;
        said = append(said, prefix ~ n ~ " = " ~ presetCTEST_inch(out[n]) ~ (v == undefined ? " (drawn size)" : " (variable)"));
    }
    for (var g in groups)
    {
        const last = size(g.names) - 1;
        const whole = g.names[last];
        const ratio = out[whole] / g.base[last];
        var prev = 0 * meter;
        var prevName = "0";
        for (var i = 0; i < last; i += 1)
        {
            const n = g.names[i];
            const v = over[n] != undefined ? over[n] : presetCTEST_sizeRead(context, prefix ~ n);
            const val = v == undefined ? g.base[i] * ratio : v;
            if (val <= prev + 1e-5 * meter || val >= out[whole] - 1e-5 * meter)
                throw regenError("Size variables: " ~ prefix ~ n ~ " (" ~ presetCTEST_inch(val) ~ ") has to be more than " ~ prevName ~ " and less than " ~ prefix ~ whole ~ " (" ~ presetCTEST_inch(out[whole]) ~ "). Change it, or the overall size.", ["sizePrefix"]);
            out[n] = val;
            prev = val;
            prevName = prefix ~ n ~ " (" ~ presetCTEST_inch(val) ~ ")";
            said = append(said, prefix ~ n ~ " = " ~ presetCTEST_inch(val) ~ (v == undefined ? (abs(ratio - 1) < 1e-9 ? " (drawn size)" : " (in proportion)") : " (variable)"));
        }
    }
    for (var n in keys(out))
        setVariable(context, prefix ~ n, out[n]);
    var joined = "";
    for (var i = 0; i < size(said); i += 1)
        joined = i == 0 ? said[i] : joined ~ ", " ~ said[i];
    presetCTEST_note(context, "Sizes: " ~ joined);
    return out;
}

function presetCTEST_skEnt(context is Context, sketchId is Id, entityType is EntityType, name is string) returns Query
{
    const viaWire = sketchEntityQuery(sketchId + "wireOp", entityType, name);
    if (!isQueryEmpty(context, viaWire))
        return viaWire;
    const plain = sketchEntityQuery(sketchId, entityType, name);
    if (!isQueryEmpty(context, plain))
        return plain;
    return qNothing();
}

// Notes for the user. Warnings turn the feature red in Onshape (even though it still builds), so nothing here is a warning: every note
// from the preset and from the tools it runs is collected and shown as ONE blue info message at the end. Only a real stop is red.
function presetCTEST_note(context is Context, message is string)
{
    var noteList = [];
    try silent
    {
        const got = getVariable(context, "presetNotes");
        if (got is array)
            noteList = got;
    }
    noteList = append(noteList, message);
    setVariable(context, "presetNotes", noteList);
}

function presetCTEST_solidCount(context is Context) returns number
{
    var n = 0;
    try silent
    {
        n = size(evaluateQuery(context, qBodyType(qEverything(EntityType.BODY), BodyType.SOLID)));
    }
    return n;
}

function presetCTEST_noteReset(context is Context)
{
    setVariable(context, "presetNotes", []);
    setVariable(context, "presetParts", []);
    setVariable(context, "presetPartsNow", presetCTEST_solidCount(context));
}

// after each tool: what the tool itself said (its own status), and how many solid parts it added
function presetCTEST_collect(context is Context, toolId is Id, toolName is string)
{
    try silent
    {
        const st = getFeatureStatus(context, toolId);
        // the status kind (OK / INFO / WARNING / ERROR) is an internal Onshape name, so it is compared as text
        if (st != undefined && toString(st.statusType) != "OK")
        {
            var said = "";
            if (st.statusMsg is string && st.statusMsg != "")
                said = st.statusMsg;
            else if (st.statusEnum != undefined)
                said = toString(st.statusEnum);
            if (said != "")
                presetCTEST_note(context, toolName ~ " said: " ~ said);
        }
    }
    try silent
    {
        const nowCount = presetCTEST_solidCount(context);
        var before = nowCount;
        var partsList = [];
        try silent
        {
            before = getVariable(context, "presetPartsNow");
            partsList = getVariable(context, "presetParts");
        }
        partsList = append(partsList, toolName ~ " +" ~ (nowCount - before));
        setVariable(context, "presetParts", partsList);
        setVariable(context, "presetPartsNow", nowCount);
    }
}

// one blue info message with everything; nothing is shown when there is nothing to say
function presetCTEST_noteFlush(context is Context, id is Id)
{
    var noteList = [];
    var partsList = [];
    try silent
    {
        noteList = getVariable(context, "presetNotes");
        partsList = getVariable(context, "presetParts");
    }
    if (size(noteList) == 0)
        return;
    var joined = "";
    for (var i = 0; i < size(noteList); i += 1)
        joined = i == 0 ? noteList[i] : joined ~ "  |  " ~ noteList[i];
    var made = "";
    for (var i = 0; i < size(partsList); i += 1)
        made = i == 0 ? partsList[i] : made ~ ", " ~ partsList[i];
    reportFeatureInfo(context, id, joined ~ (made == "" ? "" : "  |  Parts added by step: " ~ made));
}

// plan outline picked in the box: the line picks and corner picks of the sketch the preset draws are moved onto its sides / corners (round 54g / 54h)
function presetCTEST_xy(origin is Vector, ax is Vector, ay is Vector, p is Vector) returns array
{
    const d = p - origin;
    return [dot(d, ax) / meter, dot(d, ay) / meter];
}

function presetCTEST_dist(a is array, b is array) returns number
{
    return sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]));
}

// the sides of a region in walking order, counter-clockwise on the plan. Each side: the edge, its two ends (numbers in meters) and its middle.
function presetCTEST_loop(context is Context, region is Query, origin is Vector, ax is Vector, ay is Vector) returns array
{
    var raw = [];
    for (var e in evaluateQuery(context, qAdjacent(region, AdjacencyType.EDGE, EntityType.EDGE)))
    {
        const a = presetCTEST_xy(origin, ax, ay, evEdgeTangentLine(context, { "edge" : e, "parameter" : 0 }).origin);
        const b = presetCTEST_xy(origin, ax, ay, evEdgeTangentLine(context, { "edge" : e, "parameter" : 1 }).origin);
        const m3 = evEdgeTangentLine(context, { "edge" : e, "parameter" : 0.5 }).origin;
        raw = append(raw, { "q" : e, "a" : a, "b" : b, "m3" : m3 });
    }
    if (size(raw) == 0)
        return [];
    var done = makeArray(size(raw), false);
    var walk = [raw[0]];
    done[0] = true;
    var cur = raw[0];
    for (var step = 1; step < size(raw); step += 1)
    {
        var found = -1;
        var flip = false;
        for (var i = 0; i < size(raw); i += 1)
        {
            if (done[i])
                continue;
            if (presetCTEST_dist(raw[i].a, cur.b) < 1e-4)
            {
                found = i;
                break;
            }
            if (presetCTEST_dist(raw[i].b, cur.b) < 1e-4)
            {
                found = i;
                flip = true;
                break;
            }
        }
        if (found < 0)
            break;
        var nxt = raw[found];
        if (flip)
            nxt = { "q" : nxt.q, "a" : nxt.b, "b" : nxt.a, "m3" : nxt.m3 };
        done[found] = true;
        walk = append(walk, nxt);
        cur = nxt;
    }
    for (var i = 0; i < size(raw); i += 1)
    {
        if (!done[i])
            walk = append(walk, raw[i]);
    }
    var signedArea = 0;
    for (var s in walk)
        signedArea += s.a[0] * s.b[1] - s.b[0] * s.a[1];
    if (signedArea < 0)
    {
        var back = [];
        for (var i = size(walk) - 1; i >= 0; i -= 1)
            back = append(back, { "q" : walk[i].q, "a" : walk[i].b, "b" : walk[i].a, "m3" : walk[i].m3 });
        walk = back;
    }
    return walk;
}

// the side's outward direction (the right-hand side of a counter-clockwise walk), length 1
function presetCTEST_normal(s is map) returns array
{
    const dx = s.b[0] - s.a[0];
    const dy = s.b[1] - s.a[1];
    const ln = max(sqrt(dx * dx + dy * dy), 1e-12);
    return [dy / ln, -dx / ln];
}

// For each side of the preset's own outline, the side of the picked outline that takes its place (or -1).
//  - the front: the side you picked as the Front line; with none picked, the side whose outward direction best matches the preset's front
//    (the front faces left / -X in the preset's sketch). A front is always given when the preset has one.
//  - with a Front line picked and the same number of sides: the other sides follow around the outline in the same order as in the preset.
//  - otherwise: the outline is turned so the two fronts face the same way, and each remaining side takes the unused side facing nearest the same way.
function presetCTEST_assign(own is array, user is array, ownFront is number, userFront is number, picked is boolean) returns array
{
    const nO = size(own);
    const nU = size(user);
    var res = makeArray(nO, -1);
    if (nO == 0 || nU == 0)
        return res;
    var usedU = makeArray(nU, false);
    var doneO = makeArray(nO, false);
    var cs = 1;
    var sn = 0;
    if (ownFront >= 0)
    {
        const nf = presetCTEST_normal(own[ownFront]);
        var uf = userFront;
        if (uf < 0)
        {
            var bestD = -1e9;
            for (var j = 0; j < nU; j += 1)
            {
                const nj = presetCTEST_normal(user[j]);
                const d = nj[0] * nf[0] + nj[1] * nf[1];
                if (d > bestD + 1e-9)
                {
                    bestD = d;
                    uf = j;
                }
            }
        }
        const nu = presetCTEST_normal(user[uf]);
        cs = nf[0] * nu[0] + nf[1] * nu[1];
        sn = nf[0] * nu[1] - nf[1] * nu[0];
        res[ownFront] = uf;
        usedU[uf] = true;
        doneO[ownFront] = true;
        if (picked && nO == nU)
        {
            for (var k = 1; k < nO; k += 1)
                res[(ownFront + k) % nO] = (uf + k) % nU;
            return res;
        }
    }
    for (var pass = 0; pass < nO; pass += 1)
    {
        var bi = -1;
        var bj = -1;
        var bc = 1e9;
        for (var i = 0; i < nO; i += 1)
        {
            if (doneO[i])
                continue;
            const ni = presetCTEST_normal(own[i]);
            const rx = cs * ni[0] - sn * ni[1];
            const ry = sn * ni[0] + cs * ni[1];
            for (var j = 0; j < nU; j += 1)
            {
                if (usedU[j])
                    continue;
                const nj = presetCTEST_normal(user[j]);
                const cost = 1 - (rx * nj[0] + ry * nj[1]);
                if (cost < bc - 1e-9)
                {
                    bc = cost;
                    bi = i;
                    bj = j;
                }
            }
        }
        if (bi < 0)
            break;
        res[bi] = bj;
        doneO[bi] = true;
        usedU[bj] = true;
    }
    return res;
}

// Match the preset's own outline (own) to the outline picked in the box (user). Throws a plain sentence when it cannot.
function presetCTEST_match(context is Context, own is Query, user is Query, frontPick is Query, ownFaces is Query) returns map
{
    const plO = evPlane(context, { "face" : qNthElement(own, 0) });
    const plU = evPlane(context, { "face" : qNthElement(user, 0) });
    if (abs(dot(plO.normal, plU.normal)) < 0.999)
        throw "the outline you picked is not flat the same way as the sketch the preset draws";
    const ax = plO.x;
    const ay = cross(plO.normal, plO.x);
    const lo = presetCTEST_loop(context, own, plO.origin, ax, ay);
    const lu = presetCTEST_loop(context, user, plO.origin, ax, ay);
    if (size(lo) == 0 || size(lu) == 0)
        throw "the plan outline has no sides";
    var ownFront = -1;
    if (!isQueryEmpty(context, ownFaces))
    {
        for (var i = 0; i < size(lo); i += 1)
        {
            if (evDistance(context, { "side0" : lo[i].m3, "side1" : ownFaces }).distance < 1e-4 * meter)
            {
                ownFront = i;
                break;
            }
        }
    }
    var userFront = -1;
    var picked = false;
    if (!isQueryEmpty(context, frontPick))
    {
        const pm = evEdgeTangentLine(context, { "edge" : qNthElement(frontPick, 0), "parameter" : 0.5 }).origin;
        var bd = 1e9;
        for (var j = 0; j < size(lu); j += 1)
        {
            const dj = evDistance(context, { "side0" : pm, "side1" : lu[j].q }).distance / meter;
            if (dj < bd)
            {
                bd = dj;
                userFront = j;
            }
        }
        picked = userFront >= 0 && bd < 0.001;
        if (!picked)
            userFront = -1;
    }
    const res = presetCTEST_assign(lo, lu, ownFront, userFront, picked);
    return { "lo" : lo, "lu" : lu, "res" : res, "ownFront" : ownFront, "picked" : picked, "origin" : plO.origin, "ax" : ax, "ay" : ay };
}

// A plan outline was picked in the box: the line picks (front / ends / backs ...) belong to the sketch the preset draws, not to that outline.
// Each picked line moves to the side of the picked outline that takes its place (see presetCTEST_assign). One side takes one role.
function presetCTEST_moveRoles(context is Context, id is Id, userPlan is boolean, own is Query, user is Query, frontPick is Query, ownFaces is Query, roles is map) returns map
{
    if (!userPlan)
        return roles;
    var out = {};
    for (var k in keys(roles))
        out[k] = qNothing();
    try
    {
        const m = presetCTEST_match(context, own, user, frontPick, ownFaces);
        for (var key in keys(roles))
        {
            const rq = roles[key];
            if (!(rq is Query) || isQueryEmpty(context, rq))
                continue;
            var got = [];
            for (var i = 0; i < size(m.lo); i += 1)
            {
                if (m.res[i] < 0)
                    continue;
                if (evDistance(context, { "side0" : m.lo[i].m3, "side1" : rq }).distance > 1e-4 * meter)
                    continue;
                got = append(got, m.lu[m.res[i]].q);
            }
            if (size(got) == 0)
            {
                // round 54k: a pick that already lies on a side of your outline (Sketch 5 worked out on your plan) takes that side
                for (var j = 0; j < size(m.lu); j += 1)
                {
                    if (evDistance(context, { "side0" : m.lu[j].m3, "side1" : rq }).distance < 1e-4 * meter)
                        got = append(got, m.lu[j].q);
                }
            }
            out[key] = size(got) == 0 ? qNothing() : qUnion(got);
        }
        if (m.ownFront >= 0 && (!(out["faces"] is Query) || isQueryEmpty(context, out["faces"])))
            throw "no side of the plan outline could take the front line";
        if (m.picked)
            presetCTEST_note(context, "Front line picked: that side of your outline is the front; the ends and backs follow around the outline (" ~ size(m.lo) ~ " sides in the preset, " ~ size(m.lu) ~ " in your outline).");
        else if (m.ownFront >= 0)
            presetCTEST_note(context, "No Front line picked: the side of your outline that faces the same way as the preset's front (the left, as the preset's sketch sits) is the front. Pick the Front line to choose another side.");
    }
    catch (err)
    {
        throw regenError("The front / end / back lines could not be moved onto the plan outline you picked: " ~ presetCTEST_why(context, err, undefined), []);
    }
    return out;
}

// a room of this name (or number, or "Name (number)") is in the Job Settings rooms of this Part Studio (the same match the tools use)
function presetCTEST_roomFound(context is Context, typed is string) returns boolean
{
    var rv;
    try silent
    {
        rv = getVariable(context, "cabRooms");
    }
    if (!(rv is map))
        return false;
    for (var k, v in rv)
    {
        if (!(v is map))
            continue;
        const nm = v.name is string ? v.name : k;
        const nu = v.num is string ? v.num : "";
        if (typed == nm || typed == k)
            return true;
        // round 55plain fix: "typed == nm ~ ..." compared first and joined text after it (== binds tighter than ~), so the || got a text, not a
        // true / false: "Operand for logical operator was not a boolean" whenever a room with a number was looked at before the match (any job with
        // more than one room). The full name is made first, as the tools' own typedRoomKey does.
        const both = nm ~ " (" ~ nu ~ ")";
        if (nu != "" && (typed == nu || typed == both))
            return true;
    }
    return false;
}

// Job Settings may already be in this Part Studio (another cabinet preset above, or your own Job Settings). A second one would stop with
// "already set up". Returns whether one exists and the room names it holds.
function presetCTEST_jobNow(context is Context) returns map
{
    var exists = false;
    var names = "";
    try silent
    {
        const jn = getVariable(context, "jobName");
        exists = true;
    }
    try silent
    {
        const rv = getVariable(context, "cabRooms");
        if (rv is map)
        {
            for (var k in keys(rv))
                names = names == "" ? k : names ~ ", " ~ k;
            if (names != "")
                exists = true;
        }
    }
    return { "exists" : exists, "rooms" : names };
}

// round 54k_l: the saved plan turned about its placed point (about the plane's normal), and mirrored left / right about that point
function presetCTEST_turnPlane(base is Plane, ref is Vector, ang is ValueWithUnits) returns Plane
{
    const y = cross(base.normal, base.x);
    const r = base.origin + ref[0] * base.x + ref[1] * y;
    const x2 = cos(ang) * base.x + sin(ang) * y;
    const y2 = cross(base.normal, x2);
    return plane(r - ref[0] * x2 - ref[1] * y2, base.normal, x2);
}

function presetCTEST_mir(v is Vector, on is boolean, mu is ValueWithUnits) returns Vector
{
    if (!on)
        return v;
    return vector(2 * mu - v[0], v[1]);
}

// round 54k_j: a saved sketch placed by a point. ref = the point of the saved sketch you chose (in the sketch's own x / y), target = the point you
// picked in the Part Studio (a sketch point, a corner or a mate connector). The sketch keeps the plane's directions; with a plane picked the
// target is first moved straight onto that plane, with no plane picked the sketch goes through the target, facing the same way as before.
function presetCTEST_placePlane(context is Context, base is Plane, target is Query, ref is Vector, onPlane is boolean, who is string, faulty is array) returns Plane
{
    var t;
    try silent
    {
        t = evVertexPoint(context, { "vertex" : qNthElement(qEntityFilter(target, EntityType.VERTEX), 0) });
    }
    if (t == undefined)
    {
        try silent
        {
            t = evMateConnector(context, { "mateConnector" : qNthElement(target, 0) }).origin;
        }
    }
    if (t == undefined)
        throw regenError(who ~ ": pick a point to put it on (a sketch point, a corner, or a mate connector).", faulty);
    if (onPlane)
        t = t - dot(t - base.origin, base.normal) * base.normal;
    const y = cross(base.normal, base.x);
    return plane(t - ref[0] * base.x - ref[1] * y, base.normal, base.x);
}

// the plane of a picked face or mate connector (or the default plane query)
function presetCTEST_basePlane(context is Context, q is Query) returns Plane
{
    var pl;
    try silent
    {
        pl = evPlane(context, { "face" : q });
    }
    if (pl is Plane)
        return pl;
    return plane(evMateConnector(context, { "mateConnector" : q }));
}

function presetCTEST_pickRoles(context is Context, roles is map, picks is map) returns map
{
    var all = [];
    for (var k in keys(picks))
        all = append(all, picks[k]);
    const allQ = qUnion(all);
    if (isQueryEmpty(context, allQ))
        return roles;
    var out = {};
    for (var k, q in roles)
    {
        var keep = [];
        for (var e in evaluateQuery(context, q))
        {
            var hit = false;
            try silent
            {
                const m = evEdgeTangentLine(context, { "edge" : e, "parameter" : 0.5 }).origin;
                hit = evDistance(context, { "side0" : allQ, "side1" : m }).distance < 1e-5 * meter;
            }
            if (!hit)
                keep = append(keep, e);
        }
        out[k] = qUnion(keep);
    }
    for (var k, q in picks)
        out[k] = qUnion([out[k] == undefined ? qNothing() : out[k], q]);
    return out;
}

export enum presetCTESTSketchUse
{
    annotation { "Name" : "Saved sketch" }
    SAVED,
    annotation { "Name" : "My own sketch" }
    OWN
}

export enum presetCTESTRefPoint
{
    annotation { "Name" : "Front left corner" }
    P0,
    annotation { "Name" : "Front right corner" }
    P1,
    annotation { "Name" : "Back left corner" }
    P2,
    annotation { "Name" : "Back right corner" }
    P3
}


annotation { "Feature Type Name" : "poo", "Feature Type Description" : "Preset cabinet: runs 6 tools with their values already set." }
export const presetCTEST = defineFeature(function(context is Context, id is Id, definition is map)
    precondition
    {
        annotation { "Name" : "Size variables - names start with (poo_ reads #poo_width, #poo_height ...; give each cabinet its own)", "Default" : "poo_" }
        definition.sizePrefix is string;
        annotation { "Name" : "Room marker (leave empty: the room is found by name in the Job Settings, \"Bunk\"; pick a room marker only if no room there has that name)", "Filter" : (EntityType.EDGE && SketchObject.YES) || (EntityType.FACE && SketchObject.YES) || (EntityType.BODY && SketchObject.YES) || (EntityType.BODY && BodyType.WIRE) || (EntityType.FACE && BodyType.SOLID) || (EntityType.BODY && BodyType.SOLID) }
        definition.p2_roomBox is Query;
        annotation { "Name" : "Plan (Sketch 1)", "Default" : presetCTESTSketchUse.SAVED }
        definition.planUse is presetCTESTSketchUse;
        if (definition.planUse == presetCTESTSketchUse.OWN)
        {
            annotation { "Name" : "Your plan sketch - pick its closed face (the cabinet seen from above); the cabinet is built where it is", "Filter" : EntityType.FACE && GeometryType.PLANE && ConstructionObject.NO }
            definition.p2_planBox is Query;
            annotation { "Name" : "Front line (optional) - the line of your plan outline that is the front of the cabinet", "Filter" : EntityType.EDGE, "MaxNumberOfPicks" : 1 }
            definition.p2_planFront is Query;
        }
        else
        {
            annotation { "Name" : "Point of the saved plan that gets placed (it shows as a sketch point)", "Default" : presetCTESTRefPoint.P0 }
            definition.planRef is presetCTESTRefPoint;
            annotation { "Name" : "Put that point on (pick a sketch point, a corner or a mate connector; leave empty: the saved spot)", "Filter" : EntityType.VERTEX || (EntityType.BODY && BodyType.MATE_CONNECTOR), "MaxNumberOfPicks" : 1 }
            definition.planTarget is Query;
            annotation { "Name" : "Plane to draw it on (leave empty: the Top plane, or the plane of the point you pick)", "Filter" : (EntityType.FACE && GeometryType.PLANE) || (EntityType.BODY && BodyType.MATE_CONNECTOR), "MaxNumberOfPicks" : 1 }
            definition.p1_plane is Query;
            annotation { "Name" : "Turn it (degrees, around the placed point; 90, 180, 270 or any angle)" }
            isAngle(definition.planAngle, { (degree) : [-360, 0, 360] } as AngleBoundSpec);
            annotation { "Name" : "Mirror it (the other hand: left and right swap, about the placed point)", "Default" : false }
            definition.planMirror is boolean;
        }
        annotation { "Name" : "Change plan edges (ends, finished ends, backs, extra faces...)", "Default" : false }
        definition.planEdges is boolean;
        if (definition.planEdges)
        {
            annotation { "Name" : "Face (front) lines", "Filter" : EntityType.EDGE }
            definition.planPick_faces is Query;
            annotation { "Name" : "End lines", "Filter" : EntityType.EDGE }
            definition.planPick_ends is Query;
            annotation { "Name" : "Finished end lines", "Filter" : EntityType.EDGE }
            definition.planPick_finishedEnds is Query;
            annotation { "Name" : "Back lines", "Filter" : EntityType.EDGE }
            definition.planPick_backs is Query;
            annotation { "Name" : "Finished back lines", "Filter" : EntityType.EDGE }
            definition.planPick_finishedBacks is Query;
            annotation { "Name" : "Applied panel lines", "Filter" : EntityType.EDGE }
            definition.planPick_appliedPanels is Query;
            annotation { "Name" : "No-part lines", "Filter" : EntityType.EDGE }
            definition.planPick_noneEdges is Query;
        }
        annotation { "Name" : "Sketch 2 - plane to draw it on (leave empty: the same face as in the Part Studio, made by Cabinet Shape)", "Filter" : (EntityType.FACE && GeometryType.PLANE) || (EntityType.BODY && BodyType.MATE_CONNECTOR), "MaxNumberOfPicks" : 1 }
        definition.p3_plane is Query;
        annotation { "Name" : "Obstacle - Obstacle sketch (normally leave empty: the closed shape of the sketch Sketch 2 is used)", "Filter" : (EntityType.BODY && BodyType.SOLID) || (EntityType.FACE && GeometryType.PLANE && ConstructionObject.NO) }
        definition.p4_obstacleBox is Query;
    }
    {
        if (definition.planUse == presetCTESTSketchUse.OWN && isQueryEmpty(context, definition.p2_planBox))
            throw regenError("Plan (Sketch 1) is set to My own sketch: pick the closed face of your plan sketch (or choose Saved sketch).", ["p2_planBox"]);
        var presetStage = "starting";
        var presetStageId = undefined;
        try
        {
        presetCTEST_noteReset(context);
        setVariable(context, "presetFrontDir", 0);
        if (definition.planUse == presetCTESTSketchUse.SAVED)
        {
            definition.p2_planBox = qNothing();
            definition.p2_planFront = qNothing();
        }
        else
        {
            definition.p1_plane = qNothing();
            definition.planTarget = qNothing();
            definition.planAngle = 0 * degree;
            definition.planMirror = false;
        }
        // size variables (round 54k): each size is read from the variable <prefix><name>; one that is not there keeps the drawn size
        presetStage = "size variables";
        const presetSizes = presetCTEST_sizes(context, definition.sizePrefix, [{ "names" : ["width"], "base" : [24 * inch] }, { "names" : ["depth"], "base" : [20 * inch] }], {});
        const p1_mirUOn = definition.planUse == presetCTESTSketchUse.SAVED && definition.planMirror;
        const p1_mirU = p1_mirUOn ? ((definition.planRef == presetCTESTRefPoint.P0 ? vector((0 * inch - presetSizes["width"]), (0 * inch - presetSizes["depth"])) : (definition.planRef == presetCTESTRefPoint.P1 ? vector(0 * inch, (0 * inch - presetSizes["depth"])) : (definition.planRef == presetCTESTRefPoint.P2 ? vector((0 * inch - presetSizes["width"]), 0 * inch) : vector(0 * inch, 0 * inch)))))[0] : 0 * inch;
        // Sketch 1 (drawn again on the plane you pick)
        presetStage = "Sketch 1 (step 1 of 6)";
        presetStageId = id + "Fa8OidWcVCZLvrN_1";
        var p1_planeQ = definition.p1_plane;
        if (isQueryEmpty(context, p1_planeQ))
            p1_planeQ = qCreatedBy(makeId("Top"), EntityType.FACE);
        {
            var p1_planePlace = undefined;
            if (definition.planUse == presetCTESTSketchUse.SAVED && !isQueryEmpty(context, definition.planTarget))
                p1_planePlace = presetCTEST_placePlane(context, presetCTEST_basePlane(context, p1_planeQ), definition.planTarget, (definition.planRef == presetCTESTRefPoint.P0 ? vector((0 * inch - presetSizes["width"]), (0 * inch - presetSizes["depth"])) : (definition.planRef == presetCTESTRefPoint.P1 ? vector(0 * inch, (0 * inch - presetSizes["depth"])) : (definition.planRef == presetCTESTRefPoint.P2 ? vector((0 * inch - presetSizes["width"]), 0 * inch) : vector(0 * inch, 0 * inch)))), !isQueryEmpty(context, definition.p1_plane), "Sketch 1", ["planTarget"]);
            if (definition.planUse == presetCTESTSketchUse.SAVED && abs(definition.planAngle) > 1e-6 * degree)
                p1_planePlace = presetCTEST_turnPlane(p1_planePlace is Plane ? p1_planePlace : presetCTEST_basePlane(context, p1_planeQ), (definition.planRef == presetCTESTRefPoint.P0 ? vector((0 * inch - presetSizes["width"]), (0 * inch - presetSizes["depth"])) : (definition.planRef == presetCTESTRefPoint.P1 ? vector(0 * inch, (0 * inch - presetSizes["depth"])) : (definition.planRef == presetCTESTRefPoint.P2 ? vector((0 * inch - presetSizes["width"]), 0 * inch) : vector(0 * inch, 0 * inch)))), definition.planAngle);
            var sketch = p1_planePlace is Plane ? newSketchOnPlane(context, id + "Fa8OidWcVCZLvrN_1", { "sketchPlane" : p1_planePlace }) : newSketch(context, id + "Fa8OidWcVCZLvrN_1", { "sketchPlane" : p1_planeQ, "disableImprinting" : false });
            skLineSegment(sketch, "Cqg3g3nSDryk.bottom", { "start" : presetCTEST_mir(vector(0 * inch, 0 * inch), p1_mirUOn, p1_mirU), "end" : presetCTEST_mir(vector((0 * inch - presetSizes["width"]), 0 * inch), p1_mirUOn, p1_mirU) });
            skLineSegment(sketch, "Cqg3g3nSDryk.right", { "start" : presetCTEST_mir(vector((0 * inch - presetSizes["width"]), 0 * inch), p1_mirUOn, p1_mirU), "end" : presetCTEST_mir(vector((0 * inch - presetSizes["width"]), (0 * inch - presetSizes["depth"])), p1_mirUOn, p1_mirU) });
            skLineSegment(sketch, "Cqg3g3nSDryk.top", { "start" : presetCTEST_mir(vector(0 * inch, (0 * inch - presetSizes["depth"])), p1_mirUOn, p1_mirU), "end" : presetCTEST_mir(vector((0 * inch - presetSizes["width"]), (0 * inch - presetSizes["depth"])), p1_mirUOn, p1_mirU) });
            skLineSegment(sketch, "Cqg3g3nSDryk.left", { "start" : presetCTEST_mir(vector(0 * inch, 0 * inch), p1_mirUOn, p1_mirU), "end" : presetCTEST_mir(vector(0 * inch, (0 * inch - presetSizes["depth"])), p1_mirUOn, p1_mirU) });
            // preset-sketch-dims ["24 in","20 in"]
            // preset-sketch-ext-span
            if (definition.planUse == presetCTESTSketchUse.SAVED) { skPoint(sketch, "presetRefPoint", { "position" : (definition.planRef == presetCTESTRefPoint.P0 ? vector((0 * inch - presetSizes["width"]), (0 * inch - presetSizes["depth"])) : (definition.planRef == presetCTESTRefPoint.P1 ? vector(0 * inch, (0 * inch - presetSizes["depth"])) : (definition.planRef == presetCTESTRefPoint.P2 ? vector((0 * inch - presetSizes["width"]), 0 * inch) : vector(0 * inch, 0 * inch)))) }); }
            skSolve(sketch);
        }
        // Cabinet Shape
        presetStage = "the preset's own checks before Cabinet Shape (step 2 of 6)";
        presetStageId = undefined;
        const p2_job = presetCTEST_jobNow(context);
        if (!p2_job.exists)
            throw regenError("Cabinet Shape: this Part Studio has no Job Settings above the preset. Add Job Settings first (the cabinet uses its job and rooms).", []);
        if (isQueryEmpty(context, definition.p2_roomBox) && !presetCTEST_roomFound(context, "Bunk"))
            throw regenError("Cabinet Shape: the Job Settings here have no room named \"Bunk\". Pick a room marker in the Room marker box, or add a room named \"Bunk\" to the Job Settings.", ["p2_roomBox"]);
        const p2_planQUser = !isQueryEmpty(context, definition.p2_planBox);
        var p2_planQ = definition.p2_planBox;
        if (isQueryEmpty(context, p2_planQ))
            p2_planQ = qUnion([qSketchRegion(id + "Fa8OidWcVCZLvrN_1", true)]);
        if (isQueryEmpty(context, p2_planQ))
            p2_planQ = qUnion([qSketchRegion(id + "Fa8OidWcVCZLvrN_1", false)]);
        if (isQueryEmpty(context, p2_planQ))
            throw regenError("Cabinet Shape: the sketch Sketch 1 has no closed shape to use as the plan outline (it made " ~ size(evaluateQuery(context, qUnion([qCreatedBy(id + "Fa8OidWcVCZLvrN_1", EntityType.EDGE)]))) ~ " sketch edge(s) and " ~ size(evaluateQuery(context, qUnion([qCreatedBy(id + "Fa8OidWcVCZLvrN_1", EntityType.FACE)]))) ~ " region(s)). Close its lines, or pick the plan outline (a closed sketch region) in the \"Plan outline\" box.", ["p2_planBox"]);
        var p2_facesQ = qUnion([presetCTEST_skEnt(context, id + "Fa8OidWcVCZLvrN_1", EntityType.EDGE, "Cqg3g3nSDryk.top"), qCompressed(1.0,"%B5$QueryM5Sa$entityTypeBa$EntityTypeS4$EDGESb$historyTypeS8$CREATIONSb$operationIdB2$IdA1S11.6$Fa8OidWcVCZLvrN_1wireOpS9$queryTypeSd$SKETCH_ENTITYSe$sketchEntityIdSc.3$Cqg3g3nSDryktop",id)]);
        if (isQueryEmpty(context, p2_facesQ))
            throw regenError("Cabinet Shape: the front line (the \"faces\" pick) was not found in the redrawn sketch (looked for Sketch 1 / Cqg3g3nSDryk.top).", []);
        const p2_ownFacesQ = p2_facesQ;
        var p2_roles = presetCTEST_moveRoles(context, id, p2_planQUser, qUnion([qSketchRegion(id + "Fa8OidWcVCZLvrN_1", false)]), p2_planQ, definition.p2_planFront, p2_ownFacesQ, { "faces" : p2_facesQ });
        p2_facesQ = p2_roles.faces;
        if (p2_planQUser && isQueryEmpty(context, p2_facesQ))
            throw regenError("Cabinet Shape: no side of the plan outline you picked could take the front line, so there would be no front. Pick the Front line (the side of your outline that is the front).", []);
        presetStage = "Cabinet Shape (step 2 of 6)";
        presetStageId = id + "F1et0kTQIGofYt6_1";
        var presetPlanEdges = { "faces" : p2_facesQ, "ends" : qNothing(), "finishedEnds" : qNothing(), "backs" : qNothing(), "finishedBacks" : qNothing(), "appliedPanels" : qNothing(), "noneEdges" : qNothing() };
        if (definition.planEdges)
        {
            presetPlanEdges = presetCTEST_pickRoles(context, presetPlanEdges, { "faces" : definition.planPick_faces, "ends" : definition.planPick_ends, "finishedEnds" : definition.planPick_finishedEnds, "backs" : definition.planPick_backs, "finishedBacks" : definition.planPick_finishedBacks, "appliedPanels" : definition.planPick_appliedPanels, "noneEdges" : definition.planPick_noneEdges });
        }
        cabinetShape(context, id + "F1et0kTQIGofYt6_1", {
            "cabinetName" : "poo",
            "cabTopMat" : "",
            "cbtWfHeight" : 2 * inch,
            "cbtWfFloor" : false,
            "cbtStoneDrop" : JobStoneDrop.AUTO,
            "cbtStoneCustom" : 1.181 * inch,
            "cbtStoneThick" : JobStoneThick.CM3,
            "cbtBandH" : 2 * inch,
            "cbtOverhang" : 1.25 * inch,
            "roomRef" : definition.p2_roomBox,
            "roomTyped" : "Bunk",
            "overrideNumber" : false,
            "cabinetNumber" : "",
            "cabinetType" : CabinetType.BASE,
            "shapeFrom" : CabShapeFrom.TOP,
            "plan" : p2_planQ,
            "faces" : presetPlanEdges["faces"],
            "ends" : presetPlanEdges["ends"],
            "finishedEnds" : presetPlanEdges["finishedEnds"],
            "backs" : presetPlanEdges["backs"],
            "finishedBacks" : presetPlanEdges["finishedBacks"],
            "appliedPanels" : presetPlanEdges["appliedPanels"],
            "noneEdges" : presetPlanEdges["noneEdges"],
            "endSketch" : qNothing(),
            "faceSketch" : qNothing(),
            "cabWidth" : 24 * inch,
            "endWidthTo" : qNothing(),
            "endWidthOffset" : 0 * inch,
            "endSketchSide" : CabSideKind.END,
            "endFarSide" : CabSideKind.END,
            "endFace" : qNothing(),
            "endTop" : qNothing(),
            "endBottom" : qNothing(),
            "endBack" : qNothing(),
            "endFinBack" : qNothing(),
            "endApplied" : qNothing(),
            "endNone" : qNothing(),
            "faceOnBack" : false,
            "cabDepth" : 24 * inch,
            "faceSketchSide" : CabSideKind.FACE,
            "faceFarSide" : CabSideKind.BACK,
            "faceEnd" : qNothing(),
            "faceTop" : qNothing(),
            "faceBottom" : qNothing(),
            "faceFinEnd" : qNothing(),
            "faceApplied" : qNothing(),
            "faceNone" : qNothing(),
            "faceNotches" : [],
            "flipBuild" : false,
            "unassigned" : CabUnassigned.AUTO,
            "profiles" : [],
            "obstacleWalls" : true,
            "wrapCapJoint" : CabStopJoint.DADO,
            "extendParts" : [],
            "faceMiter" : true,
            "overrideCorner" : false,
            "cornerOrder" : qNothing(),
            "cornerJoints" : [],
            "useJobSize" : true,
            "baseHeight" : 35 * inch,
            "fullOwnHeight" : 78.5 * inch,
            "customBottomBy" : CabCustomBottom.GAP,
            "bottomElevation" : 54 * inch,
            "customTopBy" : CabCustomTop.HEIGHT,
            "height" : 24 * inch,
            "customCeilGap" : 0 * inch,
            "gapReadout" : 0 * inch,
            "ceilReadout" : 0 * inch,
            "heightReadout" : 0 * inch,
            "changeHeights" : false,
            "standoff" : 5 * inch,
            "ceilingGap" : 1 * inch,
            "upperCeilingGap" : 0 * inch,
            "cabFloor" : 0 * inch,
            "cabCeiling" : 0 * inch,
            "roomHeight" : 84.5 * inch,
            "topMode" : CabTopMode.AUTO,
            "trimEdges" : qNothing(),
            "trimStyle" : CabTrimStyle.FLUSH,
            "trimThick" : 0.75 * inch,
            "trimTrayDown" : 1 * inch,
            "trimUp" : 2 * inch,
            "trimDown" : 1 * inch,
            "useTrimStop" : false,
            "trimStops" : qNothing(),
            "trimStopOffset" : 0 * inch,
            "omitBottom" : true,
            "bottomJoint" : CabBottomJoint.DADO,
            "bottomCleats" : true,
            "cleatScribe" : 0 * inch,
            "insetBottom" : true,
            "insetThickness" : 0.25 * inch,
            "insetGap" : 2.8125 * inch,
            "backVents" : true,
            "bhOver" : false,
            "bhQty" : 3,
            "bhGap" : 12 * inch,
            "bhEnd" : 10 * inch,
            "wireOver" : false,
            "wireHOff" : 0.375 * inch,
            "wireMinGap" : 1 * inch,
            "wireW" : 4 * inch,
            "dutchman" : true,
            "dutchmanWidth" : 0.75 * inch,
            "dutchmanHeight" : 0.75 * inch,
            "cabDoorStyle" : CabFrontStyle.JOB,
            "cabMount" : CabMount.JOB,
            "cabKnob" : CabKnob.JOB,
            "cabKnobFinish" : CabKnobFinish.JOB,
            "overrideFinish" : false,
            "species" : CabSpecies.MAPLE,
            "otherSpecies" : "",
            "finishKind" : FinishKind.STAIN,
            "paintColor" : PaintColor.WHITE,
            "otherPaint" : "",
            "otherPaintCode" : "",
            "stainColorChoice" : StainColor.ALDER_NATURAL,
            "otherStain" : "",
            "otherStainCode" : "",
            "sheenChoice" : Sheen.SATIN,
            "finishedInterior" : false,
            "overrideScribes" : true,
            "scribeEnd" : 0.25 * inch,
            "scribeBackUpper" : 0.75 * inch,
            "scribeBack" : 0 * inch,
            "scribeTopBase" : 0 * inch,
            "scribeBottomBase" : 3.75 * inch,
            "scribeTopFull" : 0 * inch,
            "scribeBottomFull" : 0 * inch,
            "scribeTop" : 0.75 * inch,
            "scribeBottomUpper" : 0 * inch,
            "scribeBottom" : 0.75 * inch,
            "noneScribe" : 0 * inch,
            "extraScribe" : false,
            "extraScribeEdges" : qNothing(),
            "extraScribeAmount" : 0.25 * inch,
            "overrideThick" : false,
            "topThickness" : 0.75 * inch,
            "bottomThickness" : 0.75 * inch,
            "upperBottomThickness" : 0.25 * inch,
            "cbtType" : JobTopType.LAMINATE,
            "changeTopMat" : false });
        presetCTEST_collect(context, id + "F1et0kTQIGofYt6_1", "Cabinet Shape");
        // Sketch 2 (drawn again on the plane you pick)
        presetStage = "Sketch 2 (step 3 of 6)";
        presetStageId = id + "FXm2gm5y0T4jKr6_2";
        var p3_planeQ = definition.p3_plane;
        if (isQueryEmpty(context, p3_planeQ))
            p3_planeQ = qUnion([qCompressed(1.0,"%B5$QueryM5S12$disambiguationDataA1M2S12$disambiguationTypeS13$ORIGINAL_DEPENDENCYS9$originalsA1C0M5Sa$entityTypeBa$EntityTypeS4$EDGESb$historyTypeS8$CREATIONSb$operationIdB2$IdA1S11.5.2.6$F1et0kTQIGofYt6_1side2skwireOpS9$queryTypeSd$SKETCH_ENTITYSe$sketchEntityIdS4.5$polyline0R4C6S4$FACER6R7R8CbA1S-c.-d.3.9$extopExtrudeRbSa$SWEPT_FACE",id)]);
        {
            var sketch = newSketch(context, id + "FXm2gm5y0T4jKr6_2", { "sketchPlane" : p3_planeQ, "disableImprinting" : false });
            skLineSegment(sketch, "byfz8vmAHhpa.bottom", { "start" : vector(-0.416447354, -0.0843238331) * meter, "end" : vector(-0.193696286, -0.0843238331) * meter });
            skLineSegment(sketch, "byfz8vmAHhpa.right", { "start" : vector(-0.193696286, -0.0843238331) * meter, "end" : vector(-0.193696286, 0.491173502) * meter });
            skLineSegment(sketch, "byfz8vmAHhpa.top", { "start" : vector(-0.416447354, 0.491173502) * meter, "end" : vector(-0.193696286, 0.491173502) * meter });
            skLineSegment(sketch, "byfz8vmAHhpa.left", { "start" : vector(-0.416447354, -0.0843238331) * meter, "end" : vector(-0.416447354, 0.491173502) * meter });
            skSolve(sketch);
        }
        // Obstacle
        presetStage = "the preset's own checks before Obstacle (step 4 of 6)";
        presetStageId = undefined;
        var p4_obstacleQ = definition.p4_obstacleBox;
        if (isQueryEmpty(context, p4_obstacleQ))
            p4_obstacleQ = qUnion([qSketchRegion(id + "FXm2gm5y0T4jKr6_2", true)]);
        if (isQueryEmpty(context, p4_obstacleQ))
            p4_obstacleQ = qUnion([qSketchRegion(id + "FXm2gm5y0T4jKr6_2", false)]);
        if (isQueryEmpty(context, p4_obstacleQ))
            throw regenError("Obstacle: the sketch Sketch 2 has no closed shape to use as the obstacle (it made " ~ size(evaluateQuery(context, qUnion([qCreatedBy(id + "FXm2gm5y0T4jKr6_2", EntityType.EDGE)]))) ~ " sketch edge(s) and " ~ size(evaluateQuery(context, qUnion([qCreatedBy(id + "FXm2gm5y0T4jKr6_2", EntityType.FACE)]))) ~ " region(s)). Close its lines, or pick the obstacle in the \"Obstacle sketch\" box.", ["p4_obstacleBox"]);
        presetStage = "Obstacle (step 4 of 6)";
        presetStageId = id + "FsqBOeDPN6Gd6wm_2";
        cabinetObstacle(context, id + "FsqBOeDPN6Gd6wm_2", {
            "cabinet" : qUnion([qCompressed(1.0,"&1b7$eJyFkM1ugzAQhF9me4yFCdDkyI+bWm0gsS1VnJCJ3cQixRQcNbx9IZF66SHH3fl2d3aekhD2F92P25BjH5QZ5FdtjhfpjG0z6WSMt/5/RYyd5ngJBaMbmsfvVUZ2JM9InpZ8DbY3R9PK8xAHqTctlqBbZ9w4TyUSyF/BAyDZhvAaTmZwtr83V5AyEgta5JNgO93fTlKV+EBVjDnGKEQ+iuAFa+c1Yk839rN0UYUHo7Q/ND+m10U3GfmeP7vtVMDfiEhfK5ILKkquYWi0O5zuXqjiAQqhs+fxbFrtza5ZwEIWsWe2YpLV7MAUX+CZmgn8kPAfEksWpNGUQFJk5R1K6+m7xQEtFFqiNeirsx25uv6iNKunFPkH2Ylq5n8BLlqMoA==",id)]),
            "obstacle" : p4_obstacleQ,
            "obstacleFlip" : false,
            "useWrapStop" : false,
            "wrapStop" : qNothing(),
            "wrapStopOffset" : 0 * inch,
            "mode" : CabObstacleMode.SHAPE,
            "caseWrapT" : true,
            "wrapThickness" : 0.75 * inch,
            "wrapCapJoint" : CabStopJoint.DADO,
            "skipDadoFaces" : qNothing(),
            "wrapCorner" : CabWrapCorner.MITER,
            "wrapFrontThrough" : false,
            "wrapSwitchFace" : false,
            "noWrapEdges" : qNothing(),
            "wrapCornerRows" : [],
            "prettyFlip" : false,
            "wrapScribe" : false,
            "wrapScribeEdges" : qNothing(),
            "wrapScribeAmount" : 0.25 * inch,
            "wrapEndPiece" : true });
        presetCTEST_collect(context, id + "FsqBOeDPN6Gd6wm_2", "Obstacle");
        // Face Frame
        presetStage = "Face Frame (step 5 of 6)";
        presetStageId = id + "FO3oQNbfFVMGBQ2_2";
        cabinetFaceFrame(context, id + "FO3oQNbfFVMGBQ2_2", {
            "face" : presetCTEST_frontFace(context, id + "F1et0kTQIGofYt6_1", qUnion([qCompressed(1.0,"%B5$QueryM5S12$disambiguationDataA1M2S12$disambiguationTypeS13$ORIGINAL_DEPENDENCYS9$originalsA1C0M5Sa$entityTypeBa$EntityTypeS4$EDGESb$historyTypeS8$CREATIONSb$operationIdB2$IdA1S11.5.2.6$F1et0kTQIGofYt6_1side2skwireOpS9$queryTypeSd$SKETCH_ENTITYSe$sketchEntityIdS4.5$polyline0R4C6S4$FACER6R7R8CbA1S-c.-d.3.9$extopExtrudeRbSa$SWEPT_FACE",id)]), 1, 2),
            "defaults" : FFDefaults.FROM_CABINET,
            "overrideSizes" : false,
            "topRail" : 5.5 * inch,
            "bottomRail" : 5.5 * inch,
            "leftStile" : 2 * inch,
            "rightStile" : 2 * inch,
            "openingSize" : false,
            "openW" : 20 * inch,
            "openH" : 24 * inch,
            "openShiftX" : 0 * inch,
            "openShiftY" : 0 * inch,
            "roLeftStile" : 0 * inch,
            "roRightStile" : 0 * inch,
            "roTopRail" : 0 * inch,
            "roBottomRail" : 0 * inch,
            "notchJoint" : FFNotchJoint.OUTSIDE_CORNER,
            "notchStileW" : 3 * inch,
            "notchRailW" : 3 * inch,
            "ffNotches" : [],
            "ffAngled" : [],
            "angledJoint" : FFAngledJoint.AUTO,
            "maxMiter" : 60 * degree,
            "ffAngledCorners" : [],
            "overrideFinish" : false,
            "species" : CabSpecies.MAPLE,
            "otherSpecies" : "",
            "finishKind" : FinishKind.STAIN,
            "paintColor" : PaintColor.WHITE,
            "otherPaint" : "",
            "otherPaintCode" : "",
            "stainColorChoice" : StainColor.ALDER_NATURAL,
            "otherStain" : "",
            "otherStainCode" : "",
            "sheenChoice" : Sheen.SATIN });
        presetCTEST_collect(context, id + "FO3oQNbfFVMGBQ2_2", "Face Frame");
        // Mid Stile / Rail
        presetStage = "Mid Stile / Rail (step 6 of 6)";
        presetStageId = id + "FmO1Ce06c9KsfcA_3";
        cabinetMidSplit(context, id + "FmO1Ce06c9KsfcA_3", {
            "splitEdges" : qUnion([qCompressed(1.0,"%B5$QueryM5Sa$entityTypeBa$EntityTypeS4$EDGESb$historyTypeS8$CREATIONSb$operationIdB2$IdA1S11.8.3.6$FO3oQNbfFVMGBQ2_2openMarkop1wireOpS9$queryTypeSd$SKETCH_ENTITYSe$sketchEntityIdSa$openingTop",id)]),
            "splitIsRail" : false,
            "splitCount" : 1,
            "splitMulti" : false,
            "splitTwo" : false,
            "splitCanTop" : true,
            "splitCanBot" : false,
            "splitCanLeft" : false,
            "splitCanRight" : false,
            "splitOpenR" : false,
            "splitOpenRH" : 12 * inch,
            "splitOpenRShift" : 0 * inch,
            "splitFillBot" : 0 * inch,
            "splitFillTop" : 0 * inch,
            "splitOpenS" : false,
            "splitOpenSW" : 12 * inch,
            "splitOpenSShift" : 0 * inch,
            "splitFillLeft" : 0 * inch,
            "splitFillRight" : 0 * inch,
            "splitCustom" : false,
            "splitRailFrom" : MidRailFrom.FROM_BOTTOM,
            "splitStileFrom" : MidStileFrom.FROM_LEFT,
            "splitFirst" : 12 * inch,
            "splitGap" : 12 * inch,
            "splitMatch" : false,
            "splitMatchTo" : qNothing(),
            "splitMatchSide" : FFMatchSide.LOW,
            "splitMatchOffset" : 0 * inch,
            "railPlace" : MidRailPlace.CENTER,
            "railOffset" : 0 * inch,
            "railDistance" : 12 * inch,
            "stilePlace" : MidStilePlace.CENTER,
            "stileOffset" : 0 * inch,
            "stileDistance" : 12 * inch,
            "splitTopOn" : false,
            "splitBotOn" : false,
            "splitSideOpen" : false,
            "splitOpenHL" : 24 * inch,
            "splitOffL" : 0 * inch,
            "splitOpenHR" : 24 * inch,
            "splitOffR" : 0 * inch,
            "splitRailTL" : 5.5 * inch,
            "splitRailTR" : 5.5 * inch,
            "splitRailBL" : 1.5 * inch,
            "splitRailBR" : 1.5 * inch,
            "splitLeftOn" : false,
            "splitRightOn" : false,
            "splitSideOpenS" : false,
            "splitOpenWD" : 12 * inch,
            "splitOffD" : 0 * inch,
            "splitOpenWU" : 12 * inch,
            "splitOffU" : 0 * inch,
            "splitStileLL" : 1.5 * inch,
            "splitStileLU" : 1.5 * inch,
            "splitStileRL" : 1.5 * inch,
            "splitStileRU" : 1.5 * inch,
            "splitOverrideWidth" : false,
            "splitWidth" : 2 * inch,
            "splitThrough" : false,
            "splitSkip" : qNothing(),
            "moreSplits" : [{ "mEdge" : qUnion([qCompressed(1.0,"%B5$QueryM5Sa$entityTypeBa$EntityTypeS4$EDGESb$historyTypeS8$CREATIONSb$operationIdB2$IdA1S11.8.3.6$FO3oQNbfFVMGBQ2_2openMarkop1wireOpS9$queryTypeSd$SKETCH_ENTITYSe$sketchEntityIdSc$openingRight",id)]), "mCount" : 1, "mMulti" : false, "mTwo" : false, "mOpenOn" : false, "mOpenSize" : { 'value' : try(12 * inch), 'expression' : "12 in" }.value, "mOpenShift" : { 'value' : try(0 * inch), 'expression' : "0 in" }.value, "mCustom" : false, "mFromHigh" : false, "mFirst" : { 'value' : try(12 * inch), 'expression' : "12 in" }.value, "mGap" : { 'value' : try(12 * inch), 'expression' : "12 in" }.value, "mPlace" : MidMorePlace.CENTER, "mOffset" : { 'value' : try(0 * inch), 'expression' : "0 in" }.value, "mDistance" : { 'value' : try(12 * inch), 'expression' : "12 in" }.value, "mOverrideWidth" : false, "mWidth" : { 'value' : try(2 * inch), 'expression' : "2 in" }.value, "mThrough" : false, "mSkip" : qUnion([]) }],
            "resizeOn" : false,
            "resizeMembers" : qNothing(),
            "resizeWidth" : 2 * inch });
        presetCTEST_collect(context, id + "FmO1Ce06c9KsfcA_3", "Mid Stile / Rail");
        try silent
        {
            if (definition.planUse == presetCTESTSketchUse.OWN)
                opDeleteBodies(context, id + "presetRefPlan", { "entities" : qCreatedBy(id + "Fa8OidWcVCZLvrN_1", EntityType.BODY) });
        }
        presetCTEST_noteFlush(context, id);
        }
        catch (presetError)
        {
            // nothing half-built is left behind
            try silent
            {
                opDeleteBodies(context, id + "presetCleanup", { "entities" : qCreatedBy(id, EntityType.BODY) });
            }
            throw regenError("Preset stopped at " ~ presetStage ~ ": " ~ presetCTEST_why(context, presetError, presetStageId), []);
        }
    });
// PRESET-MANIFEST v1 {"manifestVersion":1,"featureType":"presetCTEST","typeName":"poo","stdVersion":3132,"imports":[{"path":"52b729297d7bedfdf422e4c7/e93a0d40855c25c1df8d3e3e/fe69c4a464aa738d9c37f58f","documentId":"52b729297d7bedfdf422e4c7","versionId":"e93a0d40855c25c1df8d3e3e","elementId":"fe69c4a464aa738d9c37f58f","microversion":"b2f0801fd7630df554adeba0","crossDocument":true}],"toolsFromVersion":true,"canLiveInAnotherDocument":true,"enums":{"presetCTESTSketchUse":["SAVED","OWN"],"presetCTESTRefPoint":["P0","P1","P2","P3"]},"params":[{"id":"sizePrefix","type":"string","default":"poo_","label":"Size variables - names start with (poo_ reads #poo_width, #poo_height ...; give each cabinet its own)"},{"id":"p2_roomBox","type":"query","default":[],"label":"Room marker (leave empty: the room is found by name in the Job Settings, \"Bunk\"; pick a room marker only if no room there has that name)"},{"id":"planUse","type":"enum","enumName":"presetCTESTSketchUse","values":["SAVED","OWN"],"default":"SAVED","label":"Plan (Sketch 1)"},{"id":"p2_planBox","type":"query","default":[],"label":"Your plan sketch - pick its closed face (the cabinet seen from above); the cabinet is built where it is","shownWhen":["definition.planUse == presetCTESTSketchUse.OWN"]},{"id":"p2_planFront","type":"query","default":[],"maxPicks":1,"label":"Front line (optional) - the line of your plan outline that is the front of the cabinet","shownWhen":["definition.planUse == presetCTESTSketchUse.OWN"]},{"id":"planRef","type":"enum","enumName":"presetCTESTRefPoint","values":["P0","P1","P2","P3"],"default":"P0","label":"Point of the saved plan that gets placed (it shows as a sketch point)","shownWhen":["NOT (definition.planUse == presetCTESTSketchUse.OWN)"]},{"id":"planTarget","type":"query","default":[],"maxPicks":1,"label":"Put that point on (pick a sketch point, a corner or a mate connector; leave empty: the saved spot)","shownWhen":["NOT (definition.planUse == presetCTESTSketchUse.OWN)"]},{"id":"p1_plane","type":"query","default":[],"maxPicks":1,"label":"Plane to draw it on (leave empty: the Top plane, or the plane of the point you pick)","shownWhen":["NOT (definition.planUse == presetCTESTSketchUse.OWN)"]},{"id":"planAngle","type":"angle","default":0,"unit":"degree","expression":"0 deg","min":-360,"max":360,"label":"Turn it (degrees, around the placed point; 90, 180, 270 or any angle)","shownWhen":["NOT (definition.planUse == presetCTESTSketchUse.OWN)"]},{"id":"planMirror","type":"boolean","default":false,"label":"Mirror it (the other hand: left and right swap, about the placed point)","shownWhen":["NOT (definition.planUse == presetCTESTSketchUse.OWN)"]},{"id":"planEdges","type":"boolean","default":false,"label":"Change plan edges (ends, finished ends, backs, extra faces...)"},{"id":"planPick_faces","type":"query","default":[],"label":"Face (front) lines","shownWhen":["definition.planEdges"]},{"id":"planPick_ends","type":"query","default":[],"label":"End lines","shownWhen":["definition.planEdges"]},{"id":"planPick_finishedEnds","type":"query","default":[],"label":"Finished end lines","shownWhen":["definition.planEdges"]},{"id":"planPick_backs","type":"query","default":[],"label":"Back lines","shownWhen":["definition.planEdges"]},{"id":"planPick_finishedBacks","type":"query","default":[],"label":"Finished back lines","shownWhen":["definition.planEdges"]},{"id":"planPick_appliedPanels","type":"query","default":[],"label":"Applied panel lines","shownWhen":["definition.planEdges"]},{"id":"planPick_noneEdges","type":"query","default":[],"label":"No-part lines","shownWhen":["definition.planEdges"]},{"id":"p3_plane","type":"query","default":[],"maxPicks":1,"label":"Sketch 2 - plane to draw it on (leave empty: the same face as in the Part Studio, made by Cabinet Shape)"},{"id":"p4_obstacleBox","type":"query","default":[],"label":"Obstacle - Obstacle sketch (normally leave empty: the closed shape of the sketch Sketch 2 is used)"}],"problems":[],"madeBy":"Outback Preset Maker","sizeVars":[["width"],["depth"]],"rooms":["Bunk","Main"]}

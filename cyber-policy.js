/*
 * Cyber Policy Check engine.
 *
 * Takes the content file (cyber-policy.json) and a person's answers about one cyber insurance quote
 * or policy, and works out what each term means for them: a rating, a plain finding, a question for
 * the broker and a source. It also walks loss scenarios through the policy's numbers, reads pasted
 * policy wording, and lines saved quotes up side by side. All wording and every assumption live in
 * the JSON. Pure functions only: no DOM, no network, no clock.
 *
 *   Browser:  window.CyberPolicy.create(data)        Node:  require("./cyber-policy.js").create(data)
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) { module.exports = factory(); }
  else { root.CyberPolicy = factory(); }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var RATINGS = ["strong", "ok", "watch", "gap"];                  // what the data may set, best to worst
  var SEVERITY = ["gap", "watch", "unknown", "ok", "strong"];      // the order findings are listed in
  var COUNTED = ["gap", "watch", "unknown", "ok", "strong", "noted", "unanswered"];
  var TERM_TYPES = ["coverage", "choice", "money", "number"];
  var PROFILE_TYPES = ["single", "money", "number"];
  var STATES = ["full", "sublimit", "none"];                        // the three answers to a coverage term
  var UNKNOWN = "unknown";                                          // "I can't tell from the quote"
  var TONES = ["good", "bad", "neutral"];
  var INPUT_UNITS = ["usd", "days", "percent", "count"];
  var NUMERIC_OPS = ["lt", "lte", "gt", "gte"];
  var WORDS = ["full", "sublimit", "sublimitOpen", "none", "unknown", "blank", "noAmount", "findOut"];
  var ID = /^[A-Za-z][A-Za-z0-9-]*$/;
  var SUFFIX = /^([A-Za-z][A-Za-z0-9-]*)\.(amount|cover)$/;
  var FILL_IN = /\{([A-Za-z][A-Za-z0-9-]*(?:\.(?:amount|cover))?)\}/g;
  var MAX_NUMBER = 1e13;      // no answer is larger than this
  var MAX_READ = 600000;      // read() looks at this many characters at most
  var MAX_MATCHES = 200;      // matches counted per pattern
  var MAX_SNIPPETS = 3;       // excerpts kept per pattern
  var SNIPPET_PAD = 110;      // characters of context on each side of a match
  var MAX_QUOTES = 6;         // quotes compare() will line up

  // ---------- Small helpers ----------

  function own(obj, key) { return obj != null && Object.prototype.hasOwnProperty.call(obj, key); }
  function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
  function isStr(v) { return typeof v === "string"; }
  function isNum(v) { return typeof v === "number" && isFinite(v); }
  function listOf(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function worse(a, b) { return SEVERITY.indexOf(a) <= SEVERITY.indexOf(b) ? a : b; }

  // Sort ascending by score. Ties keep the order they arrived in.
  function stableSort(list, score) {
    return list.map(function (item, i) { return { item: item, i: i, s: score(item) }; })
      .sort(function (a, b) { return a.s - b.s || a.i - b.i; })
      .map(function (x) { return x.item; });
  }

  // "$1,250,000". Whole dollars only.
  function money(n) {
    if (!isNum(n)) return "";
    var s = String(Math.round(Math.abs(n))), out = "";
    while (s.length > 3) { out = "," + s.slice(-3) + out; s = s.slice(0, -3); }
    return (n < 0 ? "-$" : "$") + s + out;
  }

  // "50,000" and "12.5". Digits in threes, at most two decimal places.
  function grouped(n) {
    if (!isNum(n)) return "";
    var parts = String(Math.round(Math.abs(n) * 100) / 100).split("."), s = parts[0], out = "";
    while (s.length > 3) { out = "," + s.slice(-3) + out; s = s.slice(0, -3); }
    return (n < 0 ? "-" : "") + s + out + (parts[1] ? "." + parts[1] : "");
  }

  // Read an amount the way people type one: "$1,000,000", "250k", "1.5m", "2 million". Null if it is not one.
  function parseAmount(text) {
    if (isNum(text)) return text >= 0 && text <= MAX_NUMBER ? text : null;
    if (!isStr(text)) return null;
    var m = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(k|thousand|m|mm|mil|million|b|bn|billion)?\.?$/i
      .exec(text.trim().replace(/\s+/g, " "));
    if (!m) return null;
    var n = parseFloat(m[1].replace(/,/g, "") + (m[2] || ""));
    var unit = (m[3] || "").toLowerCase();
    if (unit === "k" || unit === "thousand") n *= 1e3;
    else if (unit === "b" || unit === "bn" || unit === "billion") n *= 1e9;
    else if (unit) n *= 1e6;
    n = Math.round(n * 100) / 100;
    return isFinite(n) && n <= MAX_NUMBER ? n : null;
  }

  // ---------- Validation (runs once, inside create) ----------

  // Throw a clear error that names the part of the data at fault.
  function need(ok, path, problem) {
    if (!ok) throw new Error("CyberPolicy data: " + path + " " + problem);
  }
  function needOneOf(value, allowed, path) {
    need(allowed.indexOf(value) !== -1, path, "must be one of " + allowed.join(", "));
  }
  function needText(obj, key, path) {
    need(isStr(obj[key]) && obj[key].trim() !== "", path + "." + key, "must be a non-empty string");
  }
  function needId(value, path) {
    need(isStr(value) && ID.test(value) && value !== UNKNOWN && !(value in Object.prototype), path, "needs an id made of letters, digits and hyphens");
  }

  function checkCites(model, value, path) {
    listOf(value).forEach(function (id) {
      need(isStr(id) && own(model.data.citations, id), path, 'cites "' + id + '", which is not in citations');
    });
  }

  // Which values a question can hold, for checking "is" and "in".
  // Only a term can be answered "I can't tell". A profile question is about the reader's own business.
  function valuesOf(model, def) {
    if (def.type === "coverage") return STATES.concat(UNKNOWN);
    if (def.type === "choice") return def.options.map(function (o) { return o.id; }).concat(UNKNOWN);
    if (def.type === "single") return def.options.map(function (o) { return o.id; });
    return model.isProfile[def.id] ? [] : [UNKNOWN];
  }
  function isNumeric(def, suffix) {
    if (suffix) return def.type === "coverage";
    return def.type === "money" || def.type === "number";
  }

  // Look a question reference up. known() says whether an id may be used at this point in the data.
  function resolveRef(model, q, path, known) {
    need(isStr(q), path, "needs a q");
    var m = SUFFIX.exec(q), id = m ? m[1] : q;
    need(own(model.defs, id), path, 'asks about "' + id + '", which is not a profile question or a term');
    need(!known || known(id), path, 'asks about "' + id + '", which comes later in the data');
    var def = model.defs[id];
    need(!m || def.type === "coverage", path, 'uses "' + q + '", and only a coverage term has an amount or a cover');
    return { def: def, suffix: m ? m[2] : null };
  }

  function checkCondition(model, c, path, known) {
    need(isObj(c), path, "must be an object");
    if (own(c, "all") || own(c, "any")) {
      var key = own(c, "all") ? "all" : "any";
      need(Array.isArray(c[key]) && c[key].length > 0, path + "." + key, "must be a non-empty array");
      c[key].forEach(function (sub, i) { checkCondition(model, sub, path + "." + key + "[" + i + "]", known); });
      return;
    }
    if (own(c, "not")) { checkCondition(model, c.not, path + ".not", known); return; }
    var ref = resolveRef(model, c.q, path, known);
    var numeric = NUMERIC_OPS.filter(function (op) { return own(c, op); });
    var hasIs = own(c, "is"), hasIn = own(c, "in");
    need(hasIs || hasIn || numeric.length > 0, path, "needs is, in, lt, lte, gt or gte");
    need(!(hasIs && hasIn), path, "cannot use is and in together");
    if (hasIs || hasIn) {
      need(!ref.suffix, path, "cannot use is or in with an amount or a cover");
      need(hasIs || (Array.isArray(c["in"]) && c["in"].length > 0), path + ".in", "must be a non-empty array");
      var allowed = valuesOf(model, ref.def);
      (hasIs ? [c.is] : c["in"]).forEach(function (v) {
        need(allowed.indexOf(v) !== -1, path, '"' + v + '" is not an answer to "' + ref.def.id + '"');
      });
    }
    numeric.forEach(function (op) {
      need(isNumeric(ref.def, ref.suffix), path, 'compares "' + c.q + '" as a number, and it is not one');
      var v = c[op];
      if (isNum(v)) return;
      need(isObj(v) && isStr(v.of) && isNum(v.pct), path + "." + op, "must be a number or { of, pct }");
      var other = resolveRef(model, v.of, path + "." + op, known);
      need(isNumeric(other.def, other.suffix), path + "." + op, '"' + v.of + '" is not a number');
    });
  }

  // Every {fill-in} in a text must name a profile question or a term.
  function checkFillIns(model, text, path) {
    if (!isStr(text)) return;
    var m, re = new RegExp(FILL_IN.source, "g");
    while ((m = re.exec(text))) resolveRef(model, m[1], path + " fill-in {" + m[1] + "}");
  }

  // A finding is whatever carries a rating: an option, a coverage state, a rule or a check.
  function checkFinding(model, f, path) {
    need(isObj(f), path, "must be an object");
    needOneOf(f.rating, RATINGS, path + ".rating");
    needText(f, "finding", path);
    if (f.ask != null) needText(f, "ask", path);
    if (f.title != null) needText(f, "title", path);
    checkFillIns(model, f.finding, path + ".finding");
    checkFillIns(model, f.ask, path + ".ask");
    checkCites(model, f.cite, path + ".cite");
  }

  function checkOptions(list, path, each) {
    need(Array.isArray(list) && list.length >= 2, path, "must list at least two options");
    var seen = Object.create(null);
    list.forEach(function (o, i) {
      var at = path + "[" + i + "]";
      need(isObj(o), at, "must be an object");
      needId(o.id, at + ".id");
      need(!(o.id in seen), at, 'repeats the id "' + o.id + '"');
      seen[o.id] = true;
      needText(o, "label", at);
      if (each) each(o, at);
    });
  }

  function checkProfile(model) {
    var data = model.data;
    need(Array.isArray(data.profile), "profile", "must be an array");
    data.profile.forEach(function (q, i) {
      var at = "profile[" + i + "]";
      need(isObj(q), at, "must be an object");
      needId(q.id, at + ".id");
      need(!own(model.defs, q.id), at, 'repeats the id "' + q.id + '"');
      needOneOf(q.type, PROFILE_TYPES, at + ".type");
      needText(q, "text", at);
      if (q.type === "single") checkOptions(q.options, at + ".options");
      checkCites(model, q.cite, at + ".cite");
      model.defs[q.id] = q;
      model.order.push(q.id);
      model.isProfile[q.id] = true;
    });
  }

  // A question may be shown or hidden by the answers before it, never by itself or a later one.
  function checkOrder(model) {
    model.order.forEach(function (id, i) {
      var def = model.defs[id];
      if (def.showIf == null) return;
      var at = (model.isProfile[id] ? "profile." : "terms.") + id + ".showIf";
      checkCondition(model, def.showIf, at, function (other) { return model.order.indexOf(other) < i; });
    });
  }

  function checkTerms(model) {
    var data = model.data, sections = Object.create(null), placed = Object.create(null);
    need(Array.isArray(data.sections) && data.sections.length > 0, "sections", "must be a non-empty array");
    data.sections.forEach(function (s, i) {
      need(isObj(s), "sections[" + i + "]", "must be an object");
      needId(s.id, "sections[" + i + "].id");
      need(!(s.id in sections), "sections[" + i + "]", 'repeats the id "' + s.id + '"');
      needText(s, "title", "sections[" + i + "]");
      sections[s.id] = s;
    });
    need(Array.isArray(data.terms) && data.terms.length > 0, "terms", "must be a non-empty array");
    data.terms.forEach(function (t, i) {
      var at = "terms[" + i + "]";
      need(isObj(t), at, "must be an object");
      needId(t.id, at + ".id");
      at = "terms." + t.id;
      need(!own(model.defs, t.id), at, "repeats an id already used");
      need(isStr(t.section) && t.section in sections, at + ".section", "must name a section");
      needOneOf(t.type, TERM_TYPES, at + ".type");
      ["name", "text", "plain", "why"].forEach(function (k) { needText(t, k, at); });
      checkCites(model, t.cite, at + ".cite");
      placed[t.section] = true;
      model.defs[t.id] = t;
      model.order.push(t.id);
      model.termIds.push(t.id);
    });
    data.sections.forEach(function (s) { need(placed[s.id], "sections." + s.id, "has no terms"); });
    // Findings can mention any term, so they are checked once every term is known.
    data.terms.forEach(function (t) {
      var at = "terms." + t.id;
      if (t.type === "choice") {
        checkOptions(t.options, at + ".options", function (o, where) { checkFinding(model, o, where); });
      } else if (t.type === "coverage") {
        need(isObj(t.states), at + ".states", "must be an object");
        STATES.forEach(function (s) { checkFinding(model, t.states[s], at + ".states." + s); });
      } else if (t.type === "number") {
        needText(t, "unit", at);
      }
      if (t.unknown != null) {
        need(isObj(t.unknown), at + ".unknown", "must be an object");
        needText(t.unknown, "ask", at + ".unknown");
        checkFillIns(model, t.unknown.ask, at + ".unknown.ask");
        checkFillIns(model, t.unknown.finding, at + ".unknown.finding");
      }
      listOf(t.rules).forEach(function (r, i) {
        var where = at + ".rules[" + i + "]";
        checkFinding(model, r, where);
        checkCondition(model, r.when, where + ".when");
      });
    });
  }

  function checkChecks(model) {
    var seen = Object.create(null);
    need(Array.isArray(model.data.checks), "checks", "must be an array");
    model.data.checks.forEach(function (c, i) {
      var at = "checks[" + i + "]";
      need(isObj(c), at, "must be an object");
      needId(c.id, at + ".id");
      at = "checks." + c.id;
      need(!(c.id in seen), at, "repeats an id");
      seen[c.id] = true;
      need(model.termIds.indexOf(c.term) !== -1, at + ".term", "must name a term");
      checkFinding(model, c, at);
      checkCondition(model, c.when, at + ".when");
    });
  }

  function checkFactor(model, s, inputs, f, path) {
    if (isNum(f)) return;
    need(isObj(f), path, "must be a number, { input } or { answer }");
    if (own(f, "input")) need(inputs.indexOf(f.input) !== -1, path, 'names the input "' + f.input + '", which this scenario does not have');
    else {
      var ref = resolveRef(model, f.answer, path);
      need(isNumeric(ref.def, ref.suffix), path, '"' + f.answer + '" is not a number');
    }
    if (f.per != null) need(isNum(f.per) && f.per > 0, path + ".per", "must be a number above zero");
  }

  function checkScenarios(model) {
    var data = model.data, seen = Object.create(null);
    need(isObj(data.roles), "roles", "must be an object");
    ["limit", "retention"].forEach(function (role) {
      var id = data.roles[role];
      need(model.termIds.indexOf(id) !== -1 && model.defs[id].type === "money", "roles." + role, "must name a money term");
    });
    need(Array.isArray(data.scenarios), "scenarios", "must be an array");
    data.scenarios.forEach(function (s, i) {
      var at = "scenarios[" + i + "]";
      need(isObj(s), at, "must be an object");
      needId(s.id, at + ".id");
      at = "scenarios." + s.id;
      need(!(s.id in seen), at, "repeats an id");
      seen[s.id] = true;
      needText(s, "title", at);
      needText(s, "plain", at);
      checkCites(model, s.cite, at + ".cite");
      if (s.showIf != null) checkCondition(model, s.showIf, at + ".showIf");
      need(Array.isArray(s.inputs), at + ".inputs", "must be an array");
      var inputs = [];
      s.inputs.forEach(function (inp, j) {
        var where = at + ".inputs[" + j + "]";
        need(isObj(inp), where, "must be an object");
        needId(inp.id, where + ".id");
        need(inputs.indexOf(inp.id) === -1, where, 'repeats the id "' + inp.id + '"');
        inputs.push(inp.id);
        needText(inp, "label", where);
        needOneOf(inp.unit, INPUT_UNITS, where + ".unit");
        need(isNum(inp.value) && inp.value >= 0, where + ".value", "must be a number, zero or more");
        checkCites(model, inp.cite, where + ".cite");
      });
      need(Array.isArray(s.lines) && s.lines.length > 0, at + ".lines", "must be a non-empty array");
      var lines = Object.create(null);
      s.lines.forEach(function (line, j) {
        var where = at + ".lines[" + j + "]";
        need(isObj(line), where, "must be an object");
        needId(line.id, where + ".id");
        need(!(line.id in lines), where, 'repeats the id "' + line.id + '"');
        lines[line.id] = true;
        needText(line, "label", where);
        need(Array.isArray(line.loss) && line.loss.length > 0, where + ".loss", "must be a non-empty array of factors");
        line.loss.forEach(function (f, k) { checkFactor(model, s, inputs, f, where + ".loss[" + k + "]"); });
        if (line.cover != null) need(own(model.defs, line.cover) && model.defs[line.cover].type === "coverage", where + ".cover", "must name a coverage term");
        ["wait", "coinsurance"].forEach(function (k) {
          if (line[k] != null) need(own(model.defs, line[k]) && model.defs[line[k]].type === "number", where + "." + k, "must name a number term");
        });
        if (line.limitDays != null) need(own(model.defs, line.limitDays) && model.defs[line.limitDays].type === "number", where + ".limitDays", "must name a number term");
        if (line.wait != null || line.limitDays != null) need(inputs.indexOf(line.days) !== -1, where + ".days", "must name the input that holds the days, because the line has a wait or a limit in days");
        ["fromStart", "creditWait"].forEach(function (k) {
          if (line[k] == null) return;
          need(line.wait != null, where + "." + k, "needs a wait on the same line");
          checkCondition(model, line[k], where + "." + k);
        });
        if (line.when != null) checkCondition(model, line.when, where + ".when");
      });
      if (s.cap != null) {
        need(own(model.defs, s.cap) && model.defs[s.cap].type === "coverage", at + ".cap", "must name a coverage term");
        needText(s, "capLabel", at);
      }
    });
  }

  function checkReader(model) {
    var reader = model.data.reader, seen = Object.create(null);
    need(isObj(reader) && Array.isArray(reader.patterns), "reader.patterns", "must be an array");
    if (reader.fullTextMin != null) need(isNum(reader.fullTextMin), "reader.fullTextMin", "must be a number");
    model.patterns = reader.patterns.map(function (p, i) {
      var at = "reader.patterns[" + i + "]";
      need(isObj(p), at, "must be an object");
      needId(p.id, at + ".id");
      at = "reader.patterns." + p.id;
      need(!(p.id in seen), at, "repeats an id");
      seen[p.id] = true;
      needText(p, "label", at);
      needText(p, "meaning", at);
      needOneOf(p.tone, TONES, at + ".tone");
      if (p.term != null) need(model.termIds.indexOf(p.term) !== -1, at + ".term", "must name a term");
      if (p.missing != null) needText(p, "missing", at);
      checkCites(model, p.cite, at + ".cite");
      need(isStr(p.re) && p.re !== "", at + ".re", "must be a regular expression source");
      var flags = isStr(p.flags) ? p.flags : "i";
      need(/^[imsu]*$/.test(flags), at + ".flags", "may only use i, m, s and u");
      var re;
      try { re = new RegExp(p.re, flags + "g"); } catch (e) { need(false, at + ".re", "does not compile: " + e.message); }
      need(!re.test(""), at + ".re", "matches empty text");
      if (p.implies != null) {
        need(isObj(p.implies), at + ".implies", "must be an object");
        Object.keys(p.implies).forEach(function (id) {
          need(model.termIds.indexOf(id) !== -1, at + ".implies." + id, "is not a term");
          var def = model.defs[id];
          need(def.type === "coverage" || def.type === "choice", at + ".implies." + id, "must be a coverage or choice term");
          need(valuesOf(model, def).indexOf(p.implies[id]) !== -1 && p.implies[id] !== UNKNOWN, at + ".implies." + id, '"' + p.implies[id] + '" is not one of its answers');
        });
      }
      if (p.capture != null) {
        need(isObj(p.capture) && model.termIds.indexOf(p.capture.term) !== -1, at + ".capture.term", "must name a term");
        var target = model.defs[p.capture.term];
        need(target.type === "number" || target.type === "money", at + ".capture.term", "must be a number or money term");
      }
      return { def: p, re: re };
    });
  }

  function checkRest(model) {
    var data = model.data;
    need(isObj(data.ratings), "ratings", "must be an object");
    SEVERITY.forEach(function (r) {
      need(isObj(data.ratings[r]), "ratings." + r, "must be an object");
      needText(data.ratings[r], "label", "ratings." + r);
    });
    need(isObj(data.words), "words", "must be an object");
    WORDS.forEach(function (w) { needText(data.words, w, "words"); });
    listOf(data.glossary).forEach(function (g, i) {
      need(isObj(g), "glossary[" + i + "]", "must be an object");
      needText(g, "term", "glossary[" + i + "]");
      needText(g, "plain", "glossary[" + i + "]");
      checkCites(model, g.cite, "glossary[" + i + "].cite");
    });
    var seen = Object.create(null);
    listOf(data.examples).forEach(function (x, i) {
      var at = "examples[" + i + "]";
      need(isObj(x), at, "must be an object");
      needId(x.id, at + ".id");
      need(!(x.id in seen), at, "repeats an id");
      seen[x.id] = true;
      needText(x, "label", at);
      need(isObj(x.answers), at + ".answers", "must be an object");
    });
  }

  function build(data) {
    need(isObj(data), "the file", "must be an object");
    need(isObj(data.citations), "citations", "must be an object");
    Object.keys(data.citations).forEach(function (id) {
      var c = data.citations[id], at = "citations." + id;
      need(isObj(c), at, "must be an object");
      needText(c, "label", at);
      need(isStr(c.url) && /^https:\/\//.test(c.url), at + ".url", "must be an https address");
    });
    var model = { data: data, defs: Object.create(null), order: [], termIds: [], isProfile: Object.create(null), patterns: [] };
    checkProfile(model);
    checkTerms(model);
    checkOrder(model);
    checkChecks(model);
    checkScenarios(model);
    checkReader(model);
    checkRest(model);
    return model;
  }

  // ---------- Answers ----------

  // The value a condition or a fill-in sees. "x.amount" is a sublimit, "x.cover" is what a coverage
  // term can pay at most: the policy limit when it is covered in full, its cap, or zero.
  function valueOf(model, a, q) {
    var m = SUFFIX.exec(q);
    if (!m) return own(a, q) ? a[q] : undefined;
    var state = own(a, m[1]) ? a[m[1]] : undefined;
    var amount = own(a, m[1] + ".amount") ? a[m[1] + ".amount"] : undefined;
    if (m[2] === "amount") return state === "sublimit" ? amount : undefined;
    if (state === "none") return 0;
    if (state === "sublimit") return amount;
    if (state === "full") return valueOf(model, a, model.data.roles.limit);
    return undefined;
  }

  function compare(op, left, right) {
    return op === "lt" ? left < right : op === "lte" ? left <= right : op === "gt" ? left > right : left >= right;
  }

  function test(model, a, c) {
    if (own(c, "all")) return c.all.every(function (sub) { return test(model, a, sub); });
    if (own(c, "any")) return c.any.some(function (sub) { return test(model, a, sub); });
    if (own(c, "not")) return !test(model, a, c.not);
    var value = valueOf(model, a, c.q);
    if (own(c, "is") && value !== c.is) return false;
    if (own(c, "in") && c["in"].indexOf(value) === -1) return false;
    return NUMERIC_OPS.every(function (op) {
      if (!own(c, op)) return true;
      if (!isNum(value)) return false;
      var right = c[op];
      if (isObj(right)) {
        var base = valueOf(model, a, right.of);
        if (!isNum(base)) return false;
        right = base * right.pct / 100;
      }
      return compare(op, value, right);
    });
  }

  function cleanNumber(def, v) {
    var max = isNum(def.max) ? def.max : MAX_NUMBER;
    return isNum(v) && v >= 0 && v <= max ? v : undefined;
  }

  // Keep an answer only if it is one the question can hold.
  function cleanAnswer(model, def, v) {
    if (isStr(v)) return valuesOf(model, def).indexOf(v) !== -1 ? v : undefined;
    return def.type === "money" || def.type === "number" ? cleanNumber(def, v) : undefined;
  }

  // Walk the questions in order. A hidden question loses its answer, and anything unreadable is dropped.
  function settle(model, raw) {
    var a = {}, visible = {};
    raw = isObj(raw) ? raw : {};
    model.order.forEach(function (id) {
      var def = model.defs[id];
      if (def.showIf != null && !test(model, a, def.showIf)) return;
      visible[id] = true;
      var v = own(raw, id) ? cleanAnswer(model, def, raw[id]) : undefined;
      if (v === undefined) return;
      a[id] = v;
      if (def.type === "coverage" && v === "sublimit") {
        var amount = own(raw, id + ".amount") ? cleanNumber(def, raw[id + ".amount"]) : undefined;
        if (amount !== undefined) a[id + ".amount"] = amount;
      }
    });
    return { answers: a, visible: visible };
  }

  // ---------- Words ----------

  function unitText(def, n) {
    if (def.unit === "%") return grouped(n) + "%";
    return grouped(n) + " " + (n === 1 && isStr(def.unitOne) ? def.unitOne : def.unit);
  }

  // An answer as a person would say it. Empty when there is no answer.
  function describe(model, a, id) {
    var def = model.defs[id], words = model.data.words, v = own(a, id) ? a[id] : undefined;
    if (!def || v === undefined) return "";
    if (v === UNKNOWN) return words.unknown;
    if (def.type === "money") return money(v);
    if (def.type === "number") return unitText(def, v);
    if (def.type === "coverage") {
      if (v === "full") return words.full;
      if (v === "none") return words.none;
      return isNum(a[id + ".amount"]) ? words.sublimit.replace("{amount}", money(a[id + ".amount"])) : words.sublimitOpen;
    }
    var opt = def.options.filter(function (o) { return o.id === v; })[0];
    return opt ? (opt.short || opt.label) : "";
  }

  // Swap each {fill-in} for the answer it names.
  function fill(model, a, text) {
    if (!isStr(text)) return text;
    return text.replace(FILL_IN, function (whole, q) {
      var m = SUFFIX.exec(q);
      // A cap with no amount entered yet is a normal state, so it gets its own words.
      if (m) { var n = valueOf(model, a, q); return isNum(n) ? money(n) : model.data.words[m[2] === "amount" ? "noAmount" : "blank"]; }
      return describe(model, a, q) || model.data.words.blank;
    });
  }

  // ---------- Evaluate ----------

  function makeFinding(model, a, term, from, kind, id) {
    return {
      id: id, term: term.id, section: term.section, kind: kind, rating: from.rating,
      title: from.title || term.name,
      text: fill(model, a, from.finding),
      ask: from.ask ? fill(model, a, from.ask) : null,
      cite: listOf(from.cite != null ? from.cite : term.cite)
    };
  }

  // What the answer to one term says on its own, before any cross-check.
  function ownFinding(model, a, term) {
    var v = a[term.id], rules = listOf(term.rules);
    if (v === UNKNOWN) {
      return {
        id: term.id + ":unknown", term: term.id, section: term.section, kind: "unknown", rating: "unknown",
        title: term.name, text: fill(model, a, (term.unknown && term.unknown.finding) || model.data.words.findOut),
        ask: fill(model, a, (term.unknown && term.unknown.ask) || term.text), cite: listOf(term.cite)
      };
    }
    for (var i = 0; i < rules.length; i++) {
      if (test(model, a, rules[i].when)) return makeFinding(model, a, term, rules[i], "rule", term.id + ":rule" + i);
    }
    if (term.type === "choice") {
      var opt = term.options.filter(function (o) { return o.id === v; })[0];
      return makeFinding(model, a, term, opt, "option", term.id + ":" + v);
    }
    if (term.type === "coverage") return makeFinding(model, a, term, term.states[v], "state", term.id + ":" + v);
    return null;
  }

  function evaluate(model, raw) {
    var run = settle(model, raw), a = run.answers, data = model.data;
    var terms = {}, findings = [], counts = {}, order = {};
    COUNTED.forEach(function (k) { counts[k] = 0; });
    var progress = { answered: 0, total: 0, coreAnswered: 0, coreTotal: 0 };

    model.termIds.forEach(function (id, i) {
      var term = model.defs[id];
      order[id] = i;
      if (!run.visible[id]) { terms[id] = { visible: false, answered: false, rating: null, text: "", findings: [] }; return; }
      var answered = own(a, id), mine = [];
      if (answered) { var f = ownFinding(model, a, term); if (f) mine.push(f); }
      terms[id] = { visible: true, answered: answered, rating: null, text: describe(model, a, id), findings: mine };
      progress.total++; if (answered) progress.answered++;
      if (term.core) { progress.coreTotal++; if (answered) progress.coreAnswered++; }
    });

    data.checks.forEach(function (c) {
      var term = model.defs[c.term];
      if (!run.visible[c.term] || !test(model, a, c.when)) return;
      terms[c.term].findings.push(makeFinding(model, a, term, c, "check", c.id));
    });

    model.termIds.forEach(function (id) {
      var t = terms[id];
      if (!t.visible) return;
      t.rating = t.findings.reduce(function (acc, f) { return acc ? worse(acc, f.rating) : f.rating; }, null);
      if (!t.rating) t.rating = t.answered ? "noted" : "unanswered";
      counts[t.rating]++;
      t.findings = stableSort(t.findings, function (f) { return SEVERITY.indexOf(f.rating); });
      findings = findings.concat(t.findings);
    });
    findings = stableSort(findings, function (f) { return SEVERITY.indexOf(f.rating) * 1000 + order[f.term]; });

    var asked = Object.create(null), asks = [];
    findings.forEach(function (f) {
      if (!f.ask || f.rating === "ok" || f.rating === "strong" || asked[f.ask]) return;
      asked[f.ask] = true;
      asks.push({ term: f.term, section: f.section, rating: f.rating, text: f.ask });
    });

    return { answers: a, visible: run.visible, terms: terms, findings: findings, counts: counts, asks: asks, progress: progress };
  }

  // ---------- Stress test ----------

  function factorValue(model, a, inputs, f) {
    if (isNum(f)) return f;
    var v = own(f, "input") ? inputs[f.input] : valueOf(model, a, f.answer);
    if (!isNum(v)) return null;
    if (f.pct) v = v / 100;
    if (isNum(f.per)) v = v / f.per;
    return v;
  }

  // One line of a scenario before the retention and the caps: what it costs, how much of that falls
  // outside the restoration period or inside the waiting period, and how the policy treats the rest.
  function measureLine(model, a, inputs, line, flags) {
    var out = { id: line.id, label: line.label, note: line.note || null, cover: line.cover || null, state: null, loss: null,
      daysCut: 0, waitCut: 0, waitCredit: 0, retentionCut: 0, coinsuranceCut: 0, capCut: 0, low: 0, high: 0, missing: [] };
    var work = { out: out, eligible: 0, credits: false, keep: 1, cap: null };
    var loss = 1;
    line.loss.forEach(function (f) {
      var v = factorValue(model, a, inputs, f);
      if (v === null) { if (isObj(f) && f.answer) out.missing.push(SUFFIX.test(f.answer) ? SUFFIX.exec(f.answer)[1] : f.answer); loss = null; }
      else if (loss !== null) loss *= v;
    });
    if (loss === null) return work;
    out.loss = loss;

    // A loss that runs for a number of days is spread evenly over them. The policy counts the days
    // inside its restoration period, less the hours of the waiting period.
    var eligible = loss;
    if (line.wait || line.limitDays) {
      var days = inputs[line.days], perDay = days > 0 ? loss / days : 0, paidDays = days;
      if (line.limitDays && isNum(a[line.limitDays])) {
        paidDays = Math.min(days, a[line.limitDays]);
        out.daysCut = perDay * (days - paidDays);
      }
      if (line.wait) {
        var hours = a[line.wait];
        if (!isNum(hours)) { hours = 0; flags.waitMissing = true; }
        // Some policies pay from the first hour once the outage outlasts the waiting period.
        var back = line.fromStart != null && test(model, a, line.fromStart) && days * 24 > hours;
        if (!back) {
          out.waitCut = perDay * Math.min(paidDays, hours / 24);
          // Other policies never pay those hours, yet count the loss in them toward the retention.
          work.credits = line.creditWait != null && test(model, a, line.creditWait);
        }
      }
      eligible = days > 0 ? Math.max(0, loss - out.daysCut - out.waitCut) : 0;
      if (!(days > 0)) out.waitCut = loss;
    }
    work.eligible = eligible;
    if (!line.cover) { out.state = "uninsured"; return work; }

    var state = own(a, line.cover) ? a[line.cover] : undefined, cap = a[line.cover + ".amount"];
    if (state === "sublimit") { if (isNum(cap)) work.cap = cap; else state = "sublimitOpen"; }
    else if (state !== "none" && state !== "full") state = UNKNOWN;
    out.state = state;
    if (line.coinsurance && isNum(a[line.coinsurance])) work.keep = Math.max(0, 1 - a[line.coinsurance] / 100);
    return work;
  }

  // A policy pays covered loss above the retention, up to each cap. Lines are listed in the order
  // the costs arrive, so the retention comes off the first covered costs. Coinsurance then leaves the
  // insured a share of what remains, and the cap applies last, shared by every line under the same
  // coverage. With sure set, only coverage the reader has confirmed counts. Without it, every open
  // question gets the benefit of the doubt.
  function payLines(work, retention, sure) {
    var counts = function (w) {
      var st = w.out.state;
      return st === "full" || st === "sublimit" || (!sure && (st === UNKNOWN || st === "sublimitOpen"));
    };
    var credit = 0;
    work.forEach(function (w) { if (w.credits && counts(w)) credit += w.out.waitCut; });
    credit = Math.min(credit, retention);
    var left = retention - credit, total = 0, room = Object.create(null);
    var rows = work.map(function (w) {
      if (!counts(w)) return { pays: 0, retention: 0, coinsurance: 0, cap: 0, credit: 0 };
      var r = Math.min(left, w.eligible);
      left -= r;
      var net = w.eligible - r, shared = net * w.keep, pays = shared;
      // Two lines paid under the same coverage draw on the same cap.
      if (w.cap !== null) {
        if (!(w.out.cover in room)) room[w.out.cover] = w.cap;
        pays = Math.min(shared, room[w.out.cover]);
        room[w.out.cover] -= pays;
      }
      total += pays;
      return { pays: pays, retention: r, coinsurance: net - shared, cap: shared - pays, credit: w.credits ? w.out.waitCut : 0 };
    });
    return { rows: rows, total: total, credit: credit, retention: retention - credit - left };
  }

  function runScenario(model, a, s, overrides) {
    var inputs = {}, flags = { waitMissing: false, retentionMissing: false, limitMissing: false };
    var shown = s.inputs.map(function (inp) {
      var v = own(overrides, inp.id) && isNum(overrides[inp.id]) && overrides[inp.id] >= 0 && overrides[inp.id] <= MAX_NUMBER ? overrides[inp.id] : inp.value;
      if (isNum(inp.max)) v = Math.min(v, inp.max);
      inputs[inp.id] = v;
      return { id: inp.id, label: inp.label, unit: inp.unit, value: v, standard: inp.value, max: isNum(inp.max) ? inp.max : null, help: inp.help || null, cite: listOf(inp.cite) };
    });
    var work = s.lines
      .filter(function (line) { return line.when == null || test(model, a, line.when); })
      .map(function (line) { return measureLine(model, a, inputs, line, flags); });
    var lines = work.map(function (w) { return w.out; });
    var missing = [];
    lines.forEach(function (l) { l.missing.forEach(function (id) { if (missing.indexOf(id) === -1) missing.push(id); }); });

    var out = { id: s.id, title: s.title, plain: s.plain, note: s.note || null, cite: listOf(s.cite),
      inputs: shown, lines: lines, needs: missing, ready: missing.length === 0, flags: flags, cap: null, total: null };
    if (!out.ready) return out;

    var retention = a[model.data.roles.retention], limit = a[model.data.roles.limit];
    if (!isNum(retention)) { retention = 0; flags.retentionMissing = true; }
    var sure = payLines(work, retention, true), hope = payLines(work, retention, false);
    var loss = 0;
    lines.forEach(function (l, i) {
      var open = l.state === UNKNOWN || l.state === "sublimitOpen", from = (open ? hope : sure).rows[i];
      loss += l.loss;
      l.low = sure.rows[i].pays; l.high = hope.rows[i].pays;
      l.retentionCut = from.retention; l.coinsuranceCut = from.coinsurance; l.capCut = from.cap; l.waitCredit = from.credit;
    });
    var low = sure.total, high = hope.total;
    // Some policies put one cap on everything a kind of event costs, across every coverage.
    if (s.cap) {
      var state = own(a, s.cap) ? a[s.cap] : undefined, amount = a[s.cap + ".amount"], cut = 0;
      if (state === "none") { cut = high; low = high = 0; }
      else if (state === "sublimit" && isNum(amount)) { cut = Math.max(0, high - amount); low = Math.min(low, amount); high = Math.min(high, amount); }
      else if (state !== "full") { low = 0; state = state === "sublimit" ? "sublimitOpen" : UNKNOWN; }
      out.cap = { term: s.cap, label: s.capLabel, state: state, amount: state === "sublimit" ? amount : null, cut: cut };
    }
    var limitCut = 0;
    if (isNum(limit)) { limitCut = Math.max(0, high - limit); low = Math.min(low, limit); high = Math.min(high, limit); }
    else flags.limitMissing = true;
    out.total = { loss: loss, paidLow: low, paidHigh: high, youLow: loss - high, youHigh: loss - low,
      retention: hope.retention, waitCredit: hope.credit, limitCut: limitCut, certain: low === high };
    return out;
  }

  // Walk every scenario that fits this business through the policy. overrides[scenarioId][inputId]
  // replaces a standard assumption with the reader's own number.
  function stress(model, raw, overrides) {
    var a = settle(model, raw).answers;
    overrides = isObj(overrides) ? overrides : {};
    return model.data.scenarios
      .filter(function (s) { return s.showIf == null || test(model, a, s.showIf); })
      .map(function (s) { return runScenario(model, a, s, own(overrides, s.id) && isObj(overrides[s.id]) ? overrides[s.id] : {}); });
  }

  // ---------- Read policy wording ----------

  // Policy text arrives from PDFs and word processors, so fold the look-alike characters first.
  function normalize(text) {
    return String(text == null ? "" : text).slice(0, MAX_READ)
      .replace(/[‘’‛′]/g, "'").replace(/[“”‟″]/g, '"')
      .replace(/[‐-―−]/g, "-").replace(/­/g, "")
      .replace(/-\s*\n\s*(?=[a-z])/g, "-").replace(/\s+/g, " ").trim();
  }

  function snippet(text, start, end) {
    var from = Math.max(0, start - SNIPPET_PAD), to = Math.min(text.length, end + SNIPPET_PAD);
    if (from > 0) { var sp = text.indexOf(" ", from); if (sp !== -1 && sp < start) from = sp + 1; }
    if (to < text.length) { var back = text.lastIndexOf(" ", to); if (back > end) to = back; }
    return { before: text.slice(from, start), match: text.slice(start, end), after: text.slice(end, to), cutStart: from > 0, cutEnd: to < text.length };
  }

  function read(model, text) {
    var raw = String(text == null ? "" : text), src = normalize(raw);
    var hits = [], votes = Object.create(null), missing = [];
    model.patterns.forEach(function (p) {
      var re = p.re, def = p.def, m, count = 0, snippets = [], captured = null;
      re.lastIndex = 0;
      while (count < MAX_MATCHES && (m = re.exec(src))) {
        if (m[0] === "") { re.lastIndex++; continue; }
        count++;
        if (snippets.length < MAX_SNIPPETS) snippets.push(snippet(src, m.index, m.index + m[0].length));
        if (def.capture && captured === null && m[1] != null) {
          var n = parseAmount(String(m[1]));
          if (n !== null && cleanNumber(model.defs[def.capture.term], n) !== undefined) captured = n;
        }
      }
      if (!count) { if (def.missing) missing.push({ id: def.id, term: def.term || null, label: def.label, text: def.missing }); return; }
      hits.push({ id: def.id, term: def.term || null, label: def.label, meaning: def.meaning, tone: def.tone,
        count: count, snippets: snippets, value: captured, cite: listOf(def.cite) });
      var cast = function (term, value) {
        if (!votes[term]) votes[term] = [];
        if (votes[term].indexOf(value) === -1) votes[term].push(value);
      };
      if (def.implies) Object.keys(def.implies).forEach(function (term) { cast(term, def.implies[term]); });
      if (def.capture && captured !== null) cast(def.capture.term, captured);
    });
    // One reading per term carries over. Two different readings of the same term cancel out.
    var implied = {}, conflicts = [];
    model.termIds.forEach(function (id) {
      if (!votes[id]) return;
      if (votes[id].length === 1) implied[id] = votes[id][0]; else conflicts.push(id);
    });
    var whole = src.length >= (model.data.reader.fullTextMin || 20000);
    return { chars: src.length, truncated: raw.length > MAX_READ, whole: whole, hits: hits,
      implied: implied, conflicts: conflicts, missing: whole ? missing : [] };
  }

  // ---------- Side by side ----------

  // quotes: [{ name, answers }]. One row per term that any quote can see.
  function compareQuotes(model, quotes) {
    var runs = listOf(quotes).filter(isObj).slice(0, MAX_QUOTES).map(function (q) {
      return { name: isStr(q.name) ? q.name : "", result: evaluate(model, q.answers) };
    });
    var rows = [];
    model.termIds.forEach(function (id) {
      var term = model.defs[id];
      var cells = runs.map(function (r) {
        var t = r.result.terms[id];
        return { text: t.text, rating: t.visible ? t.rating : null };
      });
      if (!cells.some(function (c) { return c.rating !== null; })) return;
      var first = cells[0] ? cells[0].text : "";
      rows.push({ id: id, name: term.name, section: term.section, cells: cells,
        differs: cells.some(function (c) { return c.text !== first; }) });
    });
    return { columns: runs.map(function (r) { return { name: r.name, counts: r.result.counts }; }), rows: rows };
  }

  // ---------- Public face ----------

  function create(data) {
    var model = build(data);
    return {
      data: data,
      RATINGS: RATINGS.slice(), SEVERITY: SEVERITY.slice(), STATES: STATES.slice(), UNKNOWN: UNKNOWN,
      settle: function (raw) { return settle(model, raw); },
      evaluate: function (raw) { return evaluate(model, raw); },
      stress: function (raw, overrides) { return stress(model, raw, overrides); },
      read: function (text) { return read(model, text); },
      compare: function (quotes) { return compareQuotes(model, quotes); },
      describe: function (raw, id) { return describe(model, settle(model, raw).answers, id); },
      test: function (raw, condition) { return test(model, settle(model, raw).answers, condition); }
    };
  }

  return { create: create, money: money, grouped: grouped, parseAmount: parseAmount };
});

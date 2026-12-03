/*
 * Control Stack engine.
 *
 * Takes the content file (control-stack.json) and a person's answers about one piece of
 * information, and works out which control regimes sit on it and what follows from that:
 * markings, handling rules, sharing rules and next steps. It also reads pasted markings back.
 *
 * Pure functions only. No DOM, no network, no clock. All wording and all law live in the JSON.
 *
 *   Browser:  window.ControlStack.create(data)
 *   Node:     require("./control-stack.js").create(data)
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) { module.exports = factory(); }
  else { root.ControlStack = factory(); }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var LAYER_IDS = ["itar", "ear", "cui", "proprietary"];
  var SET_STATUSES = ["applies", "check", "open", "clear"];      // "pending" means no verdict set the layer
  var MARKING_STATUSES = ["required", "conditional", "practice"];
  var SLOTS = ["banner", "block", "notice", "legend", "footer"];  // order of markings and of the copy block
  var LIGHTS = ["ok", "conditions", "stop"];                      // best to worst
  var QUESTION_TYPES = ["single", "multi", "text"];
  var BUILT_IN = {                                                // fill-ins the engine supplies, with their prompts
    banner: "CUI BANNER", cuiCategories: "CUI CATEGORIES", cuiDissem: "LIMITED DISSEMINATION CONTROLS", today: "DATE"
  };
  var FIELD_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;
  var FILL_IN = /\{([A-Za-z][A-Za-z0-9_-]*)\}/g;
  var BANNER_LINE = /^(?:CUI|CONTROLLED)\s*((?:\/\/.*)?)$/i;
  var MAX_TEXT = 200;       // default cap on a text answer
  var MAX_DECODE = 20000;   // decode() reads at most this many characters
  var MAX_TOKENS = 50;      // and reports at most this many banner lines or unknown tokens

  // ---------- Small helpers ----------

  function own(obj, key) { return obj != null && Object.prototype.hasOwnProperty.call(obj, key); }
  function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
  function isStr(v) { return typeof v === "string"; }
  function listOf(v) { return Array.isArray(v) ? v : []; }
  function idsOf(list) { return list.map(function (item) { return item.id; }); }
  function answerList(answers, id) { return own(answers, id) ? listOf(answers[id]) : []; }

  // Sort ascending by score. Ties keep the order they arrived in.
  function stableSort(list, score) {
    return list
      .map(function (item, i) { return { item: item, i: i, s: score(item) }; })
      .sort(function (a, b) { return a.s - b.s || a.i - b.i; })
      .map(function (x) { return x.item; });
  }

  // ---------- Validation (runs once, inside create) ----------

  // Throw a clear error that names the part of the data at fault.
  function need(ok, path, problem) {
    if (!ok) throw new Error("ControlStack data: " + path + " " + problem);
  }

  // Read the id of one entry. "__proto__" is refused because ids become object keys.
  function idOf(item, path) {
    need(isObj(item), path, "must be an object");
    need(isStr(item.id) && item.id !== "" && item.id !== "__proto__", path + ".id", "must be a non-empty string");
    return item.id;
  }

  // Index a list of { id } entries by id. A repeated id is an error.
  function indexList(list, path) {
    need(Array.isArray(list), path, "must be an array");
    var map = Object.create(null);
    list.forEach(function (item, i) {
      var id = idOf(item, path + "[" + i + "]");
      need(!(id in map), path + "[" + i + "].id", 'repeats "' + id + '"');
      map[id] = item;
    });
    return map;
  }

  // Walk an object-keyed catalogue (markings, handling rules, actions).
  function eachEntry(map, path, each) {
    need(isObj(map), path, "must be an object");
    Object.keys(map).forEach(function (id) {
      need(isObj(map[id]), path + "." + id, "must be an object");
      each(map[id], path + "." + id);
    });
  }

  // Check that a condition has one of the forms the engine understands.
  function checkCondition(c, path) {
    if (c === true || c === false) return;
    need(isObj(c), path, "must be a condition object, true or false");
    if (own(c, "all") || own(c, "any")) {
      var list = own(c, "all") ? c.all : c.any;
      need(Array.isArray(list), path, "needs a list under all or any");
      list.forEach(function (x, i) { checkCondition(x, path + "[" + i + "]"); });
    } else if (own(c, "not")) {
      checkCondition(c.not, path + ".not");
    } else if (own(c, "stage")) {
      need(isStr(c.stage) && (isStr(c.is) || Array.isArray(c["in"])), path, "is a stage test and needs is or in");
    } else {
      need(isStr(c.q), path, "is not a condition form the engine knows");
      need(isStr(c.is) || Array.isArray(c["in"]) || isStr(c.has) || Array.isArray(c.hasAny) ||
        typeof c.answered === "boolean", path, "needs one of is, in, has, hasAny, answered");
    }
  }

  function checkQuestions(data, model) {
    var passes = indexList(data.passes, "passes");
    model.questions = indexList(data.questions, "questions");
    data.questions.forEach(function (q, i) {
      var path = "questions[" + i + "] (" + q.id + ")";
      need(QUESTION_TYPES.indexOf(q.type) !== -1, path + ".type", "must be single, multi or text");
      need(isStr(q.pass) && q.pass in passes, path + ".pass", "names a pass that does not exist");
      if (q.showIf != null) checkCondition(q.showIf, path + ".showIf");
      if (q.type === "text") checkTextQuestion(q, path, model);
      else need(Object.keys(indexList(q.options, path + ".options")).length > 0, path + ".options", "must not be empty");
    });
  }

  // A text question feeds one fill-in name. Record the name and its bracketed prompt.
  function checkTextQuestion(q, path, model) {
    var field = own(q, "field") ? q.field : q.id;
    need(isStr(field) && FIELD_NAME.test(field), path + ".field", "must be a plain name usable as {name}");
    need(!(field in model.prompts), path + ".field", 'repeats the fill-in name "' + field + '"');
    need(!own(q, "maxLength") || (Number.isInteger(q.maxLength) && q.maxLength > 0),
      path + ".maxLength", "must be a positive whole number");
    model.prompts[field] = String(q.placeholderLabel || field).toUpperCase();
    model.fields[q.id] = field;
  }

  function checkStages(data) {
    var seen = Object.create(null);
    indexList(data.stages, "stages");
    data.stages.forEach(function (stage, i) {
      need(Array.isArray(stage.verdicts), "stages[" + i + "].verdicts", "must be an array");
      stage.verdicts.forEach(function (v, j) {
        var path = "stages[" + i + "].verdicts[" + j + "]";
        var id = idOf(v, path);
        need(!(id in seen), path + ".id", 'repeats "' + id + '"');
        seen[id] = true;
        need(own(v, "when"), path + " (" + id + ")", "needs a when condition");
        checkCondition(v.when, path + ".when");
        checkVerdictParts(v, path + " (" + id + ")");
      });
    });
  }

  // The lists a verdict carries: layer states, basis, and references to markings, handling and actions.
  function checkVerdictParts(v, path) {
    ["sets", "basis", "markings", "handling", "actions"].forEach(function (key) {
      need(!own(v, key) || Array.isArray(v[key]), path + "." + key, "must be an array");
    });
    listOf(v.sets).forEach(function (set, k) {
      var p = path + ".sets[" + k + "]";
      need(isObj(set) && LAYER_IDS.indexOf(set.layer) !== -1, p + ".layer", "must be one of " + LAYER_IDS.join(", "));
      need(SET_STATUSES.indexOf(set.status) !== -1, p + ".status", "must be one of " + SET_STATUSES.join(", "));
    });
    ["markings", "handling", "actions"].forEach(function (key) {
      listOf(v[key]).forEach(function (ref, k) {
        var p = path + "." + key + "[" + k + "]";
        need(isStr(ref) || (isObj(ref) && isStr(ref.id)), p, "must be an id or { id, when }");
        if (isObj(ref) && ref.when != null) checkCondition(ref.when, p + ".when");
      });
    });
  }

  function checkCui(data, model) {
    var cui = data.cui;
    need(isObj(cui), "cui", "must be an object");
    model.categories = indexList(cui.categories, "cui.categories");
    model.controls = indexList(cui.dissemination, "cui.dissemination");
    cui.categories.forEach(function (c, i) {
      if (own(c, "autoWhen")) checkCondition(c.autoWhen, "cui.categories[" + i + "].autoWhen");
    });
    ["categoryQuestion", "disseminationQuestion"].forEach(function (key) {
      var q = isStr(cui[key]) ? model.questions[cui[key]] : null;
      need(q && q.type === "multi", "cui." + key, "must name a multi question");
    });
  }

  function checkCatalogues(data) {
    eachEntry(data.markings, "markings", function (m, path) {
      need(isStr(m.text), path + ".text", "must be a string");
      need(SLOTS.indexOf(m.slot) !== -1, path + ".slot", "must be one of " + SLOTS.join(", "));
      need(MARKING_STATUSES.indexOf(m.status) !== -1, path + ".status", "must be one of " + MARKING_STATUSES.join(", "));
    });
    need(isObj(data.handling), "handling", "must be an object");
    var dimensions = indexList(data.handling.dimensions, "handling.dimensions");
    eachEntry(data.handling.rules, "handling.rules", function (r, path) {
      need(isStr(r.text), path + ".text", "must be a string");
      need(isStr(r.dimension) && r.dimension in dimensions, path + ".dimension", "names a dimension that does not exist");
      need(typeof r.rank === "number" && isFinite(r.rank), path + ".rank", "must be a number");
    });
    eachEntry(data.actions, "actions", function (a, path) {
      need(isStr(a.text), path + ".text", "must be a string");
    });
  }

  function checkSharing(data) {
    need(isObj(data.sharing), "sharing", "must be an object");
    var recipients = indexList(data.sharing.recipients, "sharing.recipients");
    need(Array.isArray(data.sharing.rules), "sharing.rules", "must be an array");
    data.sharing.rules.forEach(function (r, i) {
      var path = "sharing.rules[" + i + "]";
      need(isObj(r) && isStr(r.recipient) && r.recipient in recipients, path + ".recipient",
        "names a recipient that does not exist");
      need(LIGHTS.indexOf(r.light) !== -1, path + ".light", "must be one of " + LIGHTS.join(", "));
      need(own(r, "when"), path, "needs a when condition");
      checkCondition(r.when, path + ".when");
    });
  }

  // Compile the decoder regexes once. A bad pattern is reported by its id.
  function compilePatterns(data) {
    need(isObj(data.decoder), "decoder", "must be an object");
    indexList(data.decoder.patterns, "decoder.patterns");
    return data.decoder.patterns.map(function (p) {
      var name = 'decoder pattern "' + p.id + '"';
      need(isStr(p.re) && p.re !== "", name, "needs a regex source in re");
      try {
        return { def: p, re: new RegExp(p.re, isStr(p.flags) ? p.flags.replace(/[gy]/g, "") : "") };
      } catch (e) {
        throw new Error("ControlStack data: " + name + " does not compile: " + e.message);
      }
    });
  }

  // Validate the data file and build the lookups the engine needs.
  function build(data) {
    need(isObj(data), "the data", "must be an object");
    var layers = listOf(data.layers).map(function (l) { return isObj(l) ? l.id : null; });
    need(layers.join(",") === LAYER_IDS.join(","), "layers", "must be exactly " + LAYER_IDS.join(", ") + " in that order");
    need(isObj(data.citations), "citations", "must be an object");
    var model = { data: data, prompts: Object.create(null), fields: Object.create(null) };
    Object.keys(BUILT_IN).forEach(function (name) { model.prompts[name] = BUILT_IN[name]; });
    checkQuestions(data, model);
    checkStages(data);
    checkCui(data, model);
    checkCatalogues(data);
    checkSharing(data);
    model.patterns = compilePatterns(data);
    return model;
  }

  // ---------- Conditions ----------

  // Does a single (string) value satisfy the is / in part of a condition?
  function matchValue(c, value) {
    if (!isStr(value)) return false;
    if (isStr(c.is)) return value === c.is;
    return Array.isArray(c["in"]) && c["in"].indexOf(value) !== -1;
  }

  // An empty list or blank text counts as no answer.
  function hasAnswer(value) {
    return isStr(value) ? value.trim() !== "" : Array.isArray(value) && value.length > 0;
  }

  // Test one question's answer against is, in, has, hasAny or answered.
  function testAnswer(c, value) {
    if (typeof c.answered === "boolean") return hasAnswer(value) === c.answered;
    if (isStr(c.has) || Array.isArray(c.hasAny)) {
      var wanted = isStr(c.has) ? [c.has] : c.hasAny;
      return Array.isArray(value) && wanted.some(function (opt) { return value.indexOf(opt) !== -1; });
    }
    return matchValue(c, value);
  }

  // Evaluate a condition against ctx = { answers, stages }.
  // An absent condition (undefined or null) means "always". Anything malformed is false.
  function test(c, ctx) {
    if (c === undefined || c === null) return true;
    if (c === true || c === false) return c;
    if (!isObj(c)) return false;
    ctx = isObj(ctx) ? ctx : {};
    if (Array.isArray(c.all)) return c.all.every(function (x) { return test(x, ctx); });
    if (Array.isArray(c.any)) return c.any.some(function (x) { return test(x, ctx); });
    if (own(c, "not")) return !test(c.not, ctx);
    if (isStr(c.stage)) return matchValue(c, own(ctx.stages, c.stage) ? ctx.stages[c.stage] : null);
    if (isStr(c.q)) return testAnswer(c, own(ctx.answers, c.q) ? ctx.answers[c.q] : undefined);
    return false;
  }

  // ---------- Sanitising and stages ----------

  // Tidy a text answer: one line, trimmed, cut to length. Returns undefined when nothing is left.
  function cleanText(value, maxLength) {
    if (!isStr(value)) return undefined;
    var max = maxLength > 0 ? maxLength : MAX_TEXT;
    var text = value.slice(0, max + 1000).replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, max).trim();
    return text === "" ? undefined : text;
  }

  // Check the shape of one answer. Returns the cleaned value, or undefined to drop it.
  function cleanAnswer(question, value) {
    if (question.type === "text") return cleanText(value, question.maxLength);
    var known = idsOf(question.options);
    if (question.type === "single") return isStr(value) && known.indexOf(value) !== -1 ? value : undefined;
    if (!Array.isArray(value)) return undefined;
    var picked = known.filter(function (id) { return value.indexOf(id) !== -1; });
    return picked.length ? picked : undefined;
  }

  // Keep well-formed answers to known questions only. Reads own properties, writes a fresh object.
  function shape(model, raw) {
    var out = {};
    if (!isObj(raw)) return out;
    model.data.questions.forEach(function (q) {
      var value = own(raw, q.id) ? cleanAnswer(q, raw[q.id]) : undefined;
      if (value !== undefined) out[q.id] = value;
    });
    return out;
  }

  // Walk the stages in order. The first verdict whose `when` is true wins its stage.
  // A verdict with stop:true ends the walk, so later stages stay null.
  function runStages(model, answers) {
    var run = { answers: answers, stages: {}, matched: [], stop: null };
    model.data.stages.forEach(function (stage) { run.stages[stage.id] = null; });
    model.data.stages.some(function (stage) {
      var verdict = stage.verdicts.filter(function (v) { return test(v.when, run); })[0];
      if (!verdict) return false;
      run.stages[stage.id] = verdict.id;
      run.matched.push(verdict);
      if (verdict.stop === true) run.stop = verdict;
      return run.stop !== null;
    });
    return run;
  }

  // Sanitise: fix the shapes, then drop answers to hidden questions until nothing changes.
  // Answers only ever shrink here, so the loop always ends.
  function settle(model, raw) {
    var answers = shape(model, raw), run, changed = true;
    function dropHidden(q) {
      if (!own(answers, q.id) || test(q.showIf, { answers: answers, stages: run.stages })) return;
      delete answers[q.id];
      changed = true;
    }
    while (changed) {
      changed = false;
      run = runStages(model, answers);
      model.data.questions.forEach(dropHidden);
    }
    return run;
  }

  // The questions to show, in order. After a stop, questions not yet answered are no longer asked.
  function visible(model, run) {
    return model.data.questions.filter(function (q) {
      return test(q.showIf, run) && (run.stop === null || own(run.answers, q.id));
    });
  }

  // ---------- Building the result ----------

  function basisOf(verdict) {
    return listOf(verdict.basis).filter(isObj).map(function (b) { return { text: b.text, cite: b.cite || null }; });
  }

  // One state per layer, in data order. A later stage may overwrite an earlier one. Unset means pending.
  function layerStates(model, matched) {
    var state = Object.create(null);
    matched.forEach(function (v) {
      listOf(v.sets).forEach(function (set) {
        state[set.layer] = {
          status: set.status, verdictId: v.id, title: set.title || v.title || "",
          summary: set.summary || v.summary || "", basis: basisOf(v)
        };
      });
    });
    return model.data.layers.map(function (layer) {
      var s = state[layer.id] || { status: "pending", verdictId: null, title: "", summary: "", basis: [] };
      return { id: layer.id, name: layer.name, status: s.status, verdictId: s.verdictId,
        title: s.title, summary: s.summary, basis: s.basis };
    });
  }

  // Keep the known ids, once each. Specified categories first, then Basic, each group in alphabetical order.
  function bannerCategories(model, ids) {
    var known = listOf(ids).filter(function (id, i, all) {
      return isStr(id) && id in model.categories && all.indexOf(id) === i;
    });
    function group(specified) {
      return known.filter(function (id) { return (model.categories[id].specified === true) === specified; }).sort();
    }
    return group(true).concat(group(false));
  }

  // The CUI banner line: CUI, then //categories (SP- for Specified), then //dissemination controls in data order.
  function bannerLine(model, categoryIds, dissemIds) {
    var cats = bannerCategories(model, categoryIds).map(function (id) {
      return (model.categories[id].specified === true ? "SP-" : "") + id;
    });
    var asked = listOf(dissemIds);
    var controls = idsOf(model.data.cui.dissemination).filter(function (id) { return asked.indexOf(id) !== -1; });
    return ["CUI"].concat(cats.length ? [cats.join("/")] : [], controls.length ? [controls.join("/")] : []).join("//");
  }

  // The CUI picture, or null when no matched verdict says the item is CUI.
  function cuiState(model, run) {
    if (!run.matched.some(function (v) { return v.cui === true; })) return null;
    var cui = model.data.cui;
    var ticked = answerList(run.answers, cui.categoryQuestion);
    var controls = answerList(run.answers, cui.disseminationQuestion);
    var cats = cui.categories.filter(function (c) {
      return ticked.indexOf(c.option) !== -1 || (own(c, "autoWhen") && test(c.autoWhen, run));
    });
    var dissem = cui.dissemination.filter(function (d) { return controls.indexOf(d.option) !== -1; });
    return {
      categories: bannerCategories(model, idsOf(cats)).map(function (id) {
        var c = model.categories[id];
        return { id: c.id, name: c.name, specified: c.specified === true, group: c.group, plain: c.plain,
          url: c.url, cite: c.cite || null, auto: ticked.indexOf(c.option) === -1 };
      }),
      dissemination: dissem.map(function (d) {
        return { id: d.id, label: d.label, meaning: d.meaning, cite: d.cite || null };
      }),
      banner: bannerLine(model, idsOf(cats), idsOf(dissem))
    };
  }

  // The text answers, keyed by the fill-in name each one feeds.
  function fieldValues(model, answers) {
    var out = {};
    model.data.questions.forEach(function (q) {
      if (q.type === "text" && own(answers, q.id)) out[model.fields[q.id]] = answers[q.id];
    });
    return out;
  }

  // Build the {name} replacer for one evaluation. A known name with no value becomes a bracketed prompt.
  // Replacement is a single pass, so a typed answer is never expanded a second time.
  function filler(model, fields, cui, opts) {
    var values = Object.assign({}, fields);
    var today = cleanText(isObj(opts) ? opts.today : undefined, 40);
    if (today) values.today = today;
    if (cui) values.banner = cui.banner;
    if (cui && cui.categories.length) values.cuiCategories = idsOf(cui.categories).join(", ");
    if (cui && cui.dissemination.length) values.cuiDissem = idsOf(cui.dissemination).join(", ");
    return function (text) {
      return String(text == null ? "" : text).replace(FILL_IN, function (whole, name) {
        if (own(values, name)) return values[name];
        return name in model.prompts ? "[" + model.prompts[name] + "]" : whole;
      });
    };
  }

  // Gather the ids the matched verdicts name under `key`, honouring each entry's `when`, without repeats.
  function collect(run, key, catalogue) {
    var ids = [];
    run.matched.forEach(function (v) {
      listOf(v[key]).forEach(function (ref) {
        var id = isObj(ref) ? ref.id : ref;
        if (!isStr(id) || !own(catalogue, id) || ids.indexOf(id) !== -1) return;
        if (!isObj(ref) || test(ref.when, run)) ids.push(id);
      });
    });
    return ids;
  }

  function markingList(model, run, fill) {
    var all = model.data.markings;
    var list = collect(run, "markings", all).map(function (id) {
      var m = all[id];
      return { id: id, layer: m.layer, name: m.name, status: m.status, slot: m.slot, text: fill(m.text),
        placement: m.placement, why: m.why, cite: m.cite || null };
    });
    return stableSort(list, function (m) { return SLOTS.indexOf(m.slot); });
  }

  // Group the rules by dimension. Highest rank first, and that one governs.
  function handlingList(model, run, fill) {
    var all = model.data.handling.rules, ids = collect(run, "handling", all);
    return model.data.handling.dimensions.map(function (d) {
      var mine = ids.filter(function (id) { return all[id].dimension === d.id; }).map(function (id) {
        return { id: id, layer: all[id].layer, rank: all[id].rank, text: fill(all[id].text),
          cite: all[id].cite || null, governs: false };
      });
      mine = stableSort(mine, function (r) { return -r.rank; });
      if (mine.length) mine[0].governs = true;
      return { id: d.id, title: d.title, rules: mine };
    }).filter(function (d) { return d.rules.length > 0; });
  }

  // One entry per recipient. Its light is the worst light of the rules that matched, or "ok" when none did.
  function sharingList(model, run) {
    return model.data.sharing.recipients.map(function (r) {
      var items = model.data.sharing.rules.filter(function (rule) {
        return rule.recipient === r.id && test(rule.when, run);
      }).map(function (rule) {
        return { layer: rule.layer, light: rule.light, text: rule.text, cite: rule.cite || null };
      });
      var worst = items.reduce(function (w, item) { return Math.max(w, LIGHTS.indexOf(item.light)); }, 0);
      return { id: r.id, title: r.title, plain: r.plain, light: LIGHTS[worst], items: items };
    });
  }

  function actionList(model, run, fill) {
    return collect(run, "actions", model.data.actions).map(function (id) {
      return { id: id, text: fill(model.data.actions[id].text), cite: model.data.actions[id].cite || null };
    });
  }

  // One line of reasoning per answered visible question: the answer's label, what it means, its source.
  function reasoningList(shown, answers) {
    return shown.filter(function (q) { return own(answers, q.id); }).map(function (q) {
      var value = answers[q.id];
      var chosen = listOf(q.options).filter(function (o) { return [].concat(value).indexOf(o.id) !== -1; });
      var cites = chosen.map(function (o) { return o.cite; }).concat(q.cite).filter(isStr);
      return {
        questionId: q.id, question: q.text,
        answer: q.type === "text" ? value : chosen.map(function (o) { return o.label; }).join(", "),
        note: chosen.map(function (o) { return o.note; }).filter(isStr).join(" "),
        cite: cites.length ? cites[0] : null
      };
    });
  }

  // Sanitise the answers, walk the stages and assemble the Result.
  function evaluate(model, raw, opts) {
    var run = settle(model, raw), shown = visible(model, run);
    var cui = run.stop ? null : cuiState(model, run);
    var fields = fieldValues(model, run.answers), fill = filler(model, fields, cui, opts);
    var open = shown.filter(function (q) { return q.optional !== true && !own(run.answers, q.id); });
    var markings = markingList(model, run, fill);
    return {
      complete: open.length === 0,
      nextQuestionId: open.length ? open[0].id : null,
      stop: run.stop && { id: run.stop.id, title: run.stop.title, summary: run.stop.summary, basis: basisOf(run.stop) },
      stages: run.stages,
      layers: layerStates(model, run.matched),
      cui: cui,
      markings: markings,
      markingBlock: markings.map(function (m) { return m.text; }).join("\n\n"),
      handling: handlingList(model, run, fill),
      sharing: run.stop ? [] : sharingList(model, run),
      actions: actionList(model, run, fill),
      reasoning: reasoningList(shown, run.answers),
      fields: fields
    };
  }

  // One line for the register and the CSV, for example "ITAR applies, EAR clear, CUI applies, banner CUI//SP-CTI".
  function summary(result) {
    if (!isObj(result)) return "";
    if (isObj(result.stop)) return "Stop: " + String(result.stop.title || result.stop.id || "");
    var parts = listOf(result.layers).filter(isObj).map(function (l) { return l.name + " " + l.status; });
    if (isObj(result.cui) && isStr(result.cui.banner)) parts.push("banner " + result.cui.banner);
    return parts.join(", ");
  }

  // ---------- Reading markings back ----------

  // Find each decoder pattern in the text. One hit per pattern, at its first match.
  function patternHits(model, text) {
    var hits = [];
    model.patterns.forEach(function (p) {
      var m = p.re.exec(text);
      if (!m || m[0] === "") return;
      hits.push({ id: p.def.id, layer: p.def.layer, label: p.def.label, meaning: p.def.meaning,
        cite: p.def.cite || null, match: m[0].slice(0, 200), index: m.index, implies: p.def.implies });
    });
    return hits;
  }

  // Match a banner token to a dissemination control. "REL TO USA, GBR" matches a control with id "REL TO".
  function findControl(model, token) {
    return model.data.cui.dissemination.filter(function (d) {
      var id = d.id.toUpperCase();
      return token === id || token.indexOf(id + " ") === 0;
    })[0];
  }

  // Read one line as a CUI banner. Returns null when the line is not a banner.
  function parseBanner(model, line) {
    var m = BANNER_LINE.exec(line.trim());
    if (!m) return null;
    var found = { categories: [], dissemination: [], unknown: [] };
    m[1].split("/").forEach(function (raw) {
      var token = raw.trim().toUpperCase(), bare = token.replace(/^SP-/, "");
      if (token === "") return;
      var cat = idsOf(model.data.cui.categories).filter(function (id) { return id.toUpperCase() === bare; })[0];
      var control = cat ? null : findControl(model, token);
      var list = cat ? found.categories : control ? found.dissemination : found.unknown;
      var value = cat || (control ? control.id : token.slice(0, 60));
      if (list.indexOf(value) === -1 && list.length < MAX_TOKENS) list.push(value);
    });
    return found;
  }

  // Fold implied answers into `into`. For a single or text question the first writer wins. Lists are joined.
  function mergeImplied(model, into, more) {
    if (!isObj(more)) return;
    model.data.questions.forEach(function (q) {
      if (!own(more, q.id)) return;
      if (q.type === "multi") into[q.id] = answerList(into, q.id).concat(more[q.id]);
      else if (!own(into, q.id)) into[q.id] = more[q.id];
    });
  }

  // The answers one banner implies: the data's bannerImplies plus the categories and controls it names.
  function bannerImplies(model, found) {
    var cui = model.data.cui, named = {}, out = {};
    named[cui.categoryQuestion] = found.categories.map(function (id) { return model.categories[id].option; });
    mergeImplied(model, out, model.data.decoder.bannerImplies);
    mergeImplied(model, out, named);
    named = {};
    named[cui.disseminationQuestion] = found.dissemination.map(function (id) { return model.controls[id].option; });
    mergeImplied(model, out, named);
    return out;
  }

  // Find every distinct CUI banner line in the text.
  function bannerHits(model, text) {
    var hits = [], seen = [], offset = 0;
    text.split("\n").forEach(function (line) {
      var found = parseBanner(model, line), key = line.trim().toUpperCase();
      if (found && seen.indexOf(key) === -1 && hits.length < MAX_TOKENS) {
        seen.push(key);
        hits.push({ id: "cui-banner", layer: "cui", label: model.data.decoder.bannerLabel || "CUI banner",
          meaning: model.data.cui.bannerNote || "", cite: model.data.cui.cite || null,
          match: line.trim().slice(0, 200), index: offset, implies: bannerImplies(model, found),
          banner: bannerLine(model, found.categories, found.dissemination),
          categories: found.categories, dissemination: found.dissemination, unknown: found.unknown });
      }
      offset += line.length + 1;
    });
    return hits;
  }

  // Read pasted marking lines: pattern hits, banner tokens, the answers they imply and the resulting stack.
  // Patterns are merged in data order, then banners, so an earlier pattern outranks a later one.
  // `answers` keeps implied answers to questions that are still hidden, so they apply once the gaps are filled.
  function decode(model, text, opts) {
    var source = isStr(text) ? text.slice(0, MAX_DECODE) : "";
    var hits = patternHits(model, source).concat(bannerHits(model, source));
    var implied = {}, unknown = [];
    hits.forEach(function (hit) {
      mergeImplied(model, implied, hit.implies);
      hit.implies = shape(model, hit.implies);
      listOf(hit.unknown).forEach(function (token) { if (unknown.indexOf(token) === -1) unknown.push(token); });
    });
    var answers = shape(model, implied);
    return {
      hits: stableSort(hits, function (hit) { return hit.index; }),
      unknown: unknown.slice(0, MAX_TOKENS),
      answers: answers,
      result: evaluate(model, answers, opts)
    };
  }

  // ---------- Public API ----------

  // Validate the data and return an engine bound to it. Throws a clear Error when the data is unusable.
  function create(data) {
    var model = build(data);
    return {
      data: data,
      test: test,
      visibleQuestions: function (answers) { return visible(model, settle(model, answers)); },
      sanitize: function (answers) { return settle(model, answers).answers; },
      evaluate: function (answers, opts) { return evaluate(model, answers, opts); },
      banner: function (categoryIds, dissemIds) { return bannerLine(model, categoryIds, dissemIds); },
      decode: function (text, opts) { return decode(model, text, opts); },
      summary: summary
    };
  }

  return { create: create };
});

/*
 * Control Stack engine.
 *
 * Takes the content file (control-stack.json) and a person's answers about one piece of information,
 * and works out which control regimes sit on it and what follows: markings, handling rules, sharing
 * rules and next steps. It also reads pasted markings back. All wording and all law live in the JSON.
 * Pure functions only: no DOM, no network, no clock.
 *
 *   Browser:  window.ControlStack.create(data)        Node:  require("./control-stack.js").create(data)
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) { module.exports = factory(); }
  else { root.ControlStack = factory(); }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var LAYER_IDS = ["itar", "ear", "cui", "proprietary"];
  var SET_STATUSES = ["applies", "check", "open", "clear"];       // a layer no verdict sets is "pending"
  var MARKING_STATUSES = ["required", "conditional", "practice"];
  var SLOTS = ["banner", "block", "notice", "legend", "footer"];  // order of the markings and the copy block
  var LIGHTS = ["ok", "conditions", "stop"];                      // best to worst
  var QUESTION_TYPES = ["single", "multi", "text"];
  var REF_LISTS = ["markings", "handling", "actions"];            // what a verdict can point at
  // Fill-ins the engine supplies itself, each with the prompt shown when it has no value.
  var BUILT_IN = { banner: "CUI BANNER", cuiCategories: "CUI CATEGORIES",
    cuiDissem: "LIMITED DISSEMINATION CONTROLS", today: "DATE" };
  var FIELD_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;
  var FILL_IN = /\{([A-Za-z][A-Za-z0-9_-]*)\}/g;
  var BANNER_LINE = /^(?:CUI|CONTROLLED)\s*((?:\/\/.*)?)$/i;
  var MAX_TEXT = 200;       // default cap on a text answer
  var MAX_DECODE = 20000;   // decode() reads at most this many characters
  var MAX_TOKENS = 50;      // and keeps at most this many banner lines and unknown tokens

  // ---------- Small helpers ----------

  function own(obj, key) { return obj != null && Object.prototype.hasOwnProperty.call(obj, key); }
  function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
  function isStr(v) { return typeof v === "string"; }
  function listOf(v) { return Array.isArray(v) ? v : []; }
  function idsOf(list) { return list.map(function (item) { return item.id; }); }
  function answerList(answers, id) { return own(answers, id) ? listOf(answers[id]) : []; }

  // Sort ascending by score. Ties keep the order they arrived in.
  function stableSort(list, score) {
    return list.map(function (item, i) { return { item: item, i: i, s: score(item) }; })
      .sort(function (a, b) { return a.s - b.s || a.i - b.i; })
      .map(function (x) { return x.item; });
  }

  // ---------- Validation (runs once, inside create) ----------

  // Throw a clear error that names the part of the data at fault.
  function need(ok, path, problem) {
    if (!ok) throw new Error("ControlStack data: " + path + " " + problem);
  }
  function needOneOf(value, allowed, path) {
    need(allowed.indexOf(value) !== -1, path, "must be one of " + allowed.join(", "));
  }

  // Index a list of { id } entries by id, optionally into a shared map. A missing or repeated id is
  // an error. "__proto__" is refused because ids become object keys.
  function indexList(list, path, into) {
    var map = into || Object.create(null);
    need(Array.isArray(list), path, "must be an array");
    list.forEach(function (item, i) {
      var at = path + "[" + i + "]";
      need(isObj(item) && isStr(item.id) && item.id !== "" && item.id !== "__proto__", at, "needs an id");
      need(!(item.id in map), at, 'repeats the id "' + item.id + '"');
      map[item.id] = item;
    });
    return map;
  }

  // Walk an object-keyed catalogue (markings, handling rules, actions). Every entry needs a text.
  function eachEntry(map, path, each) {
    need(isObj(map), path, "must be an object");
    Object.keys(map).forEach(function (id) {
      need(isObj(map[id]) && isStr(map[id].text), path + "." + id, "must be an object with a text");
      if (map[id].when != null) checkCondition(map[id].when, path + "." + id + " when");
      if (each) each(map[id], path + "." + id);
    });
  }

  // Check that a condition has one of the forms the engine understands.
  function checkCondition(c, path) {
    if (c === true || c === false) return;
    need(isObj(c), path, "must be a condition object, true or false");
    if (own(c, "all") || own(c, "any")) {
      var list = own(c, "all") ? c.all : c.any;
      need(Array.isArray(list), path, "needs a list under all or any");
      return list.forEach(function (x, i) { checkCondition(x, path + "[" + i + "]"); });
    }
    if (own(c, "not")) return checkCondition(c.not, path + ".not");
    var value = isStr(c.is) || Array.isArray(c["in"]);
    if (own(c, "stage")) return need(isStr(c.stage) && value, path, "is a stage test and needs is or in");
    need(isStr(c.q), path, "is not a condition form the engine knows");
    need(value || isStr(c.has) || Array.isArray(c.hasAny) || typeof c.answered === "boolean", path,
      "needs one of is, in, has, hasAny, answered");
  }

  // Questions: a known type and pass, options for the choices, one fill-in name per text question.
  function checkQuestions(data, model) {
    var passes = indexList(data.passes, "passes");
    model.questions = indexList(data.questions, "questions");
    data.questions.forEach(function (q) {
      var path = 'question "' + q.id + '"', field = own(q, "field") ? q.field : q.id;
      needOneOf(q.type, QUESTION_TYPES, path + " type");
      need(isStr(q.pass) && q.pass in passes, path, "names a pass that does not exist");
      if (q.showIf != null) checkCondition(q.showIf, path + " showIf");
      if (q.type !== "text") {
        return need(Object.keys(indexList(q.options, path + " options")).length > 0, path, "needs options");
      }
      need(isStr(field) && FIELD_NAME.test(field), path, "needs a field name usable as {name}");
      need(!(field in model.prompts), path, 'repeats the fill-in name "' + field + '"');
      need(!own(q, "maxLength") || q.maxLength > 0, path, "maxLength must be a positive number");
      model.prompts[field] = String(q.placeholderLabel || field).toUpperCase();
      model.fields[q.id] = field;
    });
  }

  // Stages: verdict ids unique across all stages, a `when` on each, valid layer states and references.
  function checkStages(data) {
    var seen = Object.create(null);
    indexList(data.stages, "stages");
    data.stages.forEach(function (stage) {
      indexList(stage.verdicts, 'stage "' + stage.id + '" verdicts', seen);
      stage.verdicts.forEach(function (v) {
        var path = 'verdict "' + v.id + '"';
        need(own(v, "when"), path, "needs a when condition");
        checkCondition(v.when, path + " when");
        ["sets", "basis"].concat(REF_LISTS).forEach(function (key) {
          need(!own(v, key) || Array.isArray(v[key]), path + " " + key, "must be an array");
        });
        listOf(v.sets).forEach(function (set) {
          needOneOf(isObj(set) ? set.layer : null, LAYER_IDS, path + " sets layer");
          needOneOf(set.status, SET_STATUSES, path + " sets status");
        });
        REF_LISTS.forEach(function (key) { listOf(v[key]).forEach(checkRef.bind(null, path + " " + key)); });
      });
    });
  }

  // A reference is an id, or { id, when }.
  function checkRef(path, ref, i) {
    need(isStr(ref) || (isObj(ref) && isStr(ref.id)), path + "[" + i + "]", "must be an id or { id, when }");
    if (isObj(ref) && ref.when != null) checkCondition(ref.when, path + "[" + i + "] when");
  }

  // CUI: the category and dissemination lists, and the two multi questions that feed them.
  function checkCui(data, model) {
    need(isObj(data.cui), "cui", "must be an object");
    model.categories = indexList(data.cui.categories, "cui.categories");
    model.controls = indexList(data.cui.dissemination, "cui.dissemination");
    data.cui.categories.forEach(function (c) {
      if (own(c, "autoWhen")) checkCondition(c.autoWhen, 'cui category "' + c.id + '" autoWhen');
    });
    ["categoryQuestion", "disseminationQuestion"].forEach(function (key) {
      var q = isStr(data.cui[key]) ? model.questions[data.cui[key]] : null;
      need(q && q.type === "multi", "cui." + key, "must name a multi question");
    });
  }

  // Markings, handling rules, actions and sharing rules.
  function checkCatalogues(data) {
    eachEntry(data.markings, "markings", function (m, path) {
      needOneOf(m.slot, SLOTS, path + " slot");
      needOneOf(m.status, MARKING_STATUSES, path + " status");
    });
    need(isObj(data.handling) && isObj(data.sharing), "handling and sharing", "must be objects");
    var dimensions = indexList(data.handling.dimensions, "handling.dimensions");
    eachEntry(data.handling.rules, "handling.rules", function (r, path) {
      need(isStr(r.dimension) && r.dimension in dimensions, path, "names a dimension that does not exist");
      need(typeof r.rank === "number" && isFinite(r.rank), path, "needs a numeric rank");
    });
    eachEntry(data.actions, "actions");
    var recipients = indexList(data.sharing.recipients, "sharing.recipients");
    need(Array.isArray(data.sharing.rules), "sharing.rules", "must be an array");
    data.sharing.rules.forEach(function (r, i) {
      var path = "sharing.rules[" + i + "]";
      need(isObj(r) && isStr(r.recipient) && r.recipient in recipients, path, "names a recipient that does not exist");
      needOneOf(r.light, LIGHTS, path + " light");
      need(own(r, "when"), path, "needs a when condition");
      checkCondition(r.when, path + " when");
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
    need(layers.join() === LAYER_IDS.join(), "layers", "must be exactly " + LAYER_IDS.join(", ") + " in that order");
    need(isObj(data.citations), "citations", "must be an object");
    var model = { data: data, prompts: Object.create(null), fields: Object.create(null) };
    Object.keys(BUILT_IN).forEach(function (name) { model.prompts[name] = BUILT_IN[name]; });
    checkQuestions(data, model);
    checkStages(data);
    checkCui(data, model);
    checkCatalogues(data);
    model.patterns = compilePatterns(data);
    return model;
  }

  // ---------- Conditions ----------

  // Does a single (string) value satisfy the is / in part of a condition?
  function matchValue(c, value) {
    if (!isStr(value)) return false;
    return isStr(c.is) ? value === c.is : Array.isArray(c["in"]) && c["in"].indexOf(value) !== -1;
  }

  // Test one question's answer. An empty list or blank text counts as no answer.
  function testAnswer(c, value) {
    var answered = isStr(value) ? value.trim() !== "" : Array.isArray(value) && value.length > 0;
    if (typeof c.answered === "boolean") return answered === c.answered;
    if (!isStr(c.has) && !Array.isArray(c.hasAny)) return matchValue(c, value);
    return Array.isArray(value) && (isStr(c.has) ? [c.has] : c.hasAny).some(function (opt) {
      return value.indexOf(opt) !== -1;
    });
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

  // ---------- Sanitizing and stages ----------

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
    var picked = known.filter(function (id) { return listOf(value).indexOf(id) !== -1; });
    return picked.length ? picked : undefined;
  }

  // Keep well-formed answers to known questions only. Reads own properties, writes a fresh object.
  function shape(model, raw) {
    var out = {};
    model.data.questions.forEach(function (q) {
      var value = isObj(raw) && own(raw, q.id) ? cleanAnswer(q, raw[q.id]) : undefined;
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

  // Sanitize: fix the shapes, then drop answers to hidden questions until nothing changes.
  // Answers only ever shrink here, so the loop always ends.
  function settle(model, raw) {
    var answers = shape(model, raw), run, changed = true;
    function dropHidden(q) {
      if (!own(answers, q.id) || test(q.showIf, run)) return;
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

  // A basis line may name the one layer it supports. A line with no layer supports every layer the verdict sets.
  function basisOf(verdict, layerId) {
    return listOf(verdict.basis).filter(function (b) {
      return isObj(b) && (layerId == null || b.layer == null || b.layer === layerId);
    }).map(function (b) { return { text: b.text, cite: b.cite || null }; });
  }

  // One state per layer, in data order. A later stage may overwrite an earlier one. Unset means pending.
  function layerStates(model, matched) {
    var state = Object.create(null);
    matched.forEach(function (v) {
      listOf(v.sets).forEach(function (set) {
        state[set.layer] = { status: set.status, verdictId: v.id, title: set.title || v.title || "",
          summary: set.summary || v.summary || "", basis: basisOf(v, set.layer) };
      });
    });
    return model.data.layers.map(function (layer) {
      var s = state[layer.id] || { status: "pending", verdictId: null, title: "", summary: "", basis: [] };
      return { id: layer.id, name: layer.name, status: s.status, verdictId: s.verdictId,
        title: s.title, summary: s.summary, basis: s.basis };
    });
  }

  // Known category ids, once each: Specified first, then Basic, each group in alphabetical order.
  function bannerCategories(model, ids) {
    var known = listOf(ids).filter(function (id, i, all) {
      return isStr(id) && id in model.categories && all.indexOf(id) === i;
    });
    function group(specified) {
      return known.filter(function (id) { return (model.categories[id].specified === true) === specified; }).sort();
    }
    return group(true).concat(group(false));
  }

  // The banner line: CUI, then // and the categories (SP- marks Specified), then // and the
  // dissemination controls in data order, which the data keeps alphabetical. A control that takes a
  // list of countries shows its `list` placeholder after the name. Unknown ids are left out.
  function bannerLine(model, categoryIds, dissemIds) {
    var cats = bannerCategories(model, categoryIds).map(function (id) {
      return (model.categories[id].specified === true ? "SP-" : "") + id;
    });
    var controls = idsOf(model.data.cui.dissemination).filter(function (id) {
      return listOf(dissemIds).indexOf(id) !== -1;
    }).map(function (id) {
      var list = model.controls[id].list;
      return isStr(list) && list !== "" ? id + " " + list : id;
    });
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
        return { id: id, name: c.name, specified: c.specified === true, group: c.group, plain: c.plain,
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

  // Build the {name} replacer for one evaluation. A known name with no value becomes a bracketed
  // prompt. Replacement is a single pass, so a typed answer is never expanded a second time.
  function filler(model, fields, cui, opts) {
    var values = Object.assign({}, fields);
    var today = cleanText(isObj(opts) ? opts.today : undefined, 40);
    if (today) values.today = today;
    if (cui) values.banner = cui.banner;
    if (cui && cui.categories.length) values.cuiCategories = idsOf(cui.categories).join(", ");
    // Most CUI carries no limited dissemination control, so an item that is CUI with none says so.
    if (cui) values.cuiDissem = cui.dissemination.length ? idsOf(cui.dissemination).join(", ") : "None";
    return function (text) {
      return String(text == null ? "" : text).replace(FILL_IN, function (whole, name) {
        if (own(values, name)) return values[name];
        return name in model.prompts ? "[" + model.prompts[name] + "]" : whole;
      });
    };
  }

  // Gather the ids to show from one catalogue. First those the matched verdicts name under `key`
  // (honoring each entry's `when`), then every catalogue entry whose own `when` is true. No repeats.
  // After a stop only the stopping verdict's own lists count.
  function collect(run, key, catalogue) {
    var ids = [];
    run.matched.forEach(function (v) {
      listOf(v[key]).forEach(function (ref) {
        var id = isObj(ref) ? ref.id : ref;
        if (!isStr(id) || !own(catalogue, id) || ids.indexOf(id) !== -1) return;
        if (!isObj(ref) || test(ref.when, run)) ids.push(id);
      });
    });
    if (run.stop !== null) return ids;
    Object.keys(catalogue).forEach(function (id) {
      var entry = catalogue[id];
      if (ids.indexOf(id) === -1 && entry.when != null && test(entry.when, run)) ids.push(id);
    });
    return ids;
  }

  // The markings in slot order, with their text filled in.
  function markingList(model, run, fill) {
    var all = model.data.markings;
    return stableSort(collect(run, "markings", all).map(function (id) {
      var m = all[id];
      return { id: id, layer: m.layer, name: m.name, status: m.status, slot: m.slot, text: fill(m.text),
        placement: m.placement, why: m.why, cite: m.cite || null };
    }), function (m) { return SLOTS.indexOf(m.slot); });
  }

  // The handling rules grouped by dimension. Highest rank first, and that one governs.
  function handlingList(model, run, fill) {
    var all = model.data.handling.rules, ids = collect(run, "handling", all);
    return model.data.handling.dimensions.map(function (d) {
      var rules = ids.filter(function (id) { return all[id].dimension === d.id; }).map(function (id) {
        var r = all[id];
        return { id: id, layer: r.layer, rank: r.rank, text: fill(r.text), cite: r.cite || null, governs: false };
      });
      rules = stableSort(rules, function (r) { return -r.rank; });
      if (rules.length) rules[0].governs = true;
      return { id: d.id, title: d.title, rules: rules };
    }).filter(function (d) { return d.rules.length > 0; });
  }

  // One entry per recipient. Its light is the worst light among the rules that matched, "ok" when none did.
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

  // One line of reasoning per answered visible question: the answer's label, what it means, its source.
  function reasoningList(shown, answers) {
    return shown.filter(function (q) { return own(answers, q.id); }).map(function (q) {
      var value = answers[q.id];
      var chosen = listOf(q.options).filter(function (o) { return [].concat(value).indexOf(o.id) !== -1; });
      var cites = chosen.map(function (o) { return o.cite; }).concat(q.cite).filter(isStr);
      return { questionId: q.id, question: q.text,
        answer: q.type === "text" ? value : chosen.map(function (o) { return o.label; }).join(", "),
        note: chosen.map(function (o) { return o.note; }).filter(isStr).join(" "),
        cite: cites.length ? cites[0] : null };
    });
  }

  // Sanitize the answers, walk the stages and assemble the Result.
  function evaluate(model, raw, opts) {
    var run = settle(model, raw), shown = visible(model, run), actions = model.data.actions;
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
      actions: collect(run, "actions", actions).map(function (id) {
        return { id: id, text: fill(actions[id].text), cite: actions[id].cite || null };
      }),
      reasoning: reasoningList(shown, run.answers),
      fields: fields,
      answers: run.answers
    };
  }

  // One line for the register and the CSV: "ITAR applies, EAR clear, CUI applies, banner CUI//SP-CTI".
  function summary(result) {
    if (!isObj(result)) return "";
    if (isObj(result.stop)) return "Stop: " + String(result.stop.title || result.stop.id || "");
    var parts = listOf(result.layers).filter(isObj).map(function (l) { return l.name + " " + l.status; });
    if (isObj(result.cui) && isStr(result.cui.banner)) parts.push("banner " + result.cui.banner);
    return parts.join(", ");
  }

  // ---------- Reading markings back ----------

  var SET_ASIDE = "The same text also carries a CUI marking, so this reading sets the public release statement aside. Ask the office that controls the document which marking is current.";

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

  // Read one line as a CUI banner, or return null. A token is a category (with or without SP-), a
  // dissemination control ("REL TO USA, GBR" matches a control whose id is "REL TO"), or unknown.
  function parseBanner(model, line) {
    var m = BANNER_LINE.exec(line.trim());
    if (!m) return null;
    var found = { categories: [], dissemination: [], unknown: [] };
    m[1].split("/").forEach(function (raw) {
      var token = raw.trim().toUpperCase(), bare = token.replace(/^SP-/, "");
      var cat = idsOf(model.data.cui.categories).filter(function (id) { return id.toUpperCase() === bare; })[0];
      var control = idsOf(model.data.cui.dissemination).filter(function (id) {
        return token === id.toUpperCase() || token.indexOf(id.toUpperCase() + " ") === 0;
      })[0];
      var list = cat ? found.categories : control ? found.dissemination : found.unknown;
      var value = cat || control || token.slice(0, 60);
      if (token !== "" && list.indexOf(value) === -1 && list.length < MAX_TOKENS) list.push(value);
    });
    return found;
  }

  // Fold implied answers into `into`. For a single or text question the first writer wins. Lists are joined.
  function mergeImplied(model, into, more) {
    model.data.questions.forEach(function (q) {
      if (!isObj(more) || !own(more, q.id)) return;
      if (q.type === "multi") into[q.id] = answerList(into, q.id).concat(more[q.id]);
      else if (!own(into, q.id)) into[q.id] = more[q.id];
    });
  }

  // The answers one banner implies: the data's bannerImplies plus the categories and controls it names.
  function bannerImplies(model, found) {
    var cui = model.data.cui, named = {}, out = {};
    named[cui.categoryQuestion] = found.categories.map(function (id) { return model.categories[id].option; });
    named[cui.disseminationQuestion] = found.dissemination.map(function (id) { return model.controls[id].option; });
    mergeImplied(model, out, model.data.decoder.bannerImplies);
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

  // Read pasted marking lines: pattern hits, banner tokens, the answers they imply and the resulting
  // stack. Patterns are merged in data order, then banners, so an earlier pattern outranks a later one.
  // `answers` keeps implied answers to questions that are still hidden. They apply once the gaps are filled.
  function decode(model, text, opts) {
    var source = isStr(text) ? text.slice(0, MAX_DECODE) : "";
    var hits = patternHits(model, source).concat(bannerHits(model, source));
    var implied = {}, unknown = [];
    // A public release statement does not outweigh a control marking on the same text. Set it aside and say so.
    // Only a current CUI marking counts. A legacy marking such as FOUO does not make the text CUI by itself.
    var controlled = hits.some(function (hit) { return isObj(hit.implies) && (hit.implies.cuiMarked === "marked" || hit.implies.cuiMarked === "dist"); });
    hits.forEach(function (hit) {
      if (controlled && isObj(hit.implies) && hit.implies["public"] === "released") {
        hit.implies = Object.assign({}, hit.implies);               // keep the other answers, drop only the release
        delete hit.implies["public"];
        hit.meaning = String(hit.meaning || "") + " " + SET_ASIDE;
      }
    });
    hits.forEach(function (hit) {
      mergeImplied(model, implied, hit.implies);
      hit.implies = shape(model, hit.implies);
      listOf(hit.unknown).forEach(function (token) { if (unknown.indexOf(token) === -1) unknown.push(token); });
    });
    var answers = shape(model, implied);
    return { hits: stableSort(hits, function (hit) { return hit.index; }), unknown: unknown.slice(0, MAX_TOKENS),
      answers: answers, result: evaluate(model, answers, opts) };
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

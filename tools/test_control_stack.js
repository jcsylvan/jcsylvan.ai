#!/usr/bin/env node
/*
 * Tests for Control Stack. Standard library only.
 *
 *   node tools/test_control_stack.js            run everything, exit non-zero on any failure
 *   node tools/test_control_stack.js --verbose  also print each passing check
 *
 * Three sections:
 *   1. Engine     unit tests against a small fixture kept in this file
 *   2. Data       integrity checks on control-stack.json (references, reachability, punctuation)
 *   3. Scenarios  every examples[].expect in the data, plus the SCENARIOS table below
 *
 * Run it after any change to control-stack.json or control-stack.js. A failure names the offender.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const ControlStack = require(path.join(ROOT, "control-stack.js"));
const VERBOSE = process.argv.includes("--verbose");
// --data=<file> checks another data file, for example a draft, in place of control-stack.json.
const DATA_ARG = process.argv.find(function (a) { return a.indexOf("--data=") === 0; });
const DATA_FILE = DATA_ARG ? path.resolve(DATA_ARG.slice(7)) : path.join(__dirname, "..", "control-stack.json");

let section = "", passed = 0, failed = 0;
const tally = {};
function start(name) { section = name; tally[name] = { passed: 0, failed: 0 }; }
function check(ok, label, detail) {
  if (ok) { passed++; tally[section].passed++; if (VERBOSE) console.log("  ok    " + label); return true; }
  failed++; tally[section].failed++;
  console.log("  FAIL  [" + section + "] " + label + (detail ? "\n        " + detail : ""));
  return false;
}
function same(a, b, label) { return check(JSON.stringify(a) === JSON.stringify(b), label, "got " + JSON.stringify(a) + ", wanted " + JSON.stringify(b)); }
function throws(fn, needle, label) {
  try { fn(); } catch (e) { return check(String(e.message).includes(needle), label, "error was: " + e.message); }
  return check(false, label, "did not throw");
}
const clone = (x) => JSON.parse(JSON.stringify(x));

/* ------------------------------------------------------------------ 1. Engine */

function fixture() {
  return {
    layers: [
      { id: "itar", name: "ITAR" }, { id: "ear", name: "EAR" },
      { id: "cui", name: "CUI" }, { id: "proprietary", name: "Proprietary" }
    ],
    citations: { "c-one": { label: "1 CFR 1.1", url: "https://example.gov/1" } },
    passes: [{ id: "p", title: "Pass" }],
    questions: [
      { id: "secret", pass: "p", type: "single", text: "Classified?", options: [
        { id: "yes", label: "Yes", note: "Stop here." }, { id: "no", label: "No", note: "Carry on.", cite: "c-one" }] },
      { id: "item", pass: "p", type: "single", text: "Which list?", options: [
        { id: "usml", label: "USML" }, { id: "ccl", label: "CCL" }, { id: "none", label: "Neither" }] },
      { id: "cat", pass: "p", type: "text", text: "Category", field: "usml", placeholderLabel: "USML category",
        maxLength: 12, optional: true, showIf: { q: "item", is: "usml" } },
      { id: "gov", pass: "p", type: "single", text: "For the government?", options: [
        { id: "yes", label: "Yes" }, { id: "no", label: "No" }] },
      { id: "cats", pass: "p", type: "multi", text: "Which fit?", optional: true, showIf: { q: "gov", is: "yes" },
        options: [{ id: "tech", label: "Technical" }, { id: "biz", label: "Business" }, { id: "priv", label: "Privacy" }] },
      { id: "lim", pass: "p", type: "multi", text: "Limits?", optional: true, showIf: { q: "gov", is: "yes" },
        options: [{ id: "nf", label: "No foreign" }, { id: "fc", label: "Fed and contractors" }, { id: "rel", label: "Release to" }] },
      { id: "ours", pass: "p", type: "single", text: "Ours?", options: [
        { id: "yes", label: "Yes" }, { id: "no", label: "No" }] }
    ],
    stages: [
      { id: "gate", verdicts: [
        { id: "halt", when: { q: "secret", is: "yes" }, stop: true, title: "Stop", summary: "Classified.",
          basis: [{ text: "Out of scope.", cite: "c-one" }], actions: ["a-fso"] },
        { id: "go", when: { q: "secret", is: "no" } }] },
      { id: "export", verdicts: [
        { id: "x-itar", when: { q: "item", is: "usml" }, title: "ITAR", summary: "On the list.",
          basis: [{ text: "Both.", cite: "c-one" }, { text: "ITAR only.", layer: "itar" }, { text: "EAR only.", layer: "ear" }],
          sets: [{ layer: "itar", status: "applies" }, { layer: "ear", status: "clear", title: "No EAR", summary: "One or the other." }],
          markings: ["m-legend", "m-legend"], handling: ["h-itar-access"] },
        { id: "x-ear", when: { q: "item", is: "ccl" },
          sets: [{ layer: "ear", status: "check", title: "EAR", summary: "Confirm." }, { layer: "itar", status: "clear" }] },
        { id: "x-none", when: { q: "item", answered: true }, sets: [{ layer: "itar", status: "open" }, { layer: "ear", status: "open" }] }] },
      { id: "government", verdicts: [
        { id: "g-cui", when: { q: "gov", is: "yes" }, cui: true, sets: [{ layer: "cui", status: "applies", title: "CUI", summary: "It is." }] },
        { id: "g-no", when: { q: "gov", is: "no" }, sets: [{ layer: "cui", status: "clear" }] }] },
      { id: "ownership", verdicts: [
        { id: "o-ours", when: { all: [{ q: "ours", is: "yes" }, { not: { stage: "gate", is: "halt" } }] },
          sets: [{ layer: "proprietary", status: "applies" }] },
        { id: "o-not", when: { q: "ours", in: ["no"] }, sets: [{ layer: "proprietary", status: "clear" }] }] }
    ],
    cui: {
      categoryQuestion: "cats", disseminationQuestion: "lim", bannerNote: "Banner note.", cite: "c-one",
      categories: [
        { id: "PROPIN", name: "Proprietary", specified: false, option: "biz" },
        { id: "CTI", name: "Technical", specified: true, option: "tech" },
        { id: "PRVCY", name: "Privacy", specified: false, option: "priv" },
        { id: "EXPT", name: "Export", specified: true, option: "none-auto", autoWhen: { stage: "export", in: ["x-itar", "x-ear"] } }],
      dissemination: [
        { id: "NOFORN", option: "nf", label: "No foreign", meaning: "US only." },
        { id: "FEDCON", option: "fc", label: "Fed and contractors", meaning: "Them only." },
        { id: "REL TO", option: "rel", label: "Release to", meaning: "Listed countries.", list: "[USA, LIST]" }]
    },
    markings: {
      "m-footer": { layer: "cui", name: "Footer", status: "required", slot: "footer", text: "{banner}", when: { stage: "government", is: "g-cui" } },
      "m-legend": { layer: "itar", name: "Legend", status: "practice", slot: "legend", text: "USML {usml} as of {today} {nope}" },
      "m-banner": { layer: "cui", name: "Banner", status: "required", slot: "banner", text: "{banner}", when: { stage: "government", is: "g-cui" } },
      "m-block": { layer: "cui", name: "Block", status: "conditional", slot: "block", text: "Category: {cuiCategories}. Limits: {cuiDissem}.", when: { stage: "government", is: "g-cui" } },
      "m-never": { layer: "ear", name: "Never", status: "practice", slot: "notice", text: "never shown" }
    },
    handling: {
      dimensions: [{ id: "access", title: "Who" }, { id: "store", title: "Where" }, { id: "idle", title: "Unused" }],
      rules: {
        "h-cui-access": { dimension: "access", layer: "cui", rank: 50, text: "Lawful purpose.", when: { stage: "government", is: "g-cui" } },
        "h-itar-access": { dimension: "access", layer: "itar", rank: 90, text: "U.S. persons." },
        "h-cui-store": { dimension: "store", layer: "cui", rank: 60, text: "Protected system.", when: { stage: "government", is: "g-cui" } }
      }
    },
    sharing: {
      recipients: [{ id: "us", title: "U.S. person" }, { id: "foreign", title: "Foreign person" }, { id: "public", title: "Public" }],
      rules: [
        { recipient: "foreign", layer: "itar", when: { stage: "export", is: "x-itar" }, light: "stop", text: "Needs authorization." },
        { recipient: "foreign", layer: "cui", when: { stage: "government", is: "g-cui" }, light: "conditions", text: "Check limits." },
        { recipient: "us", layer: "cui", when: { stage: "government", is: "g-cui" }, light: "conditions", text: "Need to know." }]
    },
    actions: {
      "a-fso": { text: "See the security officer." },
      "a-classify": { text: "Get it classified.", when: { stage: "export", is: "x-none" } }
    },
    decoder: {
      bannerImplies: { secret: "no", gov: "yes" },
      patterns: [
        { id: "d-itar", re: "arms export control act", flags: "i", layer: "itar", label: "ITAR warning", meaning: "ITAR.", implies: { item: "usml" } },
        { id: "d-ear", re: "export administration regulations", flags: "gi", layer: "ear", label: "EAR notice", meaning: "EAR.", implies: { item: "ccl" } }]
    },
    matrix: { rows: [] }, glossary: [], examples: []
  };
}

function engineTests() {
  start("engine");
  const e = ControlStack.create(fixture());
  const full = { secret: "no", item: "usml", cat: "VIII(i)", gov: "yes", cats: ["biz", "tech"], lim: ["fc", "nf"], ours: "yes" };

  // shape of an empty run
  let r = e.evaluate({});
  check(r.complete === false && r.nextQuestionId === "secret", "no answers: incomplete, first question is next");
  same(r.layers.map((l) => l.id + ":" + l.status), ["itar:pending", "ear:pending", "cui:pending", "proprietary:pending"], "no answers: four pending layers in order");
  check(r.stop === null && r.cui === null && Array.isArray(r.markings) && r.markingBlock === "", "no answers: nothing to show");
  same(r.sharing.map((s) => s.light), ["ok", "ok", "ok"], "no matching sharing rule gives ok");

  // a full run
  r = e.evaluate(full, { today: "2026-12-03" });
  check(r.complete === true && r.nextQuestionId === null, "full answers: complete");
  same(r.stages, { gate: "go", export: "x-itar", government: "g-cui", ownership: "o-ours" }, "first matching verdict wins in each stage");
  same(r.layers.map((l) => l.status), ["applies", "clear", "applies", "applies"], "layer statuses come from sets");
  check(r.layers[1].title === "No EAR" && r.layers[0].title === "ITAR", "a set's own title wins, the verdict title is the fallback");
  same(r.layers[0].basis.map(function (b) { return b.text; }), ["Both.", "ITAR only."], "a basis line that names a layer shows on that layer only");
  same(r.layers[1].basis.map(function (b) { return b.text; }), ["Both.", "EAR only."], "a basis line with no layer shows on every layer the verdict sets");
  check(r.cui.banner === "CUI//SP-CTI/SP-EXPT/PROPIN//NOFORN/FEDCON", "banner: Specified first with SP-, alphabetical, then controls in data order", r.cui.banner);
  check(r.cui.categories.find((c) => c.id === "EXPT").auto === true, "autoWhen adds a category that was not ticked");
  same(r.markings.map((m) => m.id), ["m-banner", "m-block", "m-legend", "m-footer"], "markings: slot order, no repeats, own-when and verdict-listed both included");
  check(!r.markings.some((m) => m.id === "m-never"), "a marking with no when that no verdict lists never appears");
  check(r.markings.find((m) => m.id === "m-legend").text === "USML VIII(i) as of 2026-12-03 {nope}", "fill-ins: field, today, unknown name left alone");
  check(r.markings.find((m) => m.id === "m-block").text === "Category: CTI, EXPT, PROPIN. Limits: NOFORN, FEDCON.", "fill-ins: cuiCategories and cuiDissem");
  check(r.markingBlock.split("\n\n").length === 4, "marking block joins the markings with blank lines");
  same(r.handling.map((d) => d.id), ["access", "store"], "handling: only dimensions that have a rule");
  same(r.handling[0].rules.map((x) => [x.id, x.governs]), [["h-itar-access", true], ["h-cui-access", false]], "handling: highest rank first and it governs");
  same(r.sharing.map((s) => [s.id, s.light, s.items.length]), [["us", "conditions", 1], ["foreign", "stop", 2], ["public", "ok", 0]], "sharing: worst light wins");
  check(r.reasoning.length === 7 && r.reasoning[0].note === "Carry on." && r.reasoning[0].cite === "c-one", "reasoning: one line per answered question with note and cite");
  same(r.fields, { usml: "VIII(i)" }, "fields carries the text answers by fill-in name");
  check(e.summary(r).includes("ITAR applies") && e.summary(r).includes("banner CUI//"), "summary names the layers and the banner");

  // prompts for missing fields
  r = e.evaluate(Object.assign({}, full, { cat: "   " }));
  check(r.markings.find((m) => m.id === "m-legend").text.startsWith("USML [USML CATEGORY] as of [DATE]"), "a missing field becomes a bracketed prompt");

  // stop
  r = e.evaluate(Object.assign({}, full, { secret: "yes" }));
  check(r.stop && r.stop.id === "halt" && r.stop.basis[0].cite === "c-one", "stop verdict is reported with its basis");
  same([r.stages.export, r.stages.government, r.stages.ownership], [null, null, null], "nothing after a stop is evaluated");
  check(r.cui === null && r.sharing.length === 0 && r.markings.length === 0, "a stop shows no markings, sharing or CUI");
  same(r.actions.map((a) => a.id), ["a-fso"], "a stop keeps the stopping verdict's own actions");
  check(e.summary(r).startsWith("Stop:"), "summary of a stop says so");

  // visibility and sanitizing
  same(e.visibleQuestions({ secret: "no", item: "ccl" }).map((q) => q.id), ["secret", "item", "gov", "ours"], "showIf hides questions");
  same(e.sanitize({ secret: "no", item: "ccl", cat: "X", gov: "no", cats: ["tech"], bogus: 1, ours: "maybe" }), { secret: "no", item: "ccl", gov: "no" }, "sanitize drops hidden, unknown and invalid answers");
  same(e.sanitize({ item: "usml", cat: "  a\n\tb  " + "x".repeat(50) }).cat, "a b xxxxxxxx", "text is flattened, trimmed and cut to maxLength");
  same(e.sanitize({ gov: "yes", cats: ["tech", "tech", "zzz", "biz"] }).cats, ["tech", "biz"], "multi answers lose duplicates and unknown options");
  r = e.evaluate({ secret: "no", item: "none", gov: "no", ours: "no" });
  same(r.actions.map((a) => a.id), ["a-classify"], "an action with its own when appears when it matches");
  same(r.layers.map((l) => l.status), ["open", "open", "clear", "clear"], "open and clear statuses");

  // conditions
  const ctx = { answers: { a: "x", m: ["p", "q"], t: "  " }, stages: { s: "v" } };
  check(e.test({ q: "a", is: "x" }, ctx) && !e.test({ q: "a", is: "y" }, ctx), "condition: is");
  check(e.test({ q: "a", in: ["y", "x"] }, ctx) && !e.test({ q: "a", in: [] }, ctx), "condition: in");
  check(e.test({ q: "m", has: "p" }, ctx) && !e.test({ q: "m", has: "z" }, ctx), "condition: has");
  check(e.test({ q: "m", hasAny: ["z", "q"] }, ctx) && !e.test({ q: "a", has: "x" }, ctx), "condition: hasAny, and has is false on a single answer");
  check(e.test({ q: "a", answered: true }, ctx) && e.test({ q: "t", answered: false }, ctx) && e.test({ q: "none", answered: false }, ctx), "condition: answered, blank text is no answer");
  check(e.test({ stage: "s", is: "v" }, ctx) && !e.test({ stage: "other", is: "v" }, ctx), "condition: stage, false for a stage with no verdict");
  check(e.test({ all: [{ q: "a", is: "x" }, { not: { q: "a", is: "y" } }] }, ctx) && e.test({ any: [false, true] }, ctx) && !e.test({ any: [] }, ctx), "condition: all, any, not, constants");
  check(e.test(undefined, ctx) === true && e.test("nonsense", ctx) === false && e.test({ zip: 1 }, ctx) === false, "condition: absent is true, malformed is false");

  // banner
  check(e.banner([], []) === "CUI" && e.banner(["PRVCY"], []) === "CUI//PRVCY" && e.banner([], ["FEDCON"]) === "CUI//FEDCON", "banner: bare, Basic only, controls only");
  check(e.banner(["PROPIN", "EXPT", "CTI", "CTI", "ZZZ"], ["FEDCON", "NOFORN"]) === "CUI//SP-CTI/SP-EXPT/PROPIN//NOFORN/FEDCON", "banner: order, repeats and unknown ids");

  check(e.banner(["CTI"], ["REL TO", "NOFORN"]) === "CUI//SP-CTI//NOFORN/REL TO [USA, LIST]", "banner: a control that takes a list shows its placeholder");

  // decode
  let d = e.decode("cui//sp-cti/widget//noforn\nRestricted by the Arms Export Control Act.\nCUI//SP-CTI/WIDGET//NOFORN");
  same(d.hits.map((h) => h.id), ["cui-banner", "d-itar"], "decode: hits in text order, a repeated banner counted once");
  same(d.unknown, ["WIDGET"], "decode: unknown banner tokens are reported");
  same(d.answers, { secret: "no", item: "usml", gov: "yes", cats: ["tech"], lim: ["nf"] }, "decode: implied answers merge");
  check(d.result.stages.export === "x-itar" && d.result.cui.banner === "CUI//SP-CTI/SP-EXPT//NOFORN", "decode: the result is a normal evaluation");
  d = e.decode("Export Administration Regulations and the Arms Export Control Act");
  check(d.answers.item === "usml", "decode: for a single answer the earlier pattern in the data wins");
  check(e.decode("CUI").hits.length === 1 && e.decode("CUISINE//FOO").hits.length === 0, "decode: a bare CUI line is a banner, a lookalike is not");
  d = e.decode("CUI//SP-CTI//REL TO USA, GBR");
  same(d.answers.lim, ["rel"], "decode: a control followed by its country list is recognized");
  check(d.hits[0].banner === "CUI//SP-CTI//REL TO [USA, LIST]" && d.unknown.length === 0, "decode: the banner is rebuilt with the list placeholder", d.hits[0].banner);

  // hostile input never throws
  const hostile = [null, undefined, 42, "x", [], [1, 2], { secret: null }, { secret: { toString: null } }, { secret: ["no"] },
    { cats: "tech" }, { cats: { length: 3 } }, { cat: 99 }, { cat: "{banner}{usml}" }, JSON.parse('{"__proto__":{"secret":"no"},"constructor":"x","toString":"y"}'),
    { cat: "x".repeat(100000), item: "usml" }];
  let threw = null;
  hostile.forEach((h, i) => { try { e.evaluate(h); e.sanitize(h); e.visibleQuestions(h); } catch (err) { threw = i + ": " + err.message; } });
  check(threw === null, "evaluate, sanitize and visibleQuestions never throw on odd input", threw);
  threw = null;
  [null, 42, {}, "\u0000", "CUI//".repeat(5000), "/".repeat(50000), "a".repeat(200000), "CUI//" + "SP-".repeat(9000)].forEach((h, i) => { try { e.decode(h); } catch (err) { threw = i + ": " + err.message; } });
  check(threw === null, "decode never throws on odd input", threw);
  check(({}).secret === undefined, "no prototype pollution after hostile input");
  r = e.evaluate({ secret: "no", item: "usml", cat: "{banner}", gov: "yes", ours: "yes" });
  check(r.markings.find((m) => m.id === "m-legend").text.includes("USML {banner} as of"), "a typed answer is never expanded a second time");

  // purity
  const input = clone(full), data = fixture(), e2 = ControlStack.create(data), before = JSON.stringify(data);
  const one = JSON.stringify(e2.evaluate(input, { today: "t" })), two = JSON.stringify(e2.evaluate(input, { today: "t" }));
  check(one === two && JSON.stringify(input) === JSON.stringify(full) && JSON.stringify(data) === before, "evaluate is pure: same output twice, input and data untouched");

  // create() validation
  const broken = (edit) => () => { const f = fixture(); edit(f); ControlStack.create(f); };
  throws(broken((f) => { f.layers.pop(); }), "layers", "create: wrong layers are refused");
  throws(broken((f) => { f.questions[1].id = "secret"; }), "repeats the id", "create: repeated ids are refused");
  throws(broken((f) => { f.stages[1].verdicts[0].when = { q: "item" }; }), "needs one of", "create: a malformed condition is refused");
  throws(broken((f) => { f.decoder.patterns[0].re = "("; }), "d-itar", "create: a bad regex is reported by id");
  throws(broken((f) => { f.handling.rules["h-cui-store"].dimension = "nowhere"; }), "dimension", "create: a dangling dimension is refused");
  throws(broken((f) => { f.markings["m-banner"].when = { nonsense: true }; }), "m-banner", "create: a bad item-level when is refused");
  throws(broken((f) => { f.cui.categoryQuestion = "ours"; }), "multi", "create: the category question must be a multi question");
}

/* ------------------------------------------------------------------ 2. Data */

const LAYERS = ["itar", "ear", "cui", "proprietary"];
const BANNED = [[/—/, "an em dash"], [/–/, "an en dash"], [/;/, "a semicolon"]];
// Text copied verbatim from a regulation keeps its own punctuation, so these paths are exempt.
const VERBATIM = [/^markings\.[^.]+\.text$/, /^citations\./, /^decoder\.patterns\[\d+\]\.re$/, /\.quote$/];

function walk(node, at, visit) {
  visit(node, at);
  if (Array.isArray(node)) node.forEach((v, i) => walk(v, at + "[" + i + "]", visit));
  else if (node && typeof node === "object") Object.keys(node).forEach((k) => walk(node[k], at ? at + "." + k : k, visit));
}

function dataTests(data, engine) {
  start("data");
  const questions = {}, options = {}, verdicts = {}, stages = {};
  data.questions.forEach((q) => { questions[q.id] = q; options[q.id] = (q.options || []).map((o) => o.id); });
  data.stages.forEach((s) => { stages[s.id] = s.verdicts.map((v) => v.id); s.verdicts.forEach((v) => { verdicts[v.id] = s.id; }); });
  const cites = data.citations;

  if (data.placeholder === true) console.log("  note  control-stack.json is still marked as placeholder data");
  ["updated", "regsAsOf"].forEach((k) => check(/^\d{4}-\d{2}-\d{2}$/.test(data[k] || ""), k + " is a date"));
  check(typeof data.note === "string" && data.note.length > 20, "note is present");

  // citations
  Object.keys(cites).forEach((id) => {
    const c = cites[id];
    check(c && typeof c.label === "string" && c.label && /^https:\/\/[^\s]+$/.test(c.url || ""), "citation " + id + " has a label and an https url", JSON.stringify(c));
  });
  const used = new Set();
  walk(data, "", (node, at) => {
    if (!/(^|\.)cite(\[\d+\])?$/.test(at) || node === null || typeof node !== "string") return;
    used.add(node);
    check(Object.prototype.hasOwnProperty.call(cites, node), "cite resolves at " + at, '"' + node + '" is not in citations');
  });
  const unused = Object.keys(cites).filter((id) => !used.has(id));
  check(unused.length === 0, "every citation is used", "unused: " + unused.join(", "));

  // conditions point at real questions, options, stages and verdicts
  const checkCond = (c, at) => {
    if (c === true || c === false || c == null) return;
    if (Array.isArray(c.all) || Array.isArray(c.any)) return (c.all || c.any).forEach((x, i) => checkCond(x, at + "[" + i + "]"));
    if ("not" in c) return checkCond(c.not, at + ".not");
    const values = [].concat(c.is || [], c.in || [], c.has || [], c.hasAny || []);
    if (typeof c.stage === "string") {
      check(c.stage in stages, "condition stage exists at " + at, c.stage);
      return values.forEach((v) => check((stages[c.stage] || []).includes(v), "condition verdict exists at " + at, c.stage + " has no verdict " + v));
    }
    if (!check(c.q in questions, "condition question exists at " + at, String(c.q))) return;
    // A text answer has no options. A condition on one may only compare whole values with is / in.
    if (questions[c.q].type === "text") {
      return check(!("has" in c) && !("hasAny" in c) && values.length > 0 && values.every((v) => typeof v === "string" && v.trim() !== ""),
        "text condition compares values at " + at, c.q);
    }
    values.forEach((v) => check(options[c.q].includes(v), "condition option exists at " + at, c.q + " has no option " + v));
  };
  walk(data, "", (node, at) => { if (/(^|\.)(when|showIf|autoWhen)$/.test(at)) checkCond(node, at); });

  // layers named anywhere are real
  walk(data, "", (node, at) => { if (/\.layer$/.test(at)) check(LAYERS.includes(node), "layer is real at " + at, String(node)); });
  data.layers.forEach((l) => check(["name", "long", "agency", "authority", "color", "plain"].every((k) => typeof l[k] === "string" && l[k]), "layer " + l.id + " is fully described"));

  // questions
  data.questions.forEach((q) => {
    check(typeof q.text === "string" && q.text.length > 5, "question " + q.id + " has text");
    (q.options || []).forEach((o) => check(typeof o.label === "string" && o.label && (q.type !== "single" || typeof o.note === "string"), "option " + q.id + "." + o.id + " has a label" + (q.type === "single" ? " and a note" : "")));
  });

  // verdict references, and every catalogue item can appear
  const listed = { markings: new Set(), handling: new Set(), actions: new Set() };
  const catalogue = { markings: data.markings, handling: data.handling.rules, actions: data.actions };
  data.stages.forEach((s) => s.verdicts.forEach((v) => Object.keys(listed).forEach((key) => (v[key] || []).forEach((ref) => {
    const id = typeof ref === "string" ? ref : ref.id;
    listed[key].add(id);
    check(Object.prototype.hasOwnProperty.call(catalogue[key], id), "verdict " + v.id + " " + key + " reference exists", id);
  }))));
  Object.keys(catalogue).forEach((key) => Object.keys(catalogue[key]).forEach((id) => {
    const item = catalogue[key][id];
    check(listed[key].has(id) || item.when != null, key + "." + id + " can appear (a verdict lists it or it has its own when)");
    if (key !== "actions") check(typeof item.cite === "string", key + "." + id + " has a cite");
  }));
  Object.keys(data.markings).forEach((id) => {
    const m = data.markings[id];
    check(["name", "placement", "why"].every((k) => typeof m[k] === "string" && m[k]), "marking " + id + " has a name, a placement and a why");
  });

  // fill-ins name real fields
  const known = new Set(["banner", "cuiCategories", "cuiDissem", "today"]);
  data.questions.forEach((q) => { if (q.type === "text") known.add(q.field || q.id); });
  walk(catalogue, "", (node, at) => {
    if (typeof node !== "string" || !/\.text$/.test(at)) return;
    (node.match(/\{([A-Za-z][A-Za-z0-9_-]*)\}/g) || []).forEach((m) => check(known.has(m.slice(1, -1)), "fill-in is a real field at " + at, m));
  });

  // CUI lists
  const catOpts = options[data.cui.categoryQuestion] || [], disOpts = options[data.cui.disseminationQuestion] || [];
  data.cui.categories.forEach((c) => {
    check(catOpts.includes(c.option) || c.autoWhen != null, "CUI category " + c.id + " can be chosen", "option " + c.option);
    check(typeof c.specified === "boolean" && /^https:\/\//.test(c.url || "") && typeof c.name === "string" && typeof c.plain === "string", "CUI category " + c.id + " is fully described");
  });
  data.cui.dissemination.forEach((c) => check(disOpts.includes(c.option) && c.label && c.meaning, "dissemination control " + c.id + " is fully described", "option " + c.option));
  const controlIds = data.cui.dissemination.map((c) => c.id);
  same(controlIds, controlIds.slice().sort(), "dissemination controls are listed in alphabetical order, the order a banner uses");
  catOpts.forEach((o) => check(data.cui.categories.some((c) => c.option === o) || /^(none|other|unsure)/.test(o), "category option " + o + " maps to a category (or is a none, other or unsure choice)"));

  // sharing, matrix, glossary, decoder
  const recipients = data.sharing.recipients.map((r) => r.id);
  recipients.forEach((id) => check(data.sharing.rules.some((r) => r.recipient === id), "recipient " + id + " has at least one rule"));
  data.sharing.rules.forEach((r, i) => check(typeof r.text === "string" && r.text && typeof r.cite === "string", "sharing rule " + i + " has text and a cite"));
  check(data.matrix.rows.length >= 6, "the matrix has rows");
  data.matrix.rows.forEach((row) => LAYERS.forEach((l) => check(row[l] && typeof row[l].text === "string" && row[l].text, "matrix row " + row.id + " covers " + l)));
  check(data.glossary.length >= 8 && data.glossary.every((g) => g.term && g.plain), "the glossary has terms with plain meanings");
  data.decoder.patterns.forEach((p) => {
    check(p.label && p.meaning, "decoder pattern " + p.id + " has a label and a meaning");
    Object.keys(p.implies || {}).forEach((qid) => check(qid in questions && [].concat(p.implies[qid]).every((v) => questions[qid].type === "text" || options[qid].includes(v)), "decoder pattern " + p.id + " implies a real answer", qid));
  });

  // punctuation in everything a reader sees
  walk(data, "", (node, at) => {
    if (typeof node !== "string" || VERBATIM.some((re) => re.test(at)) || /(^|\.)(id|url|re|flags|color|option)$/.test(at)) return;
    BANNED.forEach(([re, what]) => check(!re.test(node), "no banned punctuation at " + at, "has " + what + ": " + node.slice(0, 90)));
  });

  // walk every path: each complete run settles every layer, and every verdict and option is reachable
  const reachedVerdicts = new Set(), reachedOptions = new Set();
  let leaves = 0, unsettled = [], capped = false;
  const CAP = 150000;
  (function descend(answers) {
    if (leaves >= CAP) { capped = true; return; }
    const r = engine.evaluate(answers);
    Object.values(r.stages).forEach((v) => v && reachedVerdicts.add(v));
    if (r.nextQuestionId === null) {
      leaves++;
      const pending = r.stop ? [] : r.layers.filter((l) => l.status === "pending").map((l) => l.id);
      if (pending.length && unsettled.length < 5) unsettled.push(pending.join("+") + " pending for " + JSON.stringify(r.answers));
      return;
    }
    const q = questions[r.nextQuestionId];
    if (q.type === "text") return descend(Object.assign({}, answers, { [q.id]: "x" }));
    q.options.forEach((o) => {
      reachedOptions.add(q.id + "." + o.id);
      descend(Object.assign({}, answers, { [q.id]: q.type === "multi" ? [o.id] : o.id }));
    });
  })({});
  if (capped) console.log("  note  path walk stopped at " + CAP + " complete paths");
  check(unsettled.length === 0, "every complete path settles all four layers (" + leaves + " paths walked)", unsettled.join("\n        "));
  const deadVerdicts = Object.keys(verdicts).filter((v) => !reachedVerdicts.has(v));
  check(capped || deadVerdicts.length === 0, "every verdict is reachable", deadVerdicts.join(", "));
  const deadOptions = [];
  data.questions.forEach((q) => { if (q.optional !== true && q.type !== "text") q.options.forEach((o) => { if (!reachedOptions.has(q.id + "." + o.id)) deadOptions.push(q.id + "." + o.id); }); });
  check(capped || deadOptions.length === 0, "every option of every required question is reachable", deadOptions.join(", "));
}

/* ------------------------------------------------------------------ 3. Scenarios */

// Extra scenarios beyond the examples in the data file. Same shape as examples[].expect:
// { name, answers, expect: { stages, banner, layers, markings, notMarkings, handling, lights, stop } }
const BASE = { classified: "no", kind: "technical", public: "none" };
const SCENARIOS = [
  {
    name: "a full stack with NOFORN",
    answers: Object.assign({}, BASE, { jurisdiction: "usml", required: "yes", origin: "contract", cuiMarked: "guide", cuiCategories: ["cti"], cuiDissem: ["noforn"], owner: "ours", destination: "dod", dataType: "tech-noncom", funding: "private" }),
    expect: {
      stages: { export: "itar-technical-data", government: "cui", ownership: "dfars-limited-rights" },
      layers: { itar: "applies", ear: "clear", cui: "applies", proprietary: "applies" },
      banner: "CUI//SP-CTI/SP-EXPT//NOFORN",
      markings: ["m-cui-banner", "m-cui-block", "m-itar-notice", "m-dfars-limited"],
      notMarkings: ["m-ear-notice", "m-prop-legend"],
      lights: { "us-employee": "conditions", "foreign-employee": "stop", "foreign-company": "stop", public: "stop" }
    }
  },
  {
    name: "an EAR99 design kept in house",
    answers: Object.assign({}, BASE, { jurisdiction: "ear99", origin: "none", owner: "ours", destination: "internal", secret: "yes" }),
    expect: {
      stages: { export: "ear99", government: "gov-none", ownership: "trade-secret" },
      layers: { itar: "clear", ear: "applies", cui: "clear", proprietary: "applies" },
      markings: ["m-prop-legend"], notMarkings: ["m-cui-banner", "m-itar-notice"],
      lights: { "us-employee": "ok", public: "stop" }
    }
  },
  {
    name: "published information carries nothing",
    answers: { classified: "no", kind: "technical", public: "published", origin: "none" },
    expect: {
      layers: { itar: "clear", ear: "clear", cui: "clear", proprietary: "clear" },
      notMarkings: ["m-cui-banner", "m-itar-notice", "m-ear-notice", "m-prop-legend"],
      lights: { "us-employee": "ok", "foreign-employee": "ok", "us-supplier": "ok", "foreign-company": "ok", government: "ok", cloud: "ok", public: "ok" }
    }
  },
  { name: "not sure whether it is classified", answers: { classified: "unsure" }, expect: { stop: "classified-stop" } },
  {
    name: "someone else's listed drawing going to another company",
    answers: Object.assign({}, BASE, { jurisdiction: "eccn", required: "yes", origin: "none", owner: "third", destination: "company" }),
    expect: {
      stages: { export: "ear-listed", ownership: "third-party" },
      layers: { itar: "clear", ear: "applies", proprietary: "applies" },
      markings: ["m-third-party"], notMarkings: ["m-prop-legend"],
      lights: { "us-supplier": "stop", "foreign-company": "stop", public: "stop" }
    }
  },
  {
    name: "contract information nobody has labeled",
    answers: { classified: "no", kind: "business", public: "none", origin: "contract", cuiMarked: "unsure", owner: "ours", destination: "internal", secret: "no" },
    expect: { stages: { government: "cui-unsure" }, layers: { cui: "open", itar: "clear", ear: "clear" }, markings: ["m-cui-hold"], notMarkings: ["m-cui-banner"], lights: { public: "stop" } }
  },
  {
    name: "a government document with a distribution statement",
    answers: Object.assign({}, BASE, { jurisdiction: "usml", required: "yes", origin: "gov", cuiMarked: "dist", cuiCategories: ["cti"], distLetter: "D", owner: "government" }),
    expect: {
      stages: { government: "cui", ownership: "prop-government" },
      layers: { itar: "applies", cui: "applies", proprietary: "clear" },
      banner: "CUI//SP-CTI/SP-EXPT", markings: ["m-dist-statement", "m-cui-banner", "m-cui-block-dist"],
      notMarkings: ["m-cui-block"],
      lights: { "foreign-employee": "stop", public: "stop" }
    }
  },
  {
    name: "a marked document that only listed countries may receive",
    answers: Object.assign({}, BASE, { jurisdiction: "ear99", origin: "gov", cuiMarked: "marked", cuiCategories: ["cti"], cuiDissem: ["fedcon", "relto"], owner: "government" }),
    expect: {
      stages: { government: "cui" }, banner: "CUI//SP-CTI//FEDCON/REL TO [USA, LIST]",
      markings: ["m-cui-banner", "m-cui-block"], notMarkings: ["m-cui-block-dist", "m-dist-statement"]
    }
  },
  {
    name: "a document the agency keeps away from contractors",
    answers: Object.assign({}, BASE, { jurisdiction: "ear99", origin: "gov", cuiMarked: "marked", cuiCategories: ["prvcy"], cuiDissem: ["nocon"], owner: "government" }),
    expect: { stages: { government: "cui" }, banner: "CUI//PRVCY//NOCON", lights: { "us-employee": "stop", "us-supplier": "stop" } }
  },
  {
    name: "commercial software for a civilian agency",
    answers: Object.assign({}, BASE, { kind: "software", jurisdiction: "ear99", origin: "contract", cuiMarked: "none", owner: "ours", destination: "civilian", dataType: "sw-com" }),
    expect: { stages: { ownership: "far-commercial" }, markings: ["m-far-commercial-software"], notMarkings: ["m-far-limited", "m-dfars-restricted"] }
  },
  {
    name: "small business research data for a defense customer",
    answers: Object.assign({}, BASE, { jurisdiction: "ear99", origin: "contract", cuiMarked: "none", owner: "ours", destination: "dod", dataType: "tech-noncom", funding: "sbir" }),
    expect: { stages: { government: "fci", ownership: "dfars-sbir-rights" }, layers: { proprietary: "applies" }, markings: ["m-dfars-sbir"], notMarkings: ["m-dfars-limited", "m-cui-banner"] }
  },
  {
    name: "a USML item where the document holds no know-how",
    answers: Object.assign({}, BASE, { jurisdiction: "usml", required: "no", origin: "none", owner: "ours", destination: "internal", secret: "yes" }),
    expect: { stages: { export: "itar-unconfirmed" }, layers: { itar: "check", ear: "clear" }, lights: { "foreign-employee": "stop" } }
  },
  {
    name: "a document with distribution statement F",
    answers: Object.assign({}, BASE, { jurisdiction: "usml", required: "yes", origin: "gov", cuiMarked: "dist", cuiCategories: ["cti"], distLetter: "F", owner: "government" }),
    expect: { stages: { government: "cui" }, markings: ["m-dist-statement-f", "m-cui-block-dist"], notMarkings: ["m-dist-statement"] }
  },
  {
    name: "unmarked export-controlled data a defense contract produced",
    answers: Object.assign({}, BASE, { jurisdiction: "usml", required: "yes", usml: "XI", origin: "contract", cuiMarked: "none", owner: "ours", destination: "dod", dataType: "tech-noncom", funding: "private" }),
    expect: { stages: { government: "cui-unmarked-export", ownership: "dfars-limited-rights" }, layers: { cui: "check" }, handling: ["h-cui-storage", "h-cui-storage-paper"] }
  },
  {
    name: "research results the company keeps secret",
    answers: Object.assign({}, BASE, { public: "research", origin: "own", owner: "ours", destination: "internal", secret: "yes" }),
    expect: { stages: { export: "export-research-held" }, layers: { itar: "check", ear: "check" }, lights: { "foreign-employee": "stop" } }
  },
  {
    name: "someone else's data delivered with unlimited rights",
    answers: Object.assign({}, BASE, { jurisdiction: "ear99", origin: "contract", cuiMarked: "none", owner: "third", destination: "dod", dataType: "tech-noncom", funding: "government" }),
    expect: { stages: { ownership: "dfars-unlimited-rights" }, lights: { government: "ok", "us-supplier": "stop", "foreign-company": "stop", public: "stop" } }
  },
  {
    name: "a civilian deliverable whose funding is unknown",
    answers: Object.assign({}, BASE, { jurisdiction: "ear99", origin: "contract", cuiMarked: "none", owner: "ours", destination: "civilian", dataType: "tech-noncom", funding: "unsure" }),
    expect: { stages: { ownership: "far-funding-open" }, lights: { government: "stop" } }
  },
  {
    name: "business information going to a defense agency",
    answers: { classified: "no", kind: "business", public: "none", origin: "own", owner: "ours", destination: "dod", secret: "yes" },
    expect: { stages: { ownership: "trade-secret" }, lights: { government: "conditions" } }
  },
  {
    name: "unmarked export-controlled data for a civilian agency",
    answers: Object.assign({}, BASE, { jurisdiction: "usml", required: "yes", usml: "XI", origin: "contract", cuiMarked: "none", owner: "ours", destination: "civilian", dataType: "tech-noncom", funding: "private" }),
    expect: { stages: { government: "fci" }, layers: { cui: "clear" } }
  },
  {
    name: "a no-contractors document and the company's other recipients",
    answers: Object.assign({}, BASE, { jurisdiction: "ear99", origin: "gov", cuiMarked: "marked", cuiCategories: ["prvcy"], cuiDissem: ["nocon"], owner: "government" }),
    expect: { stages: { government: "cui" }, lights: { "foreign-employee": "stop", "foreign-company": "stop", cloud: "stop" } }
  },
];

function runScenario(engine, name, answers, expect) {
  const r = engine.evaluate(answers, { today: "2026-12-03" });
  const tag = "scenario " + name + ": ";
  const clean = engine.sanitize(answers);
  same(clean, answers, tag + "every answer is valid and visible");
  if (expect.stop !== undefined) check((r.stop ? r.stop.id : null) === expect.stop, tag + "stop", "got " + (r.stop && r.stop.id));
  Object.keys(expect.stages || {}).forEach((s) => check(r.stages[s] === expect.stages[s], tag + "stage " + s, "got " + r.stages[s] + ", wanted " + expect.stages[s]));
  Object.keys(expect.layers || {}).forEach((l) => { const got = r.layers.find((x) => x.id === l).status; check(got === expect.layers[l], tag + "layer " + l, "got " + got + ", wanted " + expect.layers[l]); });
  if (expect.banner !== undefined) check((r.cui ? r.cui.banner : null) === expect.banner, tag + "banner", "got " + (r.cui && r.cui.banner) + ", wanted " + expect.banner);
  const ids = r.markings.map((m) => m.id);
  (expect.markings || []).forEach((id) => check(ids.includes(id), tag + "has marking " + id, "markings were " + ids.join(", ")));
  (expect.notMarkings || []).forEach((id) => check(!ids.includes(id), tag + "has no marking " + id));
  const rules = [].concat(...r.handling.map((d) => d.rules.map((x) => x.id)));
  (expect.handling || []).forEach((id) => check(rules.includes(id), tag + "has handling rule " + id));
  Object.keys(expect.lights || {}).forEach((rec) => { const got = (r.sharing.find((s) => s.id === rec) || {}).light; check(got === expect.lights[rec], tag + "light for " + rec, "got " + got + ", wanted " + expect.lights[rec]); });
  if (expect.complete !== false && expect.stop === undefined) check(r.complete, tag + "is complete", "next question would be " + r.nextQuestionId);
}

function scenarioTests(data, engine) {
  start("scenarios");
  check(data.examples.length >= 5, "the data has examples");
  data.examples.forEach((ex) => {
    check(ex.label && ex.blurb && ex.expect, "example " + ex.id + " has a label, a blurb and an expect block");
    runScenario(engine, ex.id, ex.answers, ex.expect || {});
  });
  SCENARIOS.forEach((s) => runScenario(engine, "extra, " + s.name, s.answers, s.expect));

  // Reading real legends back: each one lands on its own verdict.
  const legend = (id) => data.markings[id].text;
  [["m-dfars-sbir", "dfars-sbir-rights"], ["m-far-sbir", "far-sbir-rights"], ["m-far-limited", "far-limited-rights"],
   ["m-far-restricted", "far-restricted-rights"], ["m-dfars-limited", "dfars-limited-rights"], ["m-proposal-title", "proposal-data"]
  ].forEach(([id, want]) => { const got = engine.decode(legend(id)).result.stages.ownership; check(got === want, "decoder: " + id + " reads as " + want, "got " + got); });
  check(engine.decode("Not approved for public release").hits.length === 0, "decoder: a negated release statement is not statement A");
  let d = engine.decode("CUI//SP-CTI\nApproved for public release; distribution is unlimited.");
  check(d.answers["public"] === undefined && d.answers.cuiMarked === "marked", "decoder: a CUI banner outranks a public release statement", JSON.stringify(d.answers));
  check(engine.decode("It went in one ear and out the other.").hits.length === 0, "decoder: the word ear is not the EAR");
  check(engine.decode("Subject to the EAR.").hits.some((h) => h.id === "d-ear-named"), "decoder: the EAR in capitals is the EAR");
  ["SUBJECT TO THE EXPORT ADMINISTRATION REGULATIONS", "15 cfr 744", "15 CFR § 734.3"].forEach((t) =>
    check(engine.decode(t).hits.some((h) => h.id === "d-ear-named"), "decoder: " + t + " names the EAR"));
  check(!engine.decode(legend("m-far-limited")).hits.some((h) => h.id === "d-limited-rights"), "decoder: a FAR limited rights notice gets no DoD reading");
  check(!engine.decode(legend("m-dfars-sbir")).hits.some((h) => h.id === "d-gpr"), "decoder: the SBIR legend gets no government purpose rights reading");
  check(engine.decode(legend("m-dfars-gpr-software")).answers.dataType === "sw-noncom", "decoder: the software GPR legend reads as software");
  d = engine.decode("Controlled by: Army Program Office\nApproved for public release; distribution is unlimited.");
  check(d.answers["public"] === undefined && d.answers.classified === "no", "decoder: setting a release aside keeps the other answers", JSON.stringify(d.answers));
  d = engine.decode("Decontrolled by: Army Program Office\nApproved for public release; distribution is unlimited.");
  check(d.answers["public"] === "released", "decoder: a decontrol line is not a CUI marking", JSON.stringify(d.answers));
  d = engine.decode("Prepared by the Avionics SBU.\nApproved for public release; distribution is unlimited.");
  check(d.answers["public"] === "released", "decoder: a legacy marking does not outrank statement A", JSON.stringify(d.answers));
}

/* ------------------------------------------------------------------ run */

engineTests();
let data = null, engine = null;
start("data");
try {
  data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  engine = ControlStack.create(data);
  check(true, "control-stack.json parses and the engine accepts it");
} catch (e) {
  check(false, "control-stack.json parses and the engine accepts it", e.message);
}
if (engine) { dataTests(data, engine); scenarioTests(data, engine); }

console.log("");
Object.keys(tally).forEach((name) => console.log(name.padEnd(10) + tally[name].passed + " passed, " + tally[name].failed + " failed"));
console.log(failed === 0 ? "All " + passed + " checks passed." : failed + " of " + (passed + failed) + " checks FAILED.");
process.exit(failed === 0 ? 0 : 1);

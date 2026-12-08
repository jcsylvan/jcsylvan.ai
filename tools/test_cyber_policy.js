#!/usr/bin/env node
/*
 * Tests for Cyber Policy Check. Standard library only.
 *
 *   node tools/test_cyber_policy.js            run everything, exit non-zero on any failure
 *   node tools/test_cyber_policy.js --verbose  also print each passing check
 *   node tools/test_cyber_policy.js --data=F   check another data file, for example a draft
 *
 * Four sections:
 *   1. Engine    unit tests against a small fixture kept in this file
 *   2. Data      integrity checks on cyber-policy.json (references, reachability, punctuation, spelling)
 *   3. Examples  every examples[].expect in the data, plus the CASES table below
 *   4. Reader    every reader pattern against its own sample, plus a speed check
 *
 * Run it after any change to cyber-policy.json or cyber-policy.js. A failure names the offender.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const CyberPolicy = require(path.join(ROOT, "cyber-policy.js"));
const VERBOSE = process.argv.includes("--verbose");
const DATA_ARG = process.argv.find(function (a) { return a.indexOf("--data=") === 0; });
const DATA_FILE = DATA_ARG ? path.resolve(DATA_ARG.slice(7)) : path.join(ROOT, "cyber-policy.json");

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
function near(a, b, label) { return check(typeof a === "number" && Math.abs(a - b) < 0.01, label, "got " + a + ", wanted " + b); }
function throws(fn, needle, label) {
  try { fn(); } catch (e) { return check(String(e.message).includes(needle), label, "error was: " + e.message); }
  return check(false, label, "did not throw");
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/* ------------------------------------------------------------------ 1. Engine */

function fixture() {
  const cover = (extra) => Object.assign({ type: "coverage", plain: "p", why: "w", states: {
    full: { rating: "ok", finding: "Covered." },
    sublimit: { rating: "watch", finding: "Capped.", ask: "Raise the cap?" },
    none: { rating: "gap", finding: "Not covered.", ask: "Add it?" } } }, extra);
  return {
    ratings: { strong: { label: "Strong" }, ok: { label: "Standard" }, watch: { label: "Watch" }, gap: { label: "Gap" }, unknown: { label: "Find out" } },
    words: { full: "Full limit", sublimit: "Capped at {amount}", sublimitOpen: "Capped", none: "Not covered",
      unknown: "Can't tell", blank: "[not entered]", noAmount: "no amount yet", findOut: "Find this out." },
    citations: { "c-one": { label: "One", url: "https://example.com/1" }, "c-two": { label: "Two", url: "https://example.com/2" } },
    profile: [
      { id: "revenue", type: "money", text: "Revenue?" },
      { id: "cards", type: "single", text: "Cards?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] },
      { id: "volume", type: "number", text: "Card volume?", unit: "cards", showIf: { q: "cards", is: "yes" } }
    ],
    sections: [{ id: "numbers", title: "Numbers" }, { id: "cover", title: "Coverages" }, { id: "wording", title: "Wording" }],
    terms: [
      { id: "limit", section: "numbers", type: "money", name: "Limit", text: "Limit?", plain: "p", why: "w", core: true },
      { id: "retention", section: "numbers", type: "money", name: "Retention", text: "Retention?", plain: "p", why: "w",
        rules: [{ when: { q: "retention", gt: { of: "revenue", pct: 1 } }, rating: "watch",
          finding: "Retention of {retention} is over 1% of revenue of {revenue}.", ask: "Lower it?" }] },
      { id: "wait", section: "numbers", type: "number", unit: "hours", unitOne: "hour", max: 720, name: "Waiting period", text: "Hours?",
        plain: "p", why: "w", core: true, unknown: { ask: "What is the waiting period?" },
        rules: [
          { when: { q: "wait", lte: 8 }, rating: "ok", finding: "{wait} is normal." },
          { when: { q: "wait", gt: 8, lte: 12 }, rating: "watch", finding: "{wait} is long.", ask: "Shorten the wait?" },
          { when: { q: "wait", gt: 12 }, rating: "gap", finding: "{wait} is very long.", ask: "Shorten the wait?" }] },
      { id: "coins", section: "numbers", type: "number", unit: "%", max: 100, name: "Coinsurance", text: "Percent?", plain: "p", why: "w" },
      cover({ id: "bi", section: "cover", name: "Business interruption", text: "BI?", core: true, cite: "c-one",
        rules: [{ when: { q: "bi.amount", lt: { of: "limit", pct: 25 } }, rating: "gap",
          finding: "A cap of {bi.amount} is under a quarter of {limit}.", ask: "Raise the cap?", cite: "c-two" }] }),
      cover({ id: "ransom", section: "cover", name: "Extortion", text: "Ransom?" }),
      cover({ id: "pci", section: "cover", name: "Card fines", text: "PCI?", showIf: { q: "cards", is: "yes" } }),
      { id: "war", section: "wording", type: "choice", name: "War", text: "War?", plain: "p", why: "w", core: true, options: [
        { id: "narrow", label: "It names cyber war only", short: "Narrow", rating: "strong", finding: "Good." },
        { id: "std", label: "Standard", rating: "ok", finding: "Fine." },
        { id: "broad", label: "Broad", rating: "gap", finding: "Bad.", ask: "Narrow the war exclusion?" }] },
      { id: "carve", section: "wording", type: "choice", name: "Carve-back", text: "Carve-back?", plain: "p", why: "w",
        showIf: { q: "war", in: ["std", "broad"] }, options: [
          { id: "yes", label: "Yes", rating: "ok", finding: "Has one." },
          { id: "no", label: "No", rating: "watch", finding: "Has none.", ask: "Add it?" }] }
    ],
    checks: [
      { id: "k-ransom-coins", term: "ransom", rating: "watch", title: "Coinsurance on ransom",
        when: { all: [{ q: "ransom", in: ["full", "sublimit"] }, { q: "coins", gt: 0 }] },
        finding: "You pay {coins} of any ransom.", ask: "Remove the coinsurance?" },
      { id: "k-low-cover", term: "ransom", rating: "gap", when: { q: "ransom.cover", lt: 50000 },
        finding: "At most {ransom.cover} for a ransom.", ask: "Add it?" }
    ],
    roles: { limit: "limit", retention: "retention" },
    scenarios: [
      { id: "outage", title: "Outage", plain: "p",
        inputs: [{ id: "days", label: "Days", unit: "days", value: 10, max: 365 }, { id: "share", label: "Share", unit: "percent", value: 50 },
          { id: "demand", label: "Ransom", unit: "usd", value: 100000, cite: "c-one" }],
        lines: [
          { id: "income", label: "Lost income", loss: [{ answer: "revenue", per: 365 }, { input: "share", pct: true }, { input: "days" }], cover: "bi", wait: "wait", days: "days" },
          { id: "demand", label: "Ransom", loss: [{ input: "demand" }], cover: "ransom", coinsurance: "coins" },
          { id: "fines", label: "Card fines", loss: [20000], cover: "pci", when: { q: "cards", is: "yes" } },
          { id: "upgrades", label: "Upgrades", loss: [5000] }] },
      { id: "cards-only", title: "Card breach", plain: "p", showIf: { q: "cards", is: "yes" }, inputs: [], lines: [{ id: "fines", label: "Fines", loss: [1000], cover: "pci" }] }
    ],
    reader: { fullTextMin: 200, patterns: [
      { id: "r-war", term: "war", re: "\\bwar\\b", label: "War exclusion", meaning: "m", tone: "neutral" },
      { id: "r-final", re: "final\\s+adjudication", label: "Final adjudication", meaning: "m", tone: "good", missing: "No final adjudication wording was found." },
      { id: "r-wait", term: "wait", re: "waiting period (?:of )?(?:\\w+ )?\\(?(\\d+)\\)? hours", label: "Waiting period", meaning: "m", tone: "neutral", capture: { term: "wait" } },
      { id: "r-bi-none", term: "bi", re: "does not cover business interruption", label: "No BI", meaning: "m", tone: "bad", implies: { bi: "none" } },
      { id: "r-bi-full", term: "bi", re: "business interruption is covered", label: "BI", meaning: "m", tone: "good", implies: { bi: "full" } },
      { id: "r-ransom-quote", term: "ransom", re: "the insured's \"ransom\"", label: "Quoted", meaning: "m", tone: "neutral", implies: { ransom: "full" } }] },
    glossary: [{ term: "Retention", plain: "The part you pay first." }],
    examples: []
  };
}

function engineTests() {
  start("engine");
  const eng = CyberPolicy.create(fixture());
  const base = { revenue: 3650000, cards: "yes", limit: 1000000, retention: 10000, wait: 24, coins: 20,
    bi: "sublimit", "bi.amount": 30000, ransom: "full", pci: "none", war: "narrow" };

  // helpers
  same(CyberPolicy.money(1250000), "$1,250,000", "money: thousands separators");
  same(CyberPolicy.money(999), "$999", "money: under a thousand");
  same(CyberPolicy.money(0), "$0", "money: zero");
  same(CyberPolicy.money(NaN), "", "money: not a number");
  same(CyberPolicy.grouped(50000), "50,000", "grouped: thousands separators");
  same(CyberPolicy.grouped(12.5), "12.5", "grouped: keeps a decimal");
  same(CyberPolicy.grouped(1234567.891), "1,234,567.89", "grouped: two decimal places at most");
  same(CyberPolicy.grouped(7), "7", "grouped: small numbers are untouched");
  same(CyberPolicy.grouped("7"), "", "grouped: not a number");
  [["$1,000,000", 1000000], ["250k", 250000], ["1.5m", 1500000], ["2 million", 2000000], ["$5MM", 5000000], ["0", 0],
    ["1,250,000.50", 1250000.5], ["3 Billion", 3000000000], ["75 thousand", 75000], [" 10000 ", 10000]]
    .forEach(([t, n]) => same(CyberPolicy.parseAmount(t), n, "parseAmount: " + JSON.stringify(t)));
  ["", "abc", "-5", "1,00", "$", "1e9", "12 dollars", "5kk", null, undefined, {}, "1.2.3"]
    .forEach((t) => same(CyberPolicy.parseAmount(t), null, "parseAmount refuses " + JSON.stringify(t)));

  // settle
  let s = eng.settle(base);
  same(s.answers.limit, 1000000, "settle: keeps a money answer");
  same(s.answers["bi.amount"], 30000, "settle: keeps the amount of a capped coverage");
  check(s.visible.pci && s.visible.volume, "settle: questions that depend on a yes are shown");
  s = eng.settle(Object.assign({}, base, { cards: "no", volume: 9 }));
  check(!s.visible.pci && !own(s.answers, "pci") && !own(s.answers, "volume"), "settle: a hidden question loses its answer");
  s = eng.settle({ limit: "lots", retention: -1, wait: 9999, bi: "maybe", "bi.amount": 5, war: "nuclear", cards: "unknown", revenue: "unknown", coins: Infinity });
  same(s.answers, {}, "settle: unreadable answers are dropped");
  s = eng.settle({ bi: "full", "bi.amount": 5 });
  check(!own(s.answers, "bi.amount"), "settle: an amount is kept only with a cap");
  s = eng.settle({ wait: "unknown", bi: "unknown", war: "unknown", limit: "unknown" });
  same(s.answers, { limit: "unknown", wait: "unknown", bi: "unknown", war: "unknown" }, "settle: a term can be answered as unknown");
  s = eng.settle(Object.create({ limit: 5 }));
  same(s.answers, {}, "settle: inherited keys are ignored");
  [null, undefined, 7, "x", []].forEach((bad) => same(eng.settle(bad).answers, {}, "settle: survives " + JSON.stringify(bad)));
  s = eng.settle({ war: "narrow", carve: "yes" });
  check(!s.visible.carve && !own(s.answers, "carve"), "settle: a term can hide behind an earlier term");
  check(eng.settle({ war: "broad", carve: "no" }).answers.carve === "no", "settle: and show when the earlier answer fits");

  // evaluate
  let r = eng.evaluate(base);
  same(r.terms.bi.rating, "gap", "evaluate: a rule replaces the plain finding");
  same(r.terms.bi.findings[0].text, "A cap of $30,000 is under a quarter of $1,000,000.", "evaluate: fill-ins are replaced");
  same(r.terms.bi.findings[0].cite, ["c-two"], "evaluate: a rule's own source wins");
  same(r.terms.bi.text, "Capped at $30,000", "evaluate: the answer is described");
  same(r.terms.wait.rating, "gap", "evaluate: number bands pick the right rule");
  same(r.terms.wait.findings[0].text, "24 hours is very long.", "evaluate: a number carries its unit");
  same(r.terms.war.rating, "strong", "evaluate: a choice takes its option's rating");
  same(r.terms.war.text, "Narrow", "evaluate: a choice shows its short label");
  same(r.terms.ransom.rating, "watch", "evaluate: a check can worsen a term");
  same(r.terms.ransom.findings.map((f) => f.kind), ["check", "state"], "evaluate: worst finding first inside a term");
  same(r.terms.ransom.findings[0].title, "Coinsurance on ransom", "evaluate: a check can carry its own title");
  same(r.terms.ransom.findings[0].text, "You pay 20% of any ransom.", "evaluate: percent units have no space");
  same(r.terms.limit.rating, "noted", "evaluate: a number with no rule is noted");
  same(r.terms.retention.rating, "noted", "evaluate: a relative rule stays quiet below its line");
  same(r.terms.pci.rating, "gap", "evaluate: a coverage state rates itself");
  same(r.counts, { gap: 3, watch: 1, unknown: 0, ok: 0, strong: 1, noted: 3, unanswered: 0 }, "evaluate: counts are per term");
  same(r.findings.map((f) => f.rating), ["gap", "gap", "gap", "watch", "ok", "strong"], "evaluate: findings are listed worst first");
  same(r.asks.map((a) => a.text), ["Shorten the wait?", "Raise the cap?", "Add it?", "Remove the coinsurance?"], "evaluate: questions for the broker, worst first, no repeats");
  same(r.progress, { answered: 8, total: 8, coreAnswered: 4, coreTotal: 4 }, "evaluate: progress counts visible terms");
  check(!r.terms.carve.visible && r.terms.carve.rating === null, "evaluate: a hidden term has no rating");

  r = eng.evaluate({ revenue: 500000, retention: 10000 });
  same(r.terms.retention.rating, "watch", "evaluate: a relative rule fires above its line");
  same(r.terms.retention.findings[0].text, "Retention of $10,000 is over 1% of revenue of $500,000.", "evaluate: fill-ins read profile answers");
  same(r.counts.unanswered, 6, "evaluate: unanswered terms are counted");
  r = eng.evaluate({ retention: 10000 });
  same(r.terms.retention.rating, "noted", "evaluate: a relative rule needs both numbers");

  r = eng.evaluate({ wait: "unknown", bi: "unknown" });
  same(r.terms.wait.rating, "unknown", "evaluate: unknown is its own rating");
  same(r.terms.wait.findings[0].ask, "What is the waiting period?", "evaluate: unknown asks the term's own question");
  same(r.terms.bi.findings[0].ask, "BI?", "evaluate: unknown falls back to the question text");
  same(r.terms.bi.findings[0].text, "Find this out.", "evaluate: unknown uses the standard wording");
  same(r.terms.wait.text, "Can't tell", "evaluate: unknown is described");

  r = eng.evaluate({ limit: 40000, ransom: "full" });
  same(r.terms.ransom.findings.map((f) => f.id), ["k-low-cover", "ransom:full"], "evaluate: cover is the limit when covered in full");
  same(r.terms.ransom.findings[0].text, "At most $40,000 for a ransom.", "evaluate: a cover fill-in is money");
  r = eng.evaluate({ ransom: "none" });
  same(r.terms.ransom.findings.map((f) => f.id), ["ransom:none", "k-low-cover"], "evaluate: cover is zero when not covered");
  same(r.asks.map((a) => a.text), ["Add it?"], "evaluate: the same question is asked once");
  r = eng.evaluate({ ransom: "full" });
  same(r.terms.ransom.findings.map((f) => f.id), ["ransom:full"], "evaluate: cover is unknown without a limit");
  r = eng.evaluate({ bi: "sublimit" });
  same([r.terms.bi.rating, r.terms.bi.text], ["watch", "Capped"], "evaluate: a cap with no amount still rates");
  const f2 = fixture(); f2.terms[4].states.sublimit.finding = "Capped at {bi.amount} of {bi.cover}.";
  same(CyberPolicy.create(f2).evaluate({ bi: "sublimit" }).terms.bi.findings[0].text, "Capped at no amount yet of [not entered].", "evaluate: a missing amount has its own words");
  r = eng.evaluate({ wait: 1 });
  same(r.terms.wait.text, "1 hour", "evaluate: one of a unit is singular");
  r = eng.evaluate({ wait: 8 });
  same(r.terms.wait.rating, "ok", "evaluate: band edges belong to the lower band");
  same(eng.evaluate({ wait: 12 }).terms.wait.rating, "watch", "evaluate: upper edge of the middle band");
  same(eng.evaluate({}).findings, [], "evaluate: no answers, no findings");
  same(eng.describe({ war: "std" }, "war"), "Standard", "describe: falls back to the label");
  same(eng.describe({}, "war"), "", "describe: empty without an answer");
  check(eng.test({ wait: 5 }, { not: { q: "wait", gt: 6 } }), "test: not");
  check(eng.test({ wait: 5 }, { any: [{ q: "wait", gt: 6 }, { q: "wait", lt: 6 }] }), "test: any");
  check(!eng.test({}, { q: "wait", lt: 6 }), "test: a missing number never compares");
  check(!eng.test({ wait: "unknown" }, { q: "wait", lt: 6 }), "test: unknown never compares");
  check(eng.test({ wait: "unknown" }, { q: "wait", is: "unknown" }), "test: unknown can be matched by name");

  // stress
  let st = eng.stress(base);
  same(st.map((x) => x.id), ["outage", "cards-only"], "stress: scenarios that fit are run");
  same(eng.stress(Object.assign({}, base, { cards: "no" })).map((x) => x.id), ["outage"], "stress: a scenario can depend on the profile");
  let o = st[0], line = (id) => o.lines.filter((l) => l.id === id)[0];
  check(o.ready && o.needs.length === 0, "stress: ready when every number is known");
  near(line("income").loss, 50000, "stress: lost income is revenue per day times share times days");
  near(line("income").waitCut, 5000, "stress: the waiting period removes its share");
  near(line("income").retentionCut, 10000, "stress: the retention comes off the first covered cost");
  near(line("income").capCut, 5000, "stress: the cap removes what is left above it");
  near(line("income").low, 30000, "stress: the capped line pays the cap");
  near(line("demand").retentionCut, 0, "stress: a retention already paid is not taken twice");
  near(line("demand").low, 80000, "stress: coinsurance leaves the insured a share");
  near(line("demand").coinsuranceCut, 20000, "stress: and reports that share");
  same([line("fines").state, line("fines").low], ["none", 0], "stress: an excluded coverage pays nothing");
  same([line("upgrades").state, line("upgrades").high], ["uninsured", 0], "stress: a line with no coverage is uninsured");
  near(o.total.loss, 175000, "stress: total loss");
  near(o.total.paidLow, 110000, "stress: the policy pays loss above the retention, up to each cap");
  near(o.total.retention, 10000, "stress: the retention taken is reported");
  near(o.total.youHigh, 65000, "stress: the rest is the insured's");
  check(o.total.certain, "stress: certain when nothing is unknown");
  same(o.flags, { waitMissing: false, retentionMissing: false, limitMissing: false }, "stress: no flags when complete");

  o = eng.stress(Object.assign({}, base, { limit: 60000 }))[0];
  near(o.total.paidHigh, 60000, "stress: the policy limit caps the payment");
  near(o.total.limitCut, 50000, "stress: and the cut is reported");
  o = eng.stress(Object.assign({}, base, { cards: "no", pci: undefined }))[0];
  check(!o.lines.some((l) => l.id === "fines"), "stress: a line can depend on an answer");
  o = eng.stress({ revenue: 3650000, ransom: "unknown", bi: "sublimit" })[0];
  line = (id) => o.lines.filter((l) => l.id === id)[0];
  same([line("demand").state, line("demand").low, line("demand").high], ["unknown", 0, 100000], "stress: an unknown coverage gives a range");
  same(line("income").state, "sublimitOpen", "stress: a cap with no amount gives a range");
  check(!o.total.certain && o.total.paidLow === 0 && o.total.paidHigh === 150000, "stress: the total carries the range");
  same(o.flags, { waitMissing: true, retentionMissing: true, limitMissing: true }, "stress: missing numbers are flagged");
  o = eng.stress({ bi: "full" })[0];
  check(!o.ready && o.total === null, "stress: not ready without the numbers it needs");
  same(o.needs, ["revenue"], "stress: and it names them");
  o = eng.stress(base, { outage: { days: 20, demand: 0, share: "x", bogus: 4 } })[0];
  same(o.inputs.map((i) => i.value), [20, 50, 0], "stress: a reader's own numbers replace the standard ones");
  same(o.inputs[0].standard, 10, "stress: and the standard value is kept for show");
  o = eng.stress(base, { outage: { days: 9999 } })[0];
  same(o.inputs[0].value, 365, "stress: an input respects its maximum");
  o = eng.stress(base, { outage: { days: 0 } })[0];
  near(o.lines[0].loss, 0, "stress: zero days is zero loss");
  near(o.lines[0].low, 0, "stress: and pays nothing");
  o = eng.stress(Object.assign({}, base, { wait: 480 }), { outage: { days: 10 } })[0];
  near(o.lines[0].low, 0, "stress: a wait longer than the outage pays nothing");
  same([o.lines[0].retentionCut, o.lines[1].retentionCut, o.lines[1].low], [0, 10000, 72000], "stress: the retention moves on to the next covered cost");
  o = eng.stress(Object.assign({}, base, { retention: 60000 }))[0];
  same([o.lines[0].retentionCut, o.lines[0].low, o.lines[1].retentionCut, o.lines[1].low], [45000, 0, 15000, 68000], "stress: a large retention runs across the costs in order");
  o = eng.stress(Object.assign({}, base, { "bi.amount": 900000, coins: 50, ransom: "sublimit", "ransom.amount": 40000 }))[0];
  same([o.lines[1].coinsuranceCut, o.lines[1].capCut, o.lines[1].low], [50000, 10000, 40000], "stress: coinsurance applies before the cap");
  o = eng.stress(Object.assign({}, base, { retention: 5000000 }))[0];
  same([o.total.paidLow, o.total.youLow], [0, 175000], "stress: a retention above the claim leaves it all with the insured");
  same(eng.stress(null).length, 1, "stress: survives no answers");
  same(eng.stress(base)[0].cap, null, "stress: no event cap unless the scenario names one");

  // stress: a restoration period in days, first-hour wording and one cap on the whole event
  const fx = fixture();
  fx.terms.splice(4, 0, { id: "restore", section: "numbers", type: "number", unit: "days", unitOne: "day", max: 730,
    name: "Restoration period", text: "Days?", plain: "p", why: "w" });
  fx.terms.push({ id: "back", section: "wording", type: "choice", name: "Waiting period wording", text: "Which?", plain: "p", why: "w", options: [
    { id: "first", label: "Pays from the first hour", rating: "strong", finding: "Good." },
    { id: "never", label: "Never pays those hours", rating: "ok", finding: "Fine." }] });
  fx.terms.push({ id: "event", section: "cover", type: "coverage", name: "Event cap", text: "Cap?", plain: "p", why: "w", states: {
    full: { rating: "ok", finding: "No cap." }, sublimit: { rating: "watch", finding: "Capped.", ask: "Raise it?" }, none: { rating: "gap", finding: "Out.", ask: "Add it?" } } });
  Object.assign(fx.scenarios[0].lines[0], { limitDays: "restore", fromStart: { q: "back", is: "first" } });
  Object.assign(fx.scenarios[0], { cap: "event", capLabel: "Cap on the whole event" });
  const eng2 = CyberPolicy.create(fx);
  const base2 = Object.assign({}, base, { event: "full" });
  o = eng2.stress(base2)[0];
  near(o.total.paidLow, 110000, "stress: an event covered in full changes nothing");
  same([o.cap.term, o.cap.label, o.cap.state, o.cap.cut], ["event", "Cap on the whole event", "full", 0], "stress: the event cap is reported");
  near(o.lines[0].daysCut, 0, "stress: no restoration period entered, no cut");
  o = eng2.stress(Object.assign({}, base2, { restore: 4 }))[0];
  near(o.lines[0].daysCut, 30000, "stress: days past the restoration period are not paid");
  near(o.lines[0].waitCut, 5000, "stress: the waiting period still comes off");
  near(o.lines[0].low, 5000, "stress: what is left above the retention is paid");
  near(o.lines[0].capCut, 0, "stress: and the cap no longer bites");
  o = eng2.stress(Object.assign({}, base2, { restore: 400 }))[0];
  near(o.lines[0].daysCut, 0, "stress: a restoration period longer than the outage cuts nothing");
  o = eng2.stress(Object.assign({}, base2, { back: "first", "bi.amount": 900000 }))[0];
  near(o.lines[0].waitCut, 0, "stress: first-hour wording pays the waiting period back");
  near(o.lines[0].low, 40000, "stress: so the whole loss counts, less the retention");
  o = eng2.stress(Object.assign({}, base2, { back: "never", "bi.amount": 900000 }))[0];
  near(o.lines[0].waitCut, 5000, "stress: other wording keeps the waiting period");
  o = eng2.stress(Object.assign({}, base2, { back: "first", wait: 480 }))[0];
  near(o.lines[0].low, 0, "stress: first-hour wording does not help an outage shorter than the wait");
  near(o.lines[0].waitCut, 50000, "stress: the whole loss falls inside the wait");
  o = eng2.stress(Object.assign({}, base2, { event: "sublimit", "event.amount": 50000 }))[0];
  same([o.cap.state, o.cap.amount, o.cap.cut], ["sublimit", 50000, 60000], "stress: an event cap cuts what the lines add up to");
  near(o.total.paidHigh, 50000, "stress: and the retention has already come off");
  o = eng2.stress(Object.assign({}, base2, { event: "none" }))[0];
  same([o.cap.cut, o.total.paidHigh, o.total.youLow], [110000, 0, 175000], "stress: an excluded event pays nothing");
  o = eng2.stress(Object.assign({}, base2, { event: "sublimit" }))[0];
  same([o.cap.state, o.total.paidLow, o.total.paidHigh, o.total.certain], ["sublimitOpen", 0, 110000, false], "stress: an event cap with no amount gives a range");
  o = eng2.stress(base)[0];
  same([o.cap.state, o.total.paidLow, o.total.paidHigh], ["unknown", 0, 110000], "stress: an unanswered event cap gives a range");
  // stress: loss in the waiting period that counts toward the retention
  const fx3 = fixture();
  fx3.terms.push({ id: "back", section: "wording", type: "choice", name: "Waiting period wording", text: "Which?", plain: "p", why: "w", options: [
    { id: "first", label: "Pays from the first hour", rating: "strong", finding: "Good." },
    { id: "counts", label: "Counts toward the retention", rating: "ok", finding: "Fine." },
    { id: "never", label: "Never pays those hours", rating: "watch", finding: "Hm.", ask: "Change it?" }] });
  Object.assign(fx3.scenarios[0].lines[0], { fromStart: { q: "back", is: "first" }, creditWait: { q: "back", is: "counts" } });
  const eng3 = CyberPolicy.create(fx3);
  const base3 = Object.assign({}, base, { "bi.amount": 900000 });
  o = eng3.stress(Object.assign({}, base3, { back: "never" }))[0];
  same([o.lines[0].waitCredit, o.total.waitCredit, o.total.retention, o.total.paidLow], [0, 0, 10000, 115000], "stress: no credit unless the wording gives one");
  o = eng3.stress(Object.assign({}, base3, { back: "counts" }))[0];
  near(o.lines[0].waitCut, 5000, "stress: wording that counts the wait still leaves those hours unpaid");
  near(o.lines[0].waitCredit, 5000, "stress: and credits them against the retention");
  same([o.total.waitCredit, o.total.retention, o.total.paidLow, o.total.youHigh], [5000, 5000, 120000, 55000], "stress: so less of the retention is left to pay");
  o = eng3.stress(Object.assign({}, base3, { back: "counts", retention: 2000 }))[0];
  same([o.total.waitCredit, o.total.retention, o.total.paidLow], [2000, 0, 125000], "stress: the credit stops at the retention");
  o = eng3.stress(Object.assign({}, base3, { back: "counts", bi: "none" }))[0];
  same([o.lines[0].waitCredit, o.total.waitCredit, o.total.retention, o.total.paidLow], [0, 0, 10000, 72000], "stress: no credit from a coverage the policy lacks");
  o = eng3.stress(Object.assign({}, base3, { back: "counts", bi: "unknown" }))[0];
  same([o.total.paidLow, o.total.paidHigh, o.total.certain], [72000, 120000, false], "stress: a credit from an unconfirmed coverage helps only the high end");
  same([o.lines[1].low, o.lines[1].high], [72000, 80000], "stress: and a later cost carries the range");
  o = eng3.stress(Object.assign({}, base3, { back: "first" }))[0];
  same([o.lines[0].waitCut, o.lines[0].waitCredit, o.total.waitCredit], [0, 0, 0], "stress: first-hour wording needs no credit");
  // stress: two lines under one coverage share its cap
  const fx4 = fixture();
  fx4.scenarios[1].lines.push({ id: "more", label: "More fines", loss: [3000], cover: "pci" });
  const eng4 = CyberPolicy.create(fx4);
  const base4 = Object.assign({}, base, { cards: "yes", pci: "sublimit", "pci.amount": 2500, retention: 0 });
  o = eng4.stress(base4).filter((x) => x.id === "cards-only")[0];
  same([o.lines[0].low, o.lines[1].low, o.lines[1].capCut, o.total.paidLow], [1000, 1500, 1500, 2500], "stress: lines under one coverage share its cap");
  o = eng4.stress(Object.assign({}, base4, { retention: 500 })).filter((x) => x.id === "cards-only")[0];
  same([o.lines[0].low, o.lines[1].low, o.lines[1].capCut, o.total.paidLow], [500, 2000, 1000, 2500], "stress: and the retention leaves more of the cap for the later line");
  o = eng4.stress(Object.assign({}, base4, { pci: "full" })).filter((x) => x.id === "cards-only")[0];
  same([o.lines[0].low, o.lines[1].low, o.total.paidLow], [1000, 3000, 4000], "stress: with no cap both lines pay in full");
  let bad = fixture(); bad.scenarios[0].lines[1].creditWait = { q: "war", is: "std" };
  throws(() => CyberPolicy.create(bad), "creditWait needs a wait", "validate: creditWait needs a wait");
  bad = fixture(); bad.scenarios[0].cap = "war"; bad.scenarios[0].capLabel = "x";
  throws(() => CyberPolicy.create(bad), "scenarios.outage.cap must name a coverage term", "validate: an event cap must be a coverage term");
  bad = fixture(); bad.scenarios[0].cap = "ransom";
  throws(() => CyberPolicy.create(bad), "capLabel", "validate: an event cap needs a label");
  bad = fixture(); bad.scenarios[0].lines[1].fromStart = { q: "war", is: "std" };
  throws(() => CyberPolicy.create(bad), "fromStart needs a wait", "validate: fromStart needs a wait");
  bad = fixture(); bad.scenarios[0].lines[0].limitDays = "war";
  throws(() => CyberPolicy.create(bad), "limitDays must name a number term", "validate: limitDays must be a number term");
  bad = fixture(); bad.scenarios[0].lines[1].limitDays = "wait";
  throws(() => CyberPolicy.create(bad), "must name the input that holds the days", "validate: limitDays needs the days input");

  // read
  const text = "This Policy does not cover business interruption. The waiting period of eight (8) hours applies.\n"
    + "We exclude war. War means war. No conduct exclusion applies until final  adjudication.";
  let rd = eng.read(text);
  same(rd.hits.map((h) => h.id), ["r-war", "r-final", "r-wait", "r-bi-none"], "read: finds the clauses");
  same(rd.hits[0].count, 3, "read: counts every match");
  same(rd.hits[0].snippets.length, 3, "read: keeps a few excerpts");
  same(rd.hits[2].value, 8, "read: captures a number");
  same(rd.implied, { wait: 8, bi: "none" }, "read: carries what the wording implies");
  same(rd.hits[1].snippets[0].match, "final adjudication", "read: white space is folded");
  check(rd.hits[3].snippets[0].before === "This Policy " && !rd.hits[3].snippets[0].cutStart, "read: an excerpt at the start is not marked as cut");
  same(rd.missing, [], "read: a short text reports nothing as missing");
  rd = eng.read(text + " Business interruption is covered.");
  same(rd.conflicts, ["bi"], "read: two readings of one term cancel out");
  check(!own(rd.implied, "bi"), "read: and nothing is carried for it");
  rd = eng.read("x ".repeat(150) + "war");
  check(rd.whole, "read: a long text counts as the whole policy");
  same(rd.missing.map((m) => m.id), ["r-final"], "read: and wording that was not found is listed");
  rd = eng.read("the insured’s “ransom”");
  same(rd.implied, { ransom: "full" }, "read: curly quotes are folded");
  rd = eng.read("waiting period of 9999 hours");
  same(rd.implied, {}, "read: a captured number outside the term's range is ignored");
  check(eng.read("war ".repeat(200000)).truncated, "read: very long text is cut and says so");
  same(eng.read("war ".repeat(1000)).hits[0].count, 200, "read: matches are capped");
  [null, undefined, 42, {}].forEach((bad) => same(eng.read(bad).implied, {}, "read: survives " + JSON.stringify(bad)));
  const long = "a".repeat(400) + " war " + "b".repeat(400);
  rd = eng.read(long);
  check(rd.hits[0].snippets[0].before.length <= 111 && rd.hits[0].snippets[0].cutStart && rd.hits[0].snippets[0].cutEnd, "read: excerpts are short and marked as cut");

  // compare
  let cmp = eng.compare([{ name: "A", answers: base }, { name: "B", answers: Object.assign({}, base, { war: "broad", cards: "no" }) }]);
  same(cmp.columns.map((c) => c.name), ["A", "B"], "compare: one column per quote");
  const row = (id) => cmp.rows.filter((x) => x.id === id)[0];
  check(row("war").differs && !row("limit").differs, "compare: rows that differ are flagged");
  same(row("pci").cells.map((c) => c.rating), ["gap", null], "compare: a term one quote cannot see has no rating there");
  same(row("carve").cells.map((c) => c.rating), [null, "unanswered"], "compare: a row appears when any quote can see the term");
  same(cmp.columns[1].counts.gap, 3, "compare: each column carries its counts");
  same(eng.compare([]).rows, [], "compare: no quotes, no rows");
  same(eng.compare(new Array(9).fill({ name: "x", answers: {} })).columns.length, 6, "compare: at most six quotes");
  same(eng.compare([null, "x", { answers: null }]).columns.length, 1, "compare: survives odd entries");

  // create() validation
  const broken = (edit) => () => { const f = fixture(); edit(f); CyberPolicy.create(f); };
  throws(broken((f) => { f.terms[1].id = "limit"; }), "repeats an id", "create: repeated ids are refused");
  throws(broken((f) => { f.terms[0].id = "constructor"; }), "needs an id", "create: ids that shadow built-in names are refused");
  throws(broken((f) => { f.terms[0].id = "unknown"; }), "needs an id", "create: unknown is not an id");
  throws(broken((f) => { f.terms[0].section = "nowhere"; }), "must name a section", "create: a dangling section is refused");
  throws(broken((f) => { f.sections.push({ id: "empty", title: "Empty" }); }), "has no terms", "create: an empty section is refused");
  throws(broken((f) => { f.terms[4].states.none.rating = "bad"; }), "terms.bi.states.none.rating", "create: a bad rating is named");
  throws(broken((f) => { delete f.terms[4].states.full; }), "terms.bi.states.full", "create: a missing state is named");
  throws(broken((f) => { f.terms[7].options[0].cite = "c-nine"; }), "not in citations", "create: a dangling source is refused");
  throws(broken((f) => { f.terms[2].rules[0].when = { q: "wait" }; }), "needs is, in", "create: a condition with no test is refused");
  throws(broken((f) => { f.terms[2].rules[0].when = { q: "nope", is: "x" }; }), "not a profile question or a term", "create: a condition on nothing is refused");
  throws(broken((f) => { f.terms[2].rules[0].when = { q: "war", is: "nuclear" }; }), "is not an answer", "create: a condition on a missing option is refused");
  throws(broken((f) => { f.terms[2].rules[0].when = { q: "war", gt: 3 }; }), "is not one", "create: a number test on a choice is refused");
  throws(broken((f) => { f.terms[2].rules[0].when = { q: "wait.amount", gt: 3 }; }), "only a coverage term", "create: an amount on a number term is refused");
  throws(broken((f) => { f.terms[2].rules[0].when = { q: "wait", gt: { of: "war", pct: 5 } }; }), "is not a number", "create: a share of a choice is refused");
  throws(broken((f) => { f.terms[2].rules[0].when = { q: "cards", is: "unknown" }; }), "is not an answer", "create: a profile question cannot be unknown");
  throws(broken((f) => { f.terms[2].rules[0].when = { all: [] }; }), "non-empty array", "create: an empty all is refused");
  throws(broken((f) => { f.terms[2].rules[0].when = { q: "war", in: "std" }; }), "non-empty array", "create: in must be a list");
  throws(broken((f) => { f.terms[0].showIf = { q: "war", is: "std" }; }), "comes later", "create: showIf cannot look forward");
  throws(broken((f) => { f.terms[0].showIf = { q: "limit", gt: 1 }; }), "comes later", "create: showIf cannot look at itself");
  throws(broken((f) => { f.terms[2].rules[0].finding = "See {nope}."; }), "fill-in {nope}", "create: a fill-in must name a question");
  throws(broken((f) => { f.terms[2].rules[0].finding = "See {wait.amount}."; }), "only a coverage term", "create: an amount fill-in must name a coverage");
  throws(broken((f) => { delete f.terms[2].unit; }), "terms.wait.unit", "create: a number term needs a unit");
  throws(broken((f) => { f.checks[0].term = "nope"; }), "must name a term", "create: a check needs a term");
  throws(broken((f) => { f.checks[1].id = "k-ransom-coins"; }), "repeats an id", "create: repeated check ids are refused");
  throws(broken((f) => { f.roles.limit = "wait"; }), "roles.limit", "create: the limit role must be a money term");
  throws(broken((f) => { f.scenarios[0].lines[0].cover = "war"; }), "must name a coverage term", "create: a line's coverage must be a coverage term");
  throws(broken((f) => { f.scenarios[0].lines[0].loss[1] = { input: "nope" }; }), "does not have", "create: a line's input must exist");
  throws(broken((f) => { f.scenarios[0].lines[0].loss[0] = { answer: "war" }; }), "is not a number", "create: a line's answer must be a number");
  throws(broken((f) => { delete f.scenarios[0].lines[0].days; }), "holds the days", "create: a wait needs its days");
  throws(broken((f) => { f.scenarios[0].inputs[0].unit = "weeks"; }), "must be one of", "create: an input's unit is checked");
  throws(broken((f) => { f.reader.patterns[0].re = "("; }), "reader.patterns.r-war.re", "create: a bad pattern is named");
  throws(broken((f) => { f.reader.patterns[0].re = "a*"; }), "matches empty text", "create: a pattern that matches nothing is refused");
  throws(broken((f) => { f.reader.patterns[0].flags = "gy"; }), "may only use", "create: pattern flags are limited");
  throws(broken((f) => { f.reader.patterns[3].implies = { bi: "sometimes" }; }), "not one of its answers", "create: implies must name a real answer");
  throws(broken((f) => { f.reader.patterns[3].implies = { bi: "unknown" }; }), "not one of its answers", "create: implies cannot be unknown");
  throws(broken((f) => { f.reader.patterns[2].capture = { term: "war" }; }), "number or money term", "create: capture needs a number term");
  throws(broken((f) => { f.citations["c-one"].url = "http://example.com"; }), "https", "create: sources must be https");
  throws(broken((f) => { delete f.words.blank; }), "words.blank", "create: every standard word is needed");
  throws(broken((f) => { delete f.ratings.unknown; }), "ratings.unknown", "create: every rating needs a label");
  throws(() => CyberPolicy.create(null), "must be an object", "create: refuses nothing at all");
}

/* ------------------------------------------------------------------ 2. Data */

const BANNED = [[/—/, "an em dash"], [/–/, "an en dash"], [/;/, "a semicolon"]];
// Regular expressions, addresses and source titles keep their own punctuation.
const VERBATIM = [/^citations\./, /^reader\.patterns\[\d+\]\.re$/, /\.url$/];
const BRITISH = /\b(colour|favour|behaviour|honour|labour|organis|recognis|authoris|minimis|maximis|summaris|analys(?:e|ed|ing)\b|licence|programme|centre|cheque|judgement|whilst|learnt|cancelled|cancelling|modelling|labelled|travelling|fulfil\b|enrol\b|defence|offence|pretence|grey\b|cover\s+(?:is|was)\s+(?:not\s+)?(?:in\s+)?place)/i;
const RATED = ["strong", "ok", "watch", "gap"];

function walk(node, at, visit) {
  visit(node, at);
  if (Array.isArray(node)) node.forEach((v, i) => walk(v, at + "[" + i + "]", visit));
  else if (node && typeof node === "object") Object.keys(node).forEach((k) => walk(node[k], at ? at + "." + k : k, visit));
}

// A small repeatable random source, so the reachability sweep is the same on every run.
function rng(seed) {
  let s = seed >>> 0;
  return function () { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function dataTests(data, engine) {
  start("data");
  const cites = data.citations;
  const defs = {};
  data.profile.forEach((q) => { defs[q.id] = q; });
  data.terms.forEach((t) => { defs[t.id] = t; });

  if (data.draft === true) console.log("  note  " + path.basename(DATA_FILE) + " is still marked as draft content");
  ["updated", "checkedAsOf"].forEach((k) => check(/^\d{4}-\d{2}-\d{2}$/.test(data[k] || ""), k + " is a date"));
  check(typeof data.note === "string" && data.note.length > 40, "note is present");

  // citations: complete, dated, and every one used
  Object.keys(cites).forEach((id) => {
    const c = cites[id];
    check(/^c-[a-z0-9-]+$/.test(id), "citation id " + id + " is c- plus lower case");
    check(typeof c.title === "string" && c.title.length > 3, "citation " + id + " has a title");
    check(/^https:\/\/[^\s"<>]+$/.test(c.url || ""), "citation " + id + " has a clean https url", String(c.url));
    check(/^\d{4}-\d{2}-\d{2}$/.test(c.checked || ""), "citation " + id + " says when it was checked");
  });
  const used = new Set();
  walk(data, "", (node, at) => { if (/(^|\.)cite(\[\d+\])?$/.test(at) && typeof node === "string") used.add(node); });
  const unused = Object.keys(cites).filter((id) => !used.has(id));
  check(unused.length === 0, "every citation is used", "unused: " + unused.join(", "));

  // punctuation and spelling in everything a reader sees
  walk(data, "", (node, at) => {
    if (typeof node !== "string" || VERBATIM.some((re) => re.test(at))) return;
    BANNED.forEach(([re, what]) => check(!re.test(node), "no banned punctuation at " + at, "has " + what + ": " + node.slice(0, 90)));
    const brit = BRITISH.exec(node);
    check(!brit, "American spelling at " + at, brit ? 'has "' + brit[0] + '": ' + node.slice(0, 90) : "");
    check(node === node.trim() && !/ {2,}/.test(node), "tidy white space at " + at, JSON.stringify(node.slice(0, 60)));
  });

  // terms: fully described, sourced, and the short list is short
  data.terms.forEach((t) => {
    const at = "term " + t.id;
    check(t.plain.length >= 40 && t.why.length >= 40, at + " explains itself and why it matters");
    check(/[.?]$/.test(t.plain) && /[.?]$/.test(t.why), at + " explanations end as sentences");
    check(/\?$/.test(t.text), at + " asks a question", t.text);
    check([].concat(t.cite || []).length > 0, at + " has a source");
    check(typeof t.where === "string" && t.where.length > 20, at + " says where to look in the policy");
    if (t.type === "choice") {
      check(t.options.length <= 5, at + " offers five options or fewer");
      check(t.options.some((o) => o.rating === "ok" || o.rating === "strong"), at + " has at least one good answer");
      t.options.forEach((o) => check(!o.short || o.short.length <= 48, at + "." + o.id + " short label fits a table", o.short));
    }
    check(t.unknown && t.unknown.ask, at + " knows what to ask when the reader cannot tell");
  });
  // The short list is the terms everyone sees, plus a few that only show for some businesses.
  const core = data.terms.filter((t) => t.core), always = core.filter((t) => !t.showIf).length;
  check(always >= 8 && always <= 18 && core.length <= 20, "the short list holds 8 to 18 terms for everyone, 20 at most", "it holds " + always + " and " + core.length);
  data.sections.forEach((s) => check(typeof s.blurb === "string" && s.blurb.length > 20, "section " + s.id + " has a blurb"));
  data.profile.forEach((q) => check(typeof q.help === "string" && q.help.length > 10, "profile question " + q.id + " has help text"));

  // every finding that flags a problem tells the reader what to ask
  const everyFinding = [];
  data.terms.forEach((t) => {
    (t.options || []).forEach((o) => everyFinding.push(["terms." + t.id + "." + o.id, o]));
    if (t.states) Object.keys(t.states).forEach((s) => everyFinding.push(["terms." + t.id + "." + s, t.states[s]]));
    (t.rules || []).forEach((r, i) => everyFinding.push(["terms." + t.id + ".rules[" + i + "]", r]));
  });
  data.checks.forEach((c) => everyFinding.push(["checks." + c.id, c]));
  everyFinding.forEach(([at, f]) => {
    if (f.rating === "gap" || f.rating === "watch") check(typeof f.ask === "string" && /\?$/.test(f.ask), at + " asks the broker a question", String(f.ask));
    check(/[.?]$/.test(f.finding), at + " finding ends as a sentence", f.finding.slice(-40));
  });
  data.terms.filter((t) => t.type === "coverage").forEach((t) => {
    same([t.states.full.rating === "gap", t.states.none.rating === "strong" || t.states.none.rating === "ok"], [false, false], "terms." + t.id + " rates covered above not covered");
  });

  // reachability: sweep many answer sets and see that every option, state, rule and check can fire,
  // that nothing throws, and that no finding is shown with a blank in it
  const numbers = new Set([0, 1, 5, 10, 25, 50, 100, 1000, 10000, 50000, 100000, 250000, 500000, 1000000, 5000000, 25000000, 100000000]);
  walk(data, "", (node, at) => {
    if (typeof node === "number" && /\.(lt|lte|gt|gte)$/.test(at)) [node - 1, node, node + 1].forEach((n) => { if (n >= 0) numbers.add(n); });
  });
  const pool = Array.from(numbers);
  const fired = new Set(), rand = rng(20261207);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  let threw = null, blanks = [];
  for (let i = 0; i < 6000 && !threw; i++) {
    const a = {};
    Object.keys(defs).forEach((id) => {
      const d = defs[id];
      if (rand() < 0.12) return;
      if (d.type === "single") a[id] = pick(d.options).id;
      else if (d.type === "choice") a[id] = rand() < 0.08 ? "unknown" : pick(d.options).id;
      else if (d.type === "coverage") { a[id] = rand() < 0.08 ? "unknown" : pick(["full", "sublimit", "none"]); if (rand() < 0.9) a[id + ".amount"] = pick(pool); }
      else a[id] = !d.section || rand() > 0.08 ? Math.min(pick(pool), typeof d.max === "number" ? d.max : Infinity) : "unknown";
    });
    try {
      const r = engine.evaluate(a);
      r.findings.forEach((f) => {
        fired.add(f.id);
        if ((f.text + " " + (f.ask || "")).includes(data.words.blank) && blanks.length < 5) blanks.push(f.id);
        if (/\{[A-Za-z]/.test(f.text + (f.ask || ""))) blanks.push(f.id + " (unfilled)");
      });
      engine.stress(a);
    } catch (e) { threw = e; }
  }
  check(!threw, "evaluate and stress never throw on random answers", threw && threw.stack);
  check(blanks.length === 0, "no finding is shown with a blank in it", Array.from(new Set(blanks)).join(", "));
  data.terms.forEach((t) => {
    (t.options || []).forEach((o) => check(fired.has(t.id + ":" + o.id) || (t.rules || []).length > 0, "option " + t.id + "." + o.id + " can show"));
    (t.rules || []).forEach((r, i) => check(fired.has(t.id + ":rule" + i), "rule " + t.id + ".rules[" + i + "] can fire"));
  });
  data.checks.forEach((c) => check(fired.has(c.id), "check " + c.id + " can fire"));

  // scenarios: sourced assumptions, and each one runs to a full answer
  data.scenarios.forEach((s) => {
    check([].concat(s.cite || []).length > 0 || s.inputs.some((i) => i.cite), "scenario " + s.id + " has a source");
    check(typeof s.note === "string" && s.note.length > 20, "scenario " + s.id + " states its limits");
    s.inputs.forEach((i) => check(typeof i.help === "string" && i.help.length > 10, "scenario " + s.id + " input " + i.id + " explains itself"));
  });

  // glossary
  const terms = (data.glossary || []).map((g) => g.term.toLowerCase());
  check(new Set(terms).size === terms.length, "glossary terms are not repeated");
  check(JSON.stringify(terms) === JSON.stringify(terms.slice().sort()), "glossary is in alphabetical order");
}

/* ------------------------------------------------------------------ 3. Examples */

// Extra cases against the real data. Each starts from a worked example, changes a few answers and says what must follow.
// The solid example loses $20,547.95 of income a day, and the bare-bones one $5,479.45.
const CASES = [
  // One day of waiting counts toward the retention, so the business still bears 25,000 in all.
  { label: "the wait counts toward the retention", from: "solid", set: { waitBack: "counts", biWait: 24 },
    expect: { stress: { ransomware: { paidLow: 634506.85, youLow: 25000, waitCredit: 20547.95 } } } },
  // One day of waiting is lost for good, on top of the retention.
  { label: "the wait never counts", from: "solid", set: { waitBack: "never", biWait: 24 },
    expect: { stress: { ransomware: { paidLow: 613958.9, youLow: 45547.95, waitCredit: 0 } } } },
  // Fourteen of the 21 days are paid: 63,000 + 140,000 + 287,671.23.
  { label: "a short restoration period stops the clock", from: "solid", set: { restoreDays: 14 },
    expect: { stress: { ransomware: { paidLow: 490671.23, youLow: 168835.62 } } } },
  // A 10% share then a 500,000 cap: 56,700 + 126,000 + 388,356.16 = 571,056.16, capped.
  { label: "coinsurance then a ransomware cap", from: "solid", set: { ransomCoins: 10, ransomCap: "sublimit", "ransomCap.amount": 500000 },
    expect: { terms: { ransomCoins: "watch" }, findings: ["k-coins-with-cap", "k-ransom-cap-under-bi"],
      stress: { ransomware: { paidLow: 500000, youLow: 159506.85 } } } },
  { label: "a contractor sees the government checks", from: "solid", set: { gov: "yes", govClaims: "allGov", conduct: "looser" },
    expect: { findings: ["k-conduct-fca", "k-gov-reporting", "k-contract-flowdown"] } },
  { label: "payment platforms listed as infrastructure", from: "thin", set: { infra: "payments" },
    expect: { terms: { infra: "gap" }, findings: ["k-infra-payments-cards", "k-infra-vendor-outage"] } },
  { label: "no cards, no card checks", from: "thin", set: { cards: "no" },
    expect: { absent: ["k-contract-cards", "k-infra-payments-cards", "pci:sublimit"], hidden: ["pci"], noScenario: ["cards"] } },
  { label: "full limits end the ransomware warnings", from: "thin", set: { ransomCap: "full", ransomCoins: 0 },
    expect: { absent: ["k-coins-with-cap", "k-ransom-cap-under-bi"],
      // 78,000 + 100,000 (the extortion cap) + 109,589.04 would be 287,589.04, more than the 250,000 limit.
      stress: { ransomware: { paidLow: 250000, limitCut: 37589.04 } } } }
];

function exampleTests(data, engine) {
  start("examples");
  const run = (label, answers, expect) => {
    const r = engine.evaluate(answers);
    Object.keys(expect.terms || {}).forEach((id) => {
      if (!check(own(r.terms, id), label + ": term " + id + " exists")) return;
      same(r.terms[id].rating, expect.terms[id], label + ": " + id + " is " + expect.terms[id]);
    });
    Object.keys(expect.counts || {}).forEach((k) => same(r.counts[k], expect.counts[k], label + ": " + k + " count"));
    (expect.findings || []).forEach((id) => check(r.findings.some((f) => f.id === id), label + ": finding " + id + " shows"));
    (expect.absent || []).forEach((id) => check(!r.findings.some((f) => f.id === id), label + ": finding " + id + " stays quiet"));
    (expect.hidden || []).forEach((id) => check(own(r.terms, id) && r.terms[id].visible === false, label + ": term " + id + " is hidden"));
    (expect.noScenario || []).forEach((sid) => check(!engine.stress(answers).some((x) => x.id === sid), label + ": scenario " + sid + " is not offered"));
    if (expect.stress) {
      const st = engine.stress(answers);
      Object.keys(expect.stress).forEach((sid) => {
        const s = st.filter((x) => x.id === sid)[0];
        if (!check(s && s.ready, label + ": scenario " + sid + " runs")) return;
        const want = expect.stress[sid];
        Object.keys(want).forEach((k) => near(s.total[k], want[k], label + ": " + sid + " " + k));
      });
    }
    return r;
  };
  (data.examples || []).forEach((x) => {
    check(typeof x.blurb === "string" && x.blurb.length > 20, "example " + x.id + " has a blurb");
    const settled = engine.settle(x.answers).answers;
    const dropped = Object.keys(x.answers).filter((k) => !own(settled, k));
    check(dropped.length === 0, "example " + x.id + " uses only answers the data accepts", "dropped: " + dropped.join(", "));
    check(x.expect && typeof x.expect === "object", "example " + x.id + " says what to expect");
    const r = run("example " + x.id, x.answers, x.expect || {});
    check(r.progress.answered === r.progress.total, "example " + x.id + " answers every term it can see", r.progress.answered + " of " + r.progress.total);
    engine.stress(x.answers).forEach((s) => check(s.ready, "example " + x.id + " can run scenario " + s.id, "needs " + s.needs.join(", ")));
  });
  check((data.examples || []).length >= 2, "there are at least two worked examples");
  CASES.forEach((c) => {
    const base = (data.examples || []).filter((x) => x.id === c.from)[0];
    if (!check(!!base, c.label + ": starts from the " + c.from + " example")) return;
    run(c.label, Object.assign({}, base.answers, c.set), c.expect);
  });
}

/* ------------------------------------------------------------------ 4. Reader */

function readerTests(data, engine) {
  start("reader");
  const patterns = data.reader.patterns;
  patterns.forEach((p) => {
    if (!check(typeof p.sample === "string" && p.sample.length > 8, "pattern " + p.id + " has a sample")) return;
    const r = engine.read(p.sample);
    check(r.hits.some((h) => h.id === p.id), "pattern " + p.id + " matches its own sample", p.sample);
    if (p.capture) check(r.hits.some((h) => h.id === p.id && typeof h.value === "number"), "pattern " + p.id + " captures a number from its sample", p.sample);
    (p.avoid ? [].concat(p.avoid) : []).forEach((text) =>
      check(!engine.read(text).hits.some((h) => h.id === p.id), "pattern " + p.id + " leaves unrelated wording alone", text));
    check(!/\(\?<[=!]/.test(p.re), "pattern " + p.id + " avoids lookbehind");
    check(!/[+*]\)[+*]|\.\*.*\.\*.*\.\*/.test(p.re), "pattern " + p.id + " avoids nested or stacked open repeats", p.re);
  });
  // Plain prose with none of the clauses in it should raise nothing that carries an answer over.
  const quiet = engine.read("The quick brown fox jumps over the lazy dog. Our office is open on weekdays from nine to five. "
    + "Please call the front desk if you need a parking pass or a visitor badge for your guest.");
  same(Object.keys(quiet.implied), [], "plain prose implies no answers");
  // Speed: the longest text the reader accepts, built from the words the patterns look for.
  const words = "war cyber operation state failure to maintain waiting period hours retroactive date consent sublimit of $ 100,000 "
    + "coinsurance 20 % arising out of based upon attributable to directly or indirectly final adjudication the insured shall not ";
  const big = words.repeat(Math.ceil(600000 / words.length));
  const t0 = process.hrtime.bigint();
  const r = engine.read(big);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  check(ms < 4000, "reading the longest text takes under four seconds", Math.round(ms) + " ms");
  check(r.chars > 500000, "the long text was read", String(r.chars));
  const spaces = " ".repeat(300000) + "x";
  const t1 = process.hrtime.bigint();
  engine.read("waiting period" + spaces + "a".repeat(100000));
  check(Number(process.hrtime.bigint() - t1) / 1e6 < 4000, "long runs of one character do not stall the reader");
}

/* ------------------------------------------------------------------ run */

console.log("Cyber Policy Check tests");
engineTests();
let data = null, engine = null;
start("data");
try {
  data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  engine = CyberPolicy.create(data);
  check(true, path.basename(DATA_FILE) + " loads and passes the engine's own checks");
} catch (e) {
  check(false, path.basename(DATA_FILE) + " loads and passes the engine's own checks", e.message);
}
if (engine) {
  dataTests(data, engine);
  exampleTests(data, engine);
  readerTests(data, engine);
}
Object.keys(tally).forEach((name) => console.log("  " + name + ": " + tally[name].passed + " passed, " + tally[name].failed + " failed"));
console.log(failed ? "FAILED: " + failed + " of " + (passed + failed) + " checks" : "All " + passed + " checks passed");
process.exit(failed ? 1 : 0);

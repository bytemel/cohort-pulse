// Browser glue for Cohort Pulse. All the decisions live in pulse.js; this file reads the file and draws the page.
import { RULES, HEADER_ALIASES, REQUIRED, parseCohort, analyse, nudgeMessage, summaryMessage, cleanRules, waLink } from "./pulse.js";
import { makeStore } from "./store.js";

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const kid of kids) e.append(kid);
  return e;
};
const pct = (x) => `${Math.round(x * 100)}%`;
const STATUS = { active: "Active", "at-risk": "At risk", dropped: "Dropped" };

let result = null;
let parsedNow = null;
let csvText = "";
let rules = { ...RULES };
const store = makeStore("cohort-pulse");

function opts() {
  return { programme: $("programme").value.trim() || "the programme", sender: $("sender").value.trim() };
}

function announce(msg) {
  $("live").textContent = "";
  setTimeout(() => { $("live").textContent = msg; }, 30);
}

function load(text) {
  const parsed = parseCohort(text);
  const errors = $("errors");
  const warn = $("warnings");
  warn.hidden = !parsed.warnings.length;
  if (parsed.warnings.length) {
    warn.querySelector("summary").textContent = `${parsed.warnings.length} row${parsed.warnings.length === 1 ? "" : "s"} skipped. Show why`;
    warn.querySelector("ul").replaceChildren(...parsed.warnings.slice(0, 50).map((w) => el("li", { text: w })));
  }
  if (parsed.errors.length) {
    errors.hidden = false;
    errors.textContent = parsed.errors.join(" ");
    $("results").hidden = true;
    return;
  }
  errors.hidden = true;
  parsedNow = parsed;
  csvText = text;
  rerank();
  persist();
  announce(`Loaded ${result.counts.total} learners.`);
}

function rerank() {
  if (!parsedNow) return;
  result = analyse(parsedNow.records, { rules, hasSubmissions: parsedNow.hasSubmissions });
  $("results").hidden = false;
  render();
}

// Saved on this device: the last file, the names for messages and the rules.
function persist() {
  const ok = store.set("session", { csv: csvText, programme: $("programme").value, sender: $("sender").value, rules: rulesInput() });
  if (!ok && csvText) store.set("session", { csv: "", programme: $("programme").value, sender: $("sender").value, rules: rulesInput() });
}

const RULE_FIELDS = { "r-missed": "missedInARow", "r-drop": "dropAfterMissedInARow", "r-days": "noSubmissionDays", "r-rate": "minAttendancePercent" };
function rulesInput() {
  return Object.fromEntries(Object.entries(RULE_FIELDS).map(([id, key]) => [key, $(id).value]));
}
function showRules(r) {
  $("r-missed").value = String(r.missedInARow);
  $("r-drop").value = String(r.dropAfterMissedInARow);
  $("r-days").value = String(r.noSubmissionDays);
  $("r-rate").value = String(Math.round(r.minAttendanceRate * 100));
}

function render() {
  const { counts, weekly, learners, latestWeek } = result;
  $("asof").textContent = `(as of week ${latestWeek})`;
  $("n-active").textContent = counts.active;
  $("n-risk").textContent = counts["at-risk"];
  $("n-dropped").textContent = counts.dropped;
  $("n-rate").textContent = pct(weekly[weekly.length - 1]?.rate ?? 0);
  $("chart").replaceChildren(chart(weekly));
  $("weekly-table").tBodies[0].replaceChildren(...weekly.map((w) => el("tr", {},
    el("td", { text: `Week ${w.week}` }), el("td", { text: w.present }), el("td", { text: w.enrolled }),
    el("td", { text: pct(w.rate) }), el("td", { text: result.hasSubmissions ? w.submitted : "n/a" }))));
  renderNudges();
  renderSummary();
  helpTables();
  $("all-table").tBodies[0].replaceChildren(...learners.map((l) => el("tr", {},
    el("td", { text: l.name }),
    el("td", {}, el("span", { class: `badge badge-${l.status}`, text: STATUS[l.status] })),
    el("td", { text: `${l.present} of ${l.sessions}` }),
    el("td", { text: !result.hasSubmissions ? "n/a" : l.lastSubmissionWeek ? `Week ${l.lastSubmissionWeek}` : "None yet" }))));
}

function renderNudges() {
  const list = result.learners.filter((l) => l.status !== "active");
  $("nudge-intro").textContent = list.length
    ? `${list.length} learner${list.length === 1 ? "" : "s"}. Press WhatsApp to open a chat with the message ready, or copy it.`
    : "Nobody needs a nudge this week.";
  $("nudges").replaceChildren(...list.map((l, i) => {
    const id = `msg-${i}`;
    const msg = nudgeMessage(l, opts());
    return el("li", { class: "nudge" },
      el("div", { class: "nudge-head" },
        el("strong", { text: l.name }),
        el("span", { class: `badge badge-${l.status}`, text: STATUS[l.status] })),
      el("p", { class: "why", text: `Why: ${l.reasons.join(", ")}.` }),
      l.phone ? el("p", { class: "hint", text: l.phone }) : "",
      el("label", { for: id, class: "visually-hidden", text: `Message for ${l.name}` }),
      el("textarea", { id, rows: "5", readonly: "" }, msg),
      el("div", { class: "actions" }, ...[
        waLink(l.phone, msg) ? el("a", { class: "btn btn-primary", href: waLink(l.phone, msg), target: "_blank", rel: "noopener", "aria-label": `Send the message to ${l.name} on WhatsApp`, text: "WhatsApp" }) : null,
        el("button", { type: "button", class: "btn", "data-copy": id, "aria-label": `Copy the message for ${l.name}`, text: "Copy message" }),
      ].filter(Boolean)));
  }));
}

// Inline SVG bar chart, no libraries. viewBox scaling keeps it sharp from 320px up.
function chart(weekly) {
  const NS = "http://www.w3.org/2000/svg";
  const s = (tag, attrs, text) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  };
  // Draw at the real container width so labels stay 13px on a phone and on a laptop.
  // k follows the root font size, which grows on big screens, so the labels never clip.
  const k = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;
  const W = Math.max(280, Math.round($("chart").clientWidth) || 640), H = Math.round(240 * k), L = Math.round(46 * k), R = 8, T = Math.round(22 * k), B = Math.round(30 * k);
  const ih = H - T - B, iw = W - L - R;
  const band = iw / Math.max(weekly.length, 1);
  const bar = Math.min(48 * k, band * 0.62);
  const label = weekly.map((w) => `week ${w.week} ${pct(w.rate)}`).join(", ");
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Attendance by week: ${label}` });
  svg.append(s("title", {}, "Attendance by week"));
  for (const g of [0, 0.5, 1]) {
    const y = T + ih * (1 - g);
    svg.append(s("line", { x1: L, x2: W - R, y1: y, y2: y, class: "grid" }));
    svg.append(s("text", { x: L - 6 * k, y: y + 4 * k, "text-anchor": "end", class: "axis" }, pct(g)));
  }
  const floor = result ? result.rules.minAttendanceRate : rules.minAttendanceRate;
  const thresholdY = T + ih * (1 - floor);
  svg.append(s("line", { x1: L, x2: W - R, y1: thresholdY, y2: thresholdY, class: "threshold" }));
  weekly.forEach((w, i) => {
    const x = L + band * i + (band - bar) / 2;
    const h = Math.max(1, ih * w.rate);
    const low = w.rate < floor;
    svg.append(s("rect", { x, y: T + ih - h, width: bar, height: h, rx: 3, class: low ? "bar bar-low" : "bar" }));
    // Too many weeks for a label over each bar: the numbers stay in the table under "Show the numbers".
    if (band >= 34 * k) svg.append(s("text", { x: x + bar / 2, y: T + ih - h - 6 * k, "text-anchor": "middle", class: "value" }, pct(w.rate)));
    svg.append(s("text", { x: x + bar / 2, y: H - 10 * k, "text-anchor": "middle", class: "axis" }, `W${w.week}`));
  });
  return svg;
}

async function copy(id, button) {
  const box = $(id);
  const text = box.value;
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    box.select();
    try { ok = document.execCommand("copy"); } catch { ok = false; }
  }
  const old = button.textContent;
  button.textContent = ok ? "Copied" : "Select the text and copy it";
  announce(ok ? "Copied to the clipboard." : "Could not copy. Select the text and copy it.");
  setTimeout(() => { button.textContent = old; }, 1600);
}

function readFile(file) {
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) { $("errors").hidden = false; $("errors").textContent = "That file is over 20 MB. Export only this cohort."; return; }
  const reader = new FileReader();
  reader.onload = () => load(String(reader.result));
  reader.onerror = () => { $("errors").hidden = false; $("errors").textContent = "Could not read that file."; };
  reader.readAsText(file);
}

function helpTables() {
  const label = { id: "learner_id", name: "name", phone: "phone", week: "week", attended: "attended", submitted: "submitted" };
  $("columns").replaceChildren(...Object.entries(HEADER_ALIASES).map(([f, aliases]) => el("tr", {},
    el("td", {}, el("code", { text: label[f] })),
    el("td", { text: REQUIRED.includes(f) ? "Yes" : "No" }),
    el("td", { text: aliases.filter((a) => a !== label[f]).join(", ") }))));
  $("chart-note").textContent = `The dashed line is the ${pct(rules.minAttendanceRate)} mark. Weeks below it show in amber.`;
  $("r-weeks").textContent = String(rules.minWeeksForRate);
  $("rules").replaceChildren(
    el("li", { text: `At risk: missed ${rules.missedInARow} sessions in a row, no submission in ${rules.noSubmissionDays} days, or attendance under ${pct(rules.minAttendanceRate)} after ${rules.minWeeksForRate} weeks.` }),
    el("li", { text: `Dropped: missed ${rules.dropAfterMissedInARow} or more sessions in a row.` }),
    el("li", { text: "Active: everyone else." }));
}

function renderSummary() {
  $("summary").value = summaryMessage(result, opts());
  $("summary-wa").href = `https://wa.me/?text=${encodeURIComponent($("summary").value)}`;
}

const saved = store.get("session");
if (saved && typeof saved === "object") {
  if (typeof saved.programme === "string") $("programme").value = saved.programme;
  if (typeof saved.sender === "string") $("sender").value = saved.sender;
  if (saved.rules && typeof saved.rules === "object") rules = cleanRules(saved.rules);
}
showRules(rules);
helpTables();
if (saved && typeof saved.csv === "string" && saved.csv) {
  load(saved.csv);
  $("restored").hidden = false;
} else if (saved && (saved.programme || saved.sender)) {
  $("restored").hidden = false;
}
$("file").addEventListener("change", (e) => readFile(e.target.files[0]));
$("sample").addEventListener("click", async () => {
  try {
    const r = await fetch("sample/cohort.csv");
    if (!r.ok) throw new Error();
    load(await r.text());
  } catch {
    $("errors").hidden = false;
    $("errors").textContent = "Could not load the sample. Open this page through a web server (see the README).";
  }
});
const drop = $("drop");
["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => drop.addEventListener(t, () => drop.classList.remove("over")));
drop.addEventListener("drop", (e) => { e.preventDefault(); readFile(e.dataTransfer.files[0]); });
for (const id of ["programme", "sender"]) $(id).addEventListener("input", () => { persist(); if (result) { renderNudges(); renderSummary(); } });
let rulesTimer;
$("rules-form").addEventListener("input", () => {
  clearTimeout(rulesTimer);
  rulesTimer = setTimeout(() => {
    rules = cleanRules(rulesInput());
    persist();
    helpTables();
    rerank();
  }, 250);
});
$("rules-form").addEventListener("submit", (e) => e.preventDefault());
$("rules-reset").addEventListener("click", () => {
  rules = { ...RULES };
  showRules(rules);
  persist();
  helpTables();
  rerank();
  announce("Default rules back.");
});
for (const b of document.querySelectorAll(".clear-saved")) b.addEventListener("click", () => {
  clearTimeout(rulesTimer);
  store.clear();
  rules = { ...RULES };
  showRules(rules);
  parsedNow = null;
  result = null;
  csvText = "";
  $("programme").value = "";
  $("sender").value = "";
  $("results").hidden = true;
  $("restored").hidden = true;
  helpTables();
  announce("Saved data cleared from this device.");
});
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (result) $("chart").replaceChildren(chart(result.weekly)); }, 150);
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-copy]");
  if (b) copy(b.dataset.copy, b);
});

// Pure logic for Cohort Pulse. No DOM, no network: the same file runs in the browser and in node --test.

// Every rule that decides who needs a nudge lives here. Change a number, reload, done.
export const RULES = {
  missedInARow: 2, // at risk after this many missed sessions in a row (counting back from the latest week)
  dropAfterMissedInARow: 4, // dropped after this many missed sessions in a row
  noSubmissionDays: 14, // at risk when the last submission is this many days old (or there never was one)
  minAttendanceRate: 0.6, // at risk when overall attendance falls below this share...
  minWeeksForRate: 3, // ...but only once the learner has been in the cohort this many weeks
  daysPerWeek: 7,
};

// Accepted header names per field. Headers are compared lower case with punctuation turned into spaces.
export const HEADER_ALIASES = {
  id: ["id", "learner id", "student id", "participant id", "admission number", "admission no", "reg no"],
  name: ["name", "learner", "learner name", "student", "student name", "full name", "participant", "participant name"],
  phone: ["phone", "phone number", "mobile", "mobile number", "whatsapp", "whatsapp number", "tel"],
  week: ["week", "week number", "week no", "wk", "session week", "week start", "week of", "date"],
  attended: ["attended", "attendance", "present", "came", "attended session", "attended live session"],
  submitted: ["submitted", "submission", "assignment", "assignment submitted", "submitted assignment", "task submitted", "project submitted"],
};
export const REQUIRED = ["name", "week", "attended"];

const YES = new Set(["yes", "y", "true", "1", "present", "p", "x", "attended", "submitted", "done", "late"]);
const NO = new Set(["no", "n", "false", "0", "absent", "a", "", "-", "missed", "not submitted", "none"]);

export function toBool(value) {
  const v = String(value ?? "").trim().toLowerCase();
  if (YES.has(v)) return true;
  if (NO.has(v)) return false;
  const n = Number(v);
  if (Number.isFinite(n)) return n > 0;
  return null;
}

// RFC 4180 style parser: quoted fields, doubled quotes, commas and newlines inside quotes, CRLF, a BOM.
// Also accepts semicolon or tab separated files (some spreadsheet exports use them).
export function parseCSV(text) {
  const src = String(text ?? "").replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] || "";
  const counts = { ",": 0, ";": 0, "\t": 0 };
  for (const ch of firstLine) if (ch in counts) counts[ch]++;
  const sep = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === sep) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export const normaliseHeader = (h) => String(h).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function mapHeaders(headerRow) {
  const map = {};
  const seen = headerRow.map(normaliseHeader);
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const i = seen.findIndex((h) => aliases.includes(h));
    if (i !== -1) map[field] = i;
  }
  const missing = REQUIRED.filter((f) => !(f in map));
  return { map, missing };
}

// "3", "Week 3", "W3", "wk 03" become 3. ISO dates are handled in parseCohort.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;
function weekNumber(raw) {
  const m = String(raw).match(/\d+/);
  return m ? Number(m[0]) : null;
}

export function parseCohort(text) {
  const rows = parseCSV(text);
  if (!rows.length) return { records: [], errors: ["The file is empty."], warnings: [], hasSubmissions: false };
  const { map, missing } = mapHeaders(rows[0]);
  if (missing.length) {
    return {
      records: [],
      errors: [`Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. See "What the file needs" below.`],
      warnings: [],
      hasSubmissions: false,
    };
  }
  const body = rows.slice(1);
  const rawWeeks = body.map((r) => (r[map.week] ?? "").trim());
  const allDates = rawWeeks.length && rawWeeks.every((w) => ISO_DATE.test(w));
  const dateOrder = allDates ? [...new Set(rawWeeks.map((w) => w.slice(0, 10)))].sort() : [];
  const warnings = [];
  const records = [];
  body.forEach((r, i) => {
    const line = i + 2;
    const name = (r[map.name] ?? "").trim();
    const week = allDates ? dateOrder.indexOf(rawWeeks[i].slice(0, 10)) + 1 : weekNumber(rawWeeks[i]);
    const attended = toBool(r[map.attended]);
    if (!name) return warnings.push(`Line ${line}: no name, skipped.`);
    if (!week) return warnings.push(`Line ${line}: week "${rawWeeks[i]}" is not a number or date, skipped.`);
    if (attended === null) return warnings.push(`Line ${line}: attended "${r[map.attended]}" is not yes or no, skipped.`);
    const id = map.id !== undefined && (r[map.id] ?? "").trim() ? r[map.id].trim() : name.toLowerCase().replace(/\s+/g, " ");
    const submitted = map.submitted !== undefined ? toBool(r[map.submitted]) === true : false;
    records.push({ id, name, phone: map.phone !== undefined ? (r[map.phone] ?? "").trim() : "", week, attended, submitted });
  });
  return { records, errors: records.length ? [] : ["No usable rows found."], warnings, hasSubmissions: map.submitted !== undefined };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function analyse(records, { rules = RULES, hasSubmissions = true } = {}) {
  const r = { ...RULES, ...rules };
  const weeks = [...new Set(records.map((x) => x.week))].sort((a, b) => a - b);
  const latest = weeks[weeks.length - 1];
  const byLearner = new Map();
  for (const x of records) {
    if (!byLearner.has(x.id)) byLearner.set(x.id, { id: x.id, name: x.name, phone: x.phone, rows: new Map() });
    const l = byLearner.get(x.id);
    if (x.phone && !l.phone) l.phone = x.phone;
    const prev = l.rows.get(x.week);
    // Two rows for the same week (two sessions) count as present if either was attended.
    l.rows.set(x.week, prev ? { attended: prev.attended || x.attended, submitted: prev.submitted || x.submitted } : { attended: x.attended, submitted: x.submitted });
  }

  const learners = [...byLearner.values()].map((l) => {
    const first = Math.min(...l.rows.keys());
    const myWeeks = weeks.filter((w) => w >= first);
    // A week with no row for an enrolled learner counts as missed: nobody marked them present.
    const present = myWeeks.filter((w) => l.rows.get(w)?.attended).length;
    let missedStreak = 0;
    for (let i = myWeeks.length - 1; i >= 0 && !l.rows.get(myWeeks[i])?.attended; i--) missedStreak++;
    const subWeeks = myWeeks.filter((w) => l.rows.get(w)?.submitted);
    const lastSub = subWeeks.length ? subWeeks[subWeeks.length - 1] : null;
    const daysSinceSubmission = lastSub === null ? (latest - first + 1) * r.daysPerWeek : (latest - lastSub) * r.daysPerWeek;
    const rate = myWeeks.length ? present / myWeeks.length : 0;

    const reasons = [];
    let status = "active";
    if (missedStreak >= r.dropAfterMissedInARow) {
      status = "dropped";
      reasons.push(`missed the last ${missedStreak} sessions`);
    } else {
      if (missedStreak >= r.missedInARow) reasons.push(`missed the last ${missedStreak} sessions in a row`);
      if (hasSubmissions && daysSinceSubmission >= r.noSubmissionDays) {
        reasons.push(lastSub === null ? "has not submitted any work yet" : `no submission in ${daysSinceSubmission} days`);
      }
      if (myWeeks.length >= r.minWeeksForRate && rate < r.minAttendanceRate) reasons.push(`attendance is ${Math.round(rate * 100)}%`);
      if (reasons.length) status = "at-risk";
    }
    return {
      id: l.id, name: l.name, phone: l.phone, status, reasons,
      attendanceRate: rate, sessions: myWeeks.length, present, missedStreak,
      lastSubmissionWeek: lastSub, daysSinceSubmission: hasSubmissions ? daysSinceSubmission : null,
    };
  });

  const order = { dropped: 0, "at-risk": 1, active: 2 };
  learners.sort((a, b) => order[a.status] - order[b.status] || b.reasons.length - a.reasons.length || a.name.localeCompare(b.name));

  const weekly = weeks.map((w) => {
    const enrolled = [...byLearner.values()].filter((l) => Math.min(...l.rows.keys()) <= w);
    const present = enrolled.filter((l) => l.rows.get(w)?.attended).length;
    const submitted = enrolled.filter((l) => l.rows.get(w)?.submitted).length;
    return { week: w, enrolled: enrolled.length, present, submitted, rate: enrolled.length ? present / enrolled.length : 0 };
  });

  const counts = { total: learners.length, active: 0, "at-risk": 0, dropped: 0 };
  for (const l of learners) counts[l.status]++;
  return { learners, weekly, counts, latestWeek: latest, weeks, hasSubmissions, rules: r };
}

const firstName = (name) => String(name).trim().split(/\s+/)[0] || "there";

export function nudgeMessage(learner, { programme = "the programme", sender = "" } = {}) {
  const hi = `Hi ${firstName(learner.name)},`;
  const sign = sender ? `\n\n${sender}` : "";
  if (learner.status === "dropped") {
    return `${hi} we have not seen you at ${programme} for a few weeks and we miss you. Is everything okay? If something got in the way, reply here and we will work out a way back in together. It is not too late.${sign}`;
  }
  const bits = [];
  for (const reason of learner.reasons) {
    if (reason.startsWith("missed")) bits.push(`you missed the last ${learner.missedStreak} sessions`);
    else if (reason.startsWith("no submission")) bits.push("we have not seen a submission from you in a while");
    else if (reason.startsWith("has not submitted")) bits.push("we have not seen your first submission yet");
    else if (reason.startsWith("attendance")) bits.push("you have missed a few sessions");
  }
  const what = bits.length ? [...new Set(bits)].join(" and ") : "we wanted to check in";
  return `${hi} just checking in from ${programme}. We noticed ${what}. Is everything okay? If you are stuck or busy, reply here and we will help you catch up. You have got this.${sign}`;
}

const pct = (x) => `${Math.round(x * 100)}%`;

export function summaryMessage(result, { programme = "the programme" } = {}) {
  const { counts, weekly, learners, latestWeek, hasSubmissions } = result;
  const now = weekly[weekly.length - 1];
  const prev = weekly[weekly.length - 2];
  const lines = [`Cohort pulse for ${programme}, week ${latestWeek}`];
  lines.push(`${plural(counts.total, "learner")}: ${counts.active} active, ${counts["at-risk"]} at risk, ${counts.dropped} dropped.`);
  if (now) {
    let trend = "";
    if (prev) {
      const d = Math.round(now.rate * 100) - Math.round(prev.rate * 100);
      trend = d === 0 ? " (same as last week)" : ` (${d > 0 ? "up" : "down"} ${plural(Math.abs(d), "point")} on last week)`;
    }
    lines.push(`Attendance this week: ${pct(now.rate)}, ${now.present} of ${now.enrolled}${trend}.`);
    if (hasSubmissions) lines.push(`Submissions this week: ${now.submitted} of ${now.enrolled}.`);
  }
  const atRisk = learners.filter((l) => l.status === "at-risk");
  const dropped = learners.filter((l) => l.status === "dropped");
  if (atRisk.length) {
    lines.push("", `Needs a nudge (${atRisk.length}):`);
    for (const l of atRisk) lines.push(`- ${l.name}: ${l.reasons.join(", ")}`);
  }
  if (dropped.length) {
    lines.push("", `Dropped, worth a call (${dropped.length}):`);
    for (const l of dropped) lines.push(`- ${l.name}: ${l.reasons.join(", ")}`);
  }
  if (!atRisk.length && !dropped.length) lines.push("", "Nobody needs a nudge this week.");
  return lines.join("\n");
}

// Rules typed in the page. Anything missing or out of range falls back to the default, so a half-typed box
// never produces a strange list. Attendance is typed as a percent and stored as a share.
const int = (v, min, max) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};
export function cleanRules(input = {}) {
  const out = { ...RULES };
  const missed = int(input.missedInARow, 1, 52);
  if (missed !== null) out.missedInARow = missed;
  const drop = int(input.dropAfterMissedInARow, 1, 52);
  if (drop !== null) out.dropAfterMissedInARow = drop;
  if (out.dropAfterMissedInARow <= out.missedInARow) out.dropAfterMissedInARow = out.missedInARow + 1;
  const days = int(input.noSubmissionDays, 1, 365);
  if (days !== null) out.noSubmissionDays = days;
  const pctIn = int(input.minAttendancePercent, 0, 100);
  if (pctIn !== null) out.minAttendanceRate = pctIn / 100;
  return out;
}

// wa.me needs the full international number with no plus. Kenyan numbers written 07.., 01.., 7.., +254 or 254
// all become 2547...; other numbers only work when written with + or 00. Anything else gives "".
export function waNumber(raw) {
  const s = String(raw ?? "").trim();
  let d = s.replace(/\D/g, "");
  if (!d) return "";
  if (/^\s*00/.test(s)) d = d.slice(2);
  if (d.startsWith("2540") && d.length === 13) d = `254${d.slice(4)}`;
  if (/^254[17]\d{8}$/.test(d)) return d;
  if (/^0[17]\d{8}$/.test(d)) return `254${d.slice(1)}`;
  if (/^[17]\d{8}$/.test(d)) return `254${d}`;
  return /^\s*(\+|00)/.test(s) && /^\d{8,15}$/.test(d) && !d.startsWith("254") ? d : "";
}

export function waLink(phone, text) {
  const n = waNumber(phone);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : "";
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RULES, toBool, parseCSV, mapHeaders, parseCohort, analyse, nudgeMessage, summaryMessage } from "../pulse.js";

const csv = (rows) => rows.map((r) => r.join(",")).join("\n");
const learner = (name, weeks, { id = name, phone = "" } = {}) =>
  weeks.map(([week, attended, submitted = attended]) => [id, name, phone, week, attended ? "yes" : "no", submitted ? "yes" : "no"]);
const HEAD = ["learner_id", "name", "phone", "week", "attended", "submitted"];
const run = (rows) => {
  const parsed = parseCohort(csv([HEAD, ...rows]));
  return analyse(parsed.records, { hasSubmissions: parsed.hasSubmissions });
};
const find = (result, name) => result.learners.find((l) => l.name === name);

test("parseCSV handles quotes, commas and newlines inside quotes, CRLF and a BOM", () => {
  const rows = parseCSV('﻿name,note\r\n"Achieng, O.","said ""hi""\nthen left"\r\nKamau,ok\r\n');
  assert.deepEqual(rows, [["name", "note"], ["Achieng, O.", 'said "hi"\nthen left'], ["Kamau", "ok"]]);
});

test("parseCSV detects semicolon separated files", () => {
  assert.deepEqual(parseCSV("name;week;attended\nNjeri;1;yes"), [["name", "week", "attended"], ["Njeri", "1", "yes"]]);
});

test("toBool understands common yes and no values", () => {
  for (const v of ["yes", "Y", "TRUE", "1", "present", "x", " Yes "]) assert.equal(toBool(v), true, v);
  for (const v of ["no", "N", "false", "0", "absent", "", "-"]) assert.equal(toBool(v), false, v);
  assert.equal(toBool("2"), true);
  assert.equal(toBool("maybe"), null);
});

test("mapHeaders accepts common header variants", () => {
  const { map, missing } = mapHeaders(["Student Name", "Week No.", "Present?", "Assignment Submitted", "WhatsApp Number"]);
  assert.deepEqual(missing, []);
  assert.equal(map.name, 0);
  assert.equal(map.week, 1);
  assert.equal(map.attended, 2);
  assert.equal(map.submitted, 3);
  assert.equal(map.phone, 4);
});

test("parseCohort reports missing required columns plainly", () => {
  const r = parseCohort("name,score\nKamau,4");
  assert.equal(r.records.length, 0);
  assert.match(r.errors[0], /Missing columns: week, attended/);
});

test("parseCohort skips bad rows with a line number and keeps the rest", () => {
  const r = parseCohort("name,week,attended\nKamau,1,yes\n,2,yes\nNjeri,soon,yes\nOtieno,1,perhaps");
  assert.equal(r.records.length, 1);
  assert.equal(r.warnings.length, 3);
  assert.match(r.warnings[0], /^Line 3/);
  assert.equal(r.hasSubmissions, false);
});

test("week labels and ISO dates both become week numbers", () => {
  assert.deepEqual(parseCohort("name,week,attended\nA,Week 3,yes\nA,W10,no").records.map((x) => x.week), [3, 10]);
  const dated = parseCohort("name,date,attended\nA,2026-03-09,yes\nA,2026-03-02,no\nB,2026-03-16,yes").records.map((x) => x.week);
  assert.deepEqual(dated, [2, 1, 3]);
});

test("a learner who attends and submits every week is active", () => {
  const r = run(learner("Wanjiku M.", [[1, 1], [2, 1], [3, 1], [4, 1]]));
  assert.equal(find(r, "Wanjiku M.").status, "active");
  assert.deepEqual(find(r, "Wanjiku M.").reasons, []);
});

test(`missing ${RULES.missedInARow} sessions in a row makes a learner at risk`, () => {
  const r = run(learner("Otieno K.", [[1, 1], [2, 1], [3, 1], [4, 1], [5, 0, 1], [6, 0, 1]]));
  const l = find(r, "Otieno K.");
  assert.equal(l.status, "at-risk");
  assert.equal(l.missedStreak, 2);
  assert.deepEqual(l.reasons, ["missed the last 2 sessions in a row"]);
});

test(`missing ${RULES.dropAfterMissedInARow} sessions in a row marks a learner dropped`, () => {
  const r = run(learner("Chebet A.", [[1, 1], [2, 0], [3, 0], [4, 0], [5, 0]]));
  assert.equal(find(r, "Chebet A.").status, "dropped");
  assert.deepEqual(find(r, "Chebet A.").reasons, ["missed the last 4 sessions"]);
});

test("a week with no row counts as missed once the learner has joined", () => {
  const rows = [...learner("Kamau J.", [[1, 1], [2, 1], [3, 1], [4, 1]]), ...learner("Njeri W.", [[1, 1], [2, 1]])];
  const l = find(run(rows), "Njeri W.");
  assert.equal(l.missedStreak, 2);
  assert.equal(l.status, "at-risk");
});

test("a learner who joined late is not punished for weeks before they joined", () => {
  const rows = [...learner("Kamau J.", [[1, 1], [2, 1], [3, 1], [4, 1]]), ...learner("Moraa B.", [[3, 1], [4, 1]])];
  const l = find(run(rows), "Moraa B.");
  assert.equal(l.sessions, 2);
  assert.equal(l.status, "active");
});

test(`no submission in ${RULES.noSubmissionDays} days makes a learner at risk`, () => {
  const l = find(run(learner("Kiprono T.", [[1, 1, 1], [2, 1, 1], [3, 1, 0], [4, 1, 0]])), "Kiprono T.");
  assert.equal(l.daysSinceSubmission, 14);
  assert.deepEqual(l.reasons, ["no submission in 14 days"]);
  const ok = find(run(learner("Kiprono T.", [[1, 1, 1], [2, 1, 1], [3, 1, 1], [4, 1, 0]])), "Kiprono T.");
  assert.equal(ok.status, "active");
});

test("never submitting is named as its own reason", () => {
  const l = find(run(learner("Akinyi O.", [[1, 1, 0], [2, 1, 0]])), "Akinyi O.");
  assert.deepEqual(l.reasons, ["has not submitted any work yet"]);
});

test("low overall attendance counts only after the minimum number of weeks", () => {
  const early = find(run(learner("Barasa N.", [[1, 0, 1], [2, 1, 1]])), "Barasa N.");
  assert.equal(early.status, "active");
  const later = find(run(learner("Barasa N.", [[1, 0, 1], [2, 1, 1], [3, 0, 1], [4, 1, 1], [5, 0, 1], [6, 1, 1]])), "Barasa N.");
  assert.deepEqual(later.reasons, ["attendance is 50%"]);
});

test("files without a submitted column skip the submission rule", () => {
  const parsed = parseCohort("name,week,attended\nA,1,yes\nA,2,yes\nA,3,yes");
  const r = analyse(parsed.records, { hasSubmissions: parsed.hasSubmissions });
  assert.equal(r.learners[0].status, "active");
  assert.equal(r.learners[0].daysSinceSubmission, null);
});

test("rules can be changed through the config object", () => {
  const parsed = parseCohort(csv([HEAD, ...learner("Otieno K.", [[1, 1], [2, 1], [3, 0, 1], [4, 0, 1]])]));
  const r = analyse(parsed.records, { rules: { dropAfterMissedInARow: 2 } });
  assert.equal(r.learners[0].status, "dropped");
});

test("weekly attendance rates use learners enrolled by that week", () => {
  const rows = [...learner("A", [[1, 1], [2, 1]]), ...learner("B", [[1, 0], [2, 1]]), ...learner("C", [[2, 0]])];
  const r = run(rows);
  assert.deepEqual(r.weekly.map((w) => [w.week, w.present, w.enrolled]), [[1, 1, 2], [2, 2, 3]]);
});

test("two rows for the same learner and week count once", () => {
  const r = run([["1", "A", "", 1, "no", "no"], ["1", "A", "", 1, "yes", "no"]]);
  assert.equal(r.learners[0].present, 1);
  assert.equal(r.weekly[0].enrolled, 1);
});

test("the nudge message is friendly, uses the first name and the programme", () => {
  const r = run(learner("Otieno K.", [[1, 1], [2, 1], [3, 0, 0], [4, 0, 0]]));
  const msg = nudgeMessage(find(r, "Otieno K."), { programme: "Build Cohort 3", sender: "Tim" });
  assert.match(msg, /^Hi Otieno,/);
  assert.match(msg, /Build Cohort 3/);
  assert.match(msg, /missed the last 2 sessions/);
  assert.match(msg, /\n\nTim$/);
  const dropped = nudgeMessage({ name: "Chebet A.", status: "dropped", reasons: [] });
  assert.match(dropped, /not too late/);
});

test("the team summary lists counts, the trend and who needs a nudge", () => {
  const rows = [
    ...learner("Wanjiku M.", [[1, 1], [2, 1], [3, 1]]),
    ...learner("Otieno K.", [[1, 1], [2, 0], [3, 0]]),
  ];
  const text = summaryMessage(run(rows), { programme: "Build Cohort 3" });
  assert.match(text, /^Cohort pulse for Build Cohort 3, week 3/);
  assert.match(text, /2 learners: 1 active, 1 at risk, 0 dropped\./);
  assert.match(text, /Attendance this week: 50%, 1 of 2 \(same as last week\)\./);
  assert.match(text, /- Otieno K\.: missed the last 2 sessions in a row/);
});

test("the bundled sample has 40 learners over 8 weeks and a mix of statuses", () => {
  const text = readFileSync(new URL("../sample/cohort.csv", import.meta.url), "utf8");
  const parsed = parseCohort(text);
  assert.deepEqual(parsed.warnings, []);
  const r = analyse(parsed.records, { hasSubmissions: parsed.hasSubmissions });
  assert.equal(r.counts.total, 40);
  assert.equal(r.weeks.length, 8);
  assert.ok(r.counts.active > 0 && r.counts["at-risk"] > 0 && r.counts.dropped > 0);
});

test("pulse.js has no DOM or network code, so it runs anywhere", () => {
  const src = readFileSync(new URL("../pulse.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /document\.|window\.|fetch\(|XMLHttpRequest|localStorage/);
});

import { cleanRules, waNumber, waLink } from "../pulse.js";

test("cleanRules keeps good numbers, falls back on bad ones and keeps dropped above at risk", () => {
  assert.deepEqual(cleanRules({}), { ...RULES });
  const r = cleanRules({ missedInARow: "3", dropAfterMissedInARow: "6", noSubmissionDays: "21", minAttendancePercent: "75" });
  assert.equal(r.missedInARow, 3);
  assert.equal(r.dropAfterMissedInARow, 6);
  assert.equal(r.noSubmissionDays, 21);
  assert.equal(r.minAttendanceRate, 0.75);
  const bad = cleanRules({ missedInARow: "-1", noSubmissionDays: "abc", minAttendancePercent: "140", dropAfterMissedInARow: "2.5" });
  assert.equal(bad.missedInARow, RULES.missedInARow);
  assert.equal(bad.noSubmissionDays, RULES.noSubmissionDays);
  assert.equal(bad.minAttendanceRate, RULES.minAttendanceRate);
  assert.equal(cleanRules({ missedInARow: 5, dropAfterMissedInARow: 3 }).dropAfterMissedInARow, 6);
});

test("custom rules change who is at risk and the reason text", () => {
  const rows = [...learner("Amina", [[1, true], [2, false], [3, false]]), ...learner("Baraka", [[1, true], [2, true], [3, true]])];
  const parsed = parseCohort(csv([HEAD, ...rows]));
  const strict = analyse(parsed.records, { rules: cleanRules({ missedInARow: 3, dropAfterMissedInARow: 5 }) });
  assert.equal(strict.learners.find((l) => l.name === "Amina").reasons.some((x) => x.startsWith("missed")), false);
  const loose = analyse(parsed.records, { rules: cleanRules({ missedInARow: 1 }) });
  assert.match(loose.learners.find((l) => l.name === "Amina").reasons.join(), /missed the last 2 sessions in a row/);
});

test("waNumber turns Kenyan and international numbers into wa.me form", () => {
  assert.equal(waNumber("0712 345 678"), "254712345678");
  assert.equal(waNumber("+254 712 345 678"), "254712345678");
  assert.equal(waNumber("254712345678"), "254712345678");
  assert.equal(waNumber("0110 123 456"), "254110123456");
  assert.equal(waNumber("712345678"), "254712345678");
  assert.equal(waNumber("+44 7700 900123"), "447700900123");
  assert.equal(waNumber("020 123 4567"), "");
  assert.equal(waNumber(""), "");
  assert.match(waLink("0712345678", "Hi Amina, hello"), /^https:\/\/wa\.me\/254712345678\?text=Hi%20Amina%2C%20hello$/);
  assert.equal(waLink("", "x"), "");
});

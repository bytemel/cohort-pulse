# Cohort Pulse

See who in your cohort is on track, who needs a nudge, and why, from one CSV export. For programme and community managers running bootcamps, fellowships, accelerators and learning cohorts.

Everything runs in your browser. Your file is never uploaded: there is no server, no account and no tracking.

## Why I built this

I ran the community for an ALX cohort and walked 160+ learners to graduation, and later supported 2,000+ learners. The learners who dropped out rarely announced it. They missed two sessions, then stopped submitting, then went quiet. By the time it showed up in a weekly report it was usually too late to help.

The fix was never clever: look at attendance and submissions every week, spot the pattern early, and send a short, kind WhatsApp message. Doing that by hand in a spreadsheet for 40 or 400 people takes an evening. This tool does it in a few seconds, and writes the first draft of each message for you.

## Quick start

Use it online (GitHub Pages serves it from the repo root), or run it locally:

```sh
git clone https://github.com/bytemel/cohort-pulse.git
cd cohort-pulse
npm start            # or: node serve.js
# open http://localhost:8080 and press "Try the sample cohort"
```

No install step. Node 20 or newer is only needed for the local server and the tests. Opening `index.html` straight from disk will not work, because browsers block ES modules on `file://` pages.

Run the tests:

```sh
npm test             # or: node --test
```

## What the file needs

One row per learner per week. Header names are matched loosely (case, spaces and punctuation are ignored), so `Student Name`, `Week No.` and `Present?` all work.

| Column | Needed | Also accepted |
|---|---|---|
| `name` | Yes | learner, student, full name, participant |
| `week` | Yes | week number, wk, week of, date |
| `attended` | Yes | attendance, present |
| `submitted` | No | submission, assignment, assignment submitted |
| `learner_id` | No | id, student id, admission number |
| `phone` | No | phone number, mobile, whatsapp |

- Yes or no values: `yes`, `no`, `y`, `n`, `1`, `0`, `true`, `false`, `present`, `absent`, `x`, or a blank cell (counts as no).
- A week can be a number (`3`, `Week 3`, `W3`) or an ISO date (`2026-03-02`). Dates are put in order and numbered.
- A week with no row for a learner counts as missed once that learner has joined. Learners who join late are not counted absent for the weeks before.
- Comma, semicolon and tab separated files all work.

See `sample/cohort.csv`: 40 fictional learners over 8 weeks. The names are common Kenyan first names with a made up initial, and the phone numbers are placeholders.

## How it works

- `pulse.js` holds all the logic and has no DOM or network code: CSV parsing, header matching, the rules, the messages. It is the part with tests.
- `app.js` reads the file with `FileReader`, calls `pulse.js`, and draws the page. The chart is plain inline SVG.
- `index.html` and `style.css` are mobile first and work from 320px wide. Buttons are at least 44px tall, the chart has a text alternative, and copy actions are announced to screen readers.

### The rules

All in one object at the top of `pulse.js`:

```js
export const RULES = {
  missedInARow: 2,
  dropAfterMissedInARow: 4,
  noSubmissionDays: 14,
  minAttendanceRate: 0.6,
  minWeeksForRate: 3,
  daysPerWeek: 7,
};
```

- **At risk:** missed the last 2 sessions in a row, or no submission in 14 days (or never), or attendance under 60% once they have been in the cohort 3 weeks.
- **Dropped:** missed the last 4 sessions in a row. These get a gentler "we miss you" message, and the team summary says they are worth a call.
- **Active:** everyone else.

Each learner who needs a nudge shows the reasons in plain words and a ready message you can copy and paste into WhatsApp. The weekly summary for the team gives the counts, this week's attendance against last week, and the list of names with reasons.

## Limits

- It counts one attendance mark per learner per week. If you run two sessions a week, a learner who came to either one counts as present.
- Submission age is worked out in whole weeks (weeks times 7 days), not from exact submission dates.
- It looks at the file you give it and nothing else. It cannot tell a learner who is sick from one who has given up: the message is a prompt to talk, not a verdict.
- Large files (over about 50,000 rows) still work but the page gets slow on older phones.
- Nothing is saved. Reload the page and you load the file again. That is on purpose.

## License

MIT. Copyright 2026 Timothy Mwangi.

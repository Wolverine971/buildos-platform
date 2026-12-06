# Welcome emails as a thread (2026-12-05)

The 5 welcome emails used to be fixed by day: email 2 asked about a project, email 4 asked about setup, and so on. Now each email looks at the person first and picks the one most useful thing they have not done yet. Nobody is asked to do something they already did, and nobody gets the same ask twice.

Code: `apps/web/src/lib/server/welcome-sequence.logic.ts` (`pickWelcomeTopic`), copy in `welcome-sequence.content.ts`, signals in `welcome-sequence.service.ts` (`loadUserState`, `loadThreadSignals`). Pictures: `apps/web/src/lib/server/email-art/`.

## When emails go out

Unchanged: day 0 (right after signup), day 1, day 3, day 6, day 9. Days 1 to 9 only go out 9am to 5pm on weekdays in the person's timezone. If nothing useful is left for a day, that email is skipped.

## How each email picks its topic

Checked in this order. The first one that fits, and was not already sent, wins.

| Order | Topic | Fits when | What it asks | Picture |
| --- | --- | --- | --- | --- |
| 1 | Start a project | They have no project of their own (and were not invited into one) | "What are you working on?" | none |
| 2 | Connect your AI | No AI app connected | "If you use any of these, you can connect them." With a project: ask it what's next. Without: tell it to set up the project. | The app icons into BuildOS |
| 3 | What changed? | Has a project, day 3 or later, and the project has not changed in 2 days | "What's changed on Book launch? Tell it in one line." | none |
| 4 | Invite your people | Has a project and nobody else is in it or invited | "Working on Book launch with someone?" Invite opens the project's share window. | 1. Invite your friends 2. Invite your agents 3. Invite your friends' agents |
| 5 | Daily brief | Has a project, daily brief off by email and by text | "Want one email each morning with what's next?" | none |
| 6 | Calendar | Has a project, no calendar connected | "Plan your project around your real week" | none |
| 7 | Personal check-in | Only the last email (day 9) | "What are you working on, and is BuildOS helping? Reply." | none |

Invited friends (in someone else's project, none of their own): day 0 is "You're in Spring Launch" with the invite picture. Day 1 is "connect your AI" for that project, unless their AI is already connected. After that they follow the table. Once they start their own project, the regular thread takes over.

## Examples

These five paths are checked by a test (`walks the five example people` in `welcome-sequence.logic.test.ts`).

- Signed up, never came back: day 0 start a project, day 1 connect your AI ("tell it to set up my project"), days 3 and 6 skipped, day 9 personal check-in. 3 emails.
- Made 2 projects during setup, then went quiet: day 0 connect your AI, day 1 invite your people, day 3 what changed, day 6 daily brief, day 9 calendar.
- Connected ChatGPT during setup and edits daily: day 0 invite your people, day 1 daily brief, day 3 calendar, day 6 skipped, day 9 check-in.
- Invited friend: day 0 you're in, day 1 connect your AI to that project, day 3 daily brief, day 6 skipped, day 9 check-in.
- Fully set up and active (AI connected, someone invited, brief and calendar on, updating daily): days 0 to 6 skipped, day 9 personal check-in only.

## What it checks before every email

- Projects they created, the latest one's name, and when it last changed.
- An AI app connected (a working agent connection).
- Anyone else in their projects, or an invite they sent.
- Daily brief on (email or text), calendar connected.
- Which topics earlier welcome emails covered (from the sent email log). Emails sent before this change count too: the old "welcome" counts as start a project, "finish setup" and "reopen project" count as what changed, the old setup email counts as daily brief.

## What it does not know

- Which AI someone uses before they connect it. Nothing in signup records it, so the "connect your AI" email shows all the app icons instead of naming one.

## Numbers that shaped this (production, read 2026-12-05)

Last 180 days: 33 signups. 18 never made a project, 13 made one, 2 made two or more. None connected an AI app. 1 connected a calendar, 2 turned on the daily brief. Nobody invited anyone. Since October the old emails sent "finish setup" 6 times, 3 of them to people who already had a project, and one setup email suggested a daily brief to someone with no project. No email had ever asked people to connect their AI as its main point.

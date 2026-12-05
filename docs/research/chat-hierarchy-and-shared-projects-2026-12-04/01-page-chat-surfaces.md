<!-- docs/research/chat-hierarchy-and-shared-projects-2026-12-04/01-page-chat-surfaces.md -->
<!-- doc-status: point-in-time -->

> **Point-in-time document.** Written 2026-12-04; describes the state of the
> system at that moment. It is not a current reference. Verify against code
> before acting on anything here.

# 01. Chat on Calendar, Brief, Knowledge and People pages

Four read-only research agents read the code on 2026-12-04, after the top-bar chat button was
removed and chat moved onto each page. Question per page: what will people ask a chat opened
here, and can the chat do it today? "Verified" means read in code; "inferred" is the agent's
judgment. Nothing was run, no paid calls.

Index: [README](README.md).

## Calendar

**Verdict.** Any chat can already read and change the calendar (list / get / create / update /
delete event, Google included). What's missing is calendar framing: the chat doesn't know what
you're looking at, there is no "find free time" tool, and no card approves several changes.

Surfaces (verified):

- Main calendar page `apps/web/src/routes/dashboard/calendar/+page.svelte`, zoom day to year
  (`apps/web/src/lib/utils/calendar-zoom.ts`), side panel
  `apps/web/src/lib/components/scheduling/CalendarItemPanel.svelte`.
- Project calendar `apps/web/src/lib/components/project/ProjectCalendarPanel.svelte`.
- Time blocks route exists, nav link commented out.

Chat support (verified):

- Calendar tools live in `packages/agentic-chat-runtime/src/catalog/definitions/calendar.ts`
  and are on every tool set (`packages/agentic-chat-runtime/src/catalog/surfaces.ts`).
- A `calendar` chat loads only the Workspace id (`packages/agentic-chat-runtime/src/context/context-loader.ts`,
  calendar branch). The prompt adds "Reason about time, events, and scheduling constraints".
- Starters exist in `apps/web/src/lib/components/agent/AgentMessageList.svelte`.
- A calendar playbook exists:
  `apps/web/src/lib/services/agentic-chat/tools/skills/definitions/calendar_management/SKILL.md`.
- Today opens a calendar chat for an event with no project, but the event only rides in the
  draft text (`apps/web/src/routes/today/+page.svelte`, look for the "Let's talk about my"
  draft), which breaks the repo rule that meaning arrives through a structured field.

Jobs (agent's ranking), status: works for "what's on Thursday", "add dentist Friday",
"move my 3pm", "what's due this week", "push what I won't get to"; partly for "find an hour",
"block focus time for overdue tasks" (no multi-change card), "clear tomorrow afternoon",
"schedule this task" (open item not passed), "prep me for my next meeting"; missing "plan my
week", time blocks.

## Daily brief

**Verdict (verified, and re-verified by the lead).** "Chat about brief" existed
(`apps/web/src/lib/components/briefs/BriefChatModal.svelte`, `contextType="daily_brief"`,
entityId = brief id). The loader read the brief
(`packages/agentic-chat-runtime/src/context/context-loader.ts`, `loadDailyBriefContextData`:
executive summary, priority actions, project briefs, mentioned entities), but the prompt
builder never rendered it. The loaded-context index only carries `documents`, linked entities
and the focus entity (`apps/web/src/lib/services/agentic-chat-lite/prompt/build-lite-prompt.ts`,
`serializeLoadedContext`), and the comment in `prompt/types.ts` claiming the brief "rides the
loaded-context index" was wrong since stage S7 (2026-09-04).

**Fixed 2026-12-04, uncommitted at time of writing:**
`apps/web/src/lib/services/agentic-chat-lite/prompt/daily-brief-section.ts` (+ test) renders the
brief's top half (before `## Project Details`, capped 9,000 chars), priority actions (8), and a
one-line index of project parts with ids. Measured over 200 recent briefs: whole executive
summary p50 37k chars, top half p50 3.7k / p90 8.8k / max 14.5k. Brief starters changed to "Turn
this into my plan for today", "Why is this at the top?", "What can wait?". Brain bolt on the brief
buttons (`apps/web/src/routes/briefs/+page.svelte`, `DailyBriefModal.svelte`).

Still missing: brief-settings action, "this was wrong" feedback, per-item Done/Snooze/Ask, chat
on project briefs, why-ranked reasons. No paid scenario covers brief chat
(`apps/web/src/lib/tests/agentic-e2e/harness/types.ts` already accepts `daily_brief`).

## Knowledge (people you know)

**Verdict.** Chat about one entry is fully built (`apps/web/src/lib/services/agentic-chat-v2/knowledge-focus.server.ts`,
`packages/shared-agent-ops/src/knowledge/focus-brief.ts`, worker
`apps/worker/src/workers/agentic-chat/provider/knowledge-focus.ts`): it loads the entry, facts with
sources, look-alikes, every task/doc naming them, past research, what's missing; six tools stay
on. **Never proven live:** the free e2e `apps/web/scripts/chat-start-screen-e2e.mjs` only checks
the "A person" button is visible, no paid scenario mentions a person, and the one live try
(2026-11-21) failed.

Missing: a chat about the whole list (search tools exist), merge/change-type in chat, "who should
I reconnect with" (no last-contact data). A project's People tab opens person chat without the
project (`apps/web/src/lib/components/knowledge/ProjectPeopleTab.svelte`). Paid research
(`enrich_knowledge`) is user-only: allowed in-app, blocked for outside agents
(`op-execution-gateway.knowledge.test.ts`).

## People (/people)

`/people` redirects to `/profile?tab=people` (People and agents: project sharing). The in-app
chat has no sharing tools (only the external connector has `find_buildos_person` /
`list_buildos_people`). Recommendation at the time: no chat button here until sharing tools exist.

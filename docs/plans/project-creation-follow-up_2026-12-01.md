<!-- docs/plans/project-creation-follow-up_2026-12-01.md -->
<!-- doc-status: point-in-time -->

# The first conversation after project creation

> **Product proposal · December 1, 2026.** This draft describes an experience to try in BuildOS chat.

**Create the project as soon as there is enough to save. Then have Jev ask a few important questions, one per turn, to work out the next move and clarify the parts of the project that matter most.** The project is ready to open immediately. The conversation continues in the same place, whether this is someone's first project or their fiftieth.

## How it should feel

|          | Example conversation                                                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **User** | I'm writing a book about running a bakery. Four chapters are drafted. Chapter 5 is stuck, and my editor wants a sample by April 15.                            |
| **Jev**  | I saved **Bakery Book** with the April 15 sample deadline. Does your editor need chapter 5 for the sample, or could you send one of the four drafted chapters? |
| **User** | Chapter 2 would work. It's the one about pricing cakes.                                                                                                        |
| **Jev**  | What would you want to improve in chapter 2 before your editor sees it?                                                                                        |
| **User** | The wedding cake section feels thin. I have an old invoice I could use.                                                                                        |
| **Jev**  | What do you want that invoice to show the reader?                                                                                                              |
| **User** | How much labor I forgot to charge for. Add a task to turn that into a worked example.                                                                          |
| **Jev**  | Added **Turn the wedding cake invoice into a worked example for chapter 2** to Bakery Book. Start with the invoice and the hours you spent on that cake.       |

Here the deadline and the stuck chapter were both known. The first answer established that chapter 5 could wait. The second surfaced material the user already had. The third gave that material a purpose and turned it into a specific next step. If the editor had required chapter 5, the conversation would have gone in a different direction immediately. Jev could ask “Where in chapter 5 do you get stuck?”

## How Jev chooses what to ask

Use the user's words, the conversation so far and the confirmed saves. Pick the uncertainty with the biggest effect on what happens next or what would count as success. Even when a first task exists, the intended audience, a constraint or a decision someone else owns may change how to approach it.

| What the user has told us                                                                           | What Jev could say after saving                                                                                                                |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A rough idea. “I want to start a neighborhood dinner.”                                              | “Who do you picture around the table for the first dinner?” A few friends and an open invitation lead to different first steps.                |
| Work is underway. “We’re moving the shop online. The catalog is ready.”                             | “What still has to happen before someone can place the first order?” This invites the user to supply work Jev couldn't infer from the catalog. |
| A blocker. “The dental practice wants online booking. I’m worried it’ll eat the six-week redesign.” | “What booking system does the practice use today?” The answer changes what to scope before kickoff.                                            |
| A clear next action. “The venue is booked. My only next step is to send the invitations Friday.”    | “I saved **Send the invitations** for Friday. That’s where you can pick up.” The user already supplied the next move.                          |

Start with one short question and usually follow it with one or two more, each on its own turn. Before asking again, consider what the answer just settled, what it introduced, and which remaining uncertainty could change the work. A pair of plausible choices can make a question easier to answer. The user can always answer in their own words, paste notes, say “help me decide,” change the subject or leave.

## What happens to the answer

- **A fact or correction** updates the relevant existing project detail through the normal project-chat tools. For example, “Chapter 5 is actually finished” corrects the saved status wherever that status is recorded. Say what changed after the save succeeds.
- **A commitment** becomes the appropriate goal or task. Reuse an existing record when the answer refines it. A possibility such as “Maybe chapter 2” stays open for discussion until the user chooses.
- **An uncertain answer** calls for help making the decision. For the book, Jev might suggest choosing the chapter that best shows the book's voice and offer to compare two chapter summaries.
- **Wrap up** by naming the first action and any important decision that shaped it. Two or three questions is the proposed default. Finish sooner when the way forward is clear, and follow the user's lead if they want to keep digging. “Just save this” ends on the receipt. Leaving the chat leaves the saved project accessible.

## First implementation slice

1. **Change the successful create reply in the existing chat.** The worker can close an ordinary reviewed creation on a fixed receipt. Use the successful project creation result and completion of the requested writes to trigger the follow-up. Show the confirmed creation receipt immediately. Hold any model-written answer until a tool-free editing pass has chosen the useful sentences and the one optional question. If that pass fails, show the verified save receipt when available. [Worker closing logic](../../apps/worker/src/workers/agentic-chat/provider/turn-state.ts) · [Build-request closing instructions](../../apps/worker/src/workers/agentic-chat/provider/repair-policy.ts) · [Project creation workflow](../../apps/web/src/lib/services/agentic-chat-lite/prompt/build-lite-prompt.ts)
2. **Carry the interview through the next few project-chat turns.** The create result supplies the project ID and the worker shifts the session into project context. Keep a small piece of progress on that conversation identifying the project, how many questions have been delivered, and whether the exchange is active or finished. Feed the actual prior questions and answers into the next turn. The model decides whether to ask again or wrap up through a structured response field. When an answer produces a write, the successful receipt and the next question can share one reply. The same receipt shortcut that closes creation can otherwise cut the interview off here. Advance progress once per delivered turn so replays and retries cannot spend a question twice. [Create result](../../apps/worker/src/workers/agentic-chat/mutations/create-onto-project-adapter.ts) · [Session context shift](../../apps/worker/src/workers/agentic-chat/turn/turn-run-services.ts)
3. **Carry the conversation across an early close.** Onboarding and Today already recover the creation and show a project receipt. Both clear the creation session ID on successful recovery. Retain a separate reference to the completed conversation so a **Continue conversation** action can reopen it at the latest message. Keep **Open project** available. Read the saved transcript on reopen, including any answer the user has already given. [Onboarding capture](../../apps/web/src/lib/components/onboarding-v2/ProjectsCaptureStep.svelte) · [Workspace capture and recovery](../../apps/web/src/lib/components/workspace/WorkspaceFirstRun.svelte) · [Activation receipt](../../apps/web/src/lib/components/onboarding-v3/ActivationReceipt.svelte)

## How a question reaches the chat

The repair café trial exposed two questions in one reply. The work summary offered to make a task, then the follow-up asked for the volunteers’ names. Only the second question counted toward the limit.

```mermaid
flowchart LR
    A[Save requested work] --> B[Draft the answer]
    B --> C[Choose one missing input or finish]
    C --> D[Check the question and remaining count]
    D --> E[Publish the reply and save its progress together]
    E -->|User answers| A
```

The model can use the normal tools to save a task or correct a project detail. A separate editing pass can select text from the draft and propose one question. The worker holds the draft out of the live preview, removes requests for input from the answer, and publishes the accepted question in its own slot. A host-generated save receipt can appear immediately.

Each proposed question identifies the decision, the specific missing input and what answering would supply. A date can be known while a session’s duration is still open. The worker rejects a known or repeated input, a request for the recommendation itself, and a proposal after three delivered questions. The model judges meaning. The worker enforces the slot and count. When question three gets an answer, the editor can still prepare the recommendation with zero question slots available.

For the next live review, start a fresh project with a real ambiguity, answer each delivered question, and capture the reply to answer three. Check both the visible transcript and the saved question count. This trial follows product review and separate paid-run approval.

## What would convince us it works

- Walk through the sparse dinner idea, the bakery deadline, the explicit invitation task and a request to build software. Run both bakery branches. The chapter 2 answer should lead to preparing the sample and the chapter 5 answer to diagnosing the block. Also answer one question with a task and a new constraint together. Check that Jev saves the task once and can ask about the constraint in the same reply. Check that a user can stop after any turn.
- Exercise an ordinary create, a partial save, a failed closing answer and a close/reopen while creation is finishing. A partial save should tell the user exactly what still needs attention. On reopen, an answer must land in the original project and a completed task creation must appear once. [Worker receipt tests](../../apps/worker/tests/agenticChatDirectWriteReceipt.test.ts) · [Onboarding handoff tests](../../apps/web/src/lib/components/onboarding-v2/ProjectsCaptureStep.test.ts)
- Compare eligible chat-created projects before and after the change. Measure how often the user adds a fact, corrects a detail or chooses a first action in that session. Use a small human-reviewed sample for that judgment. Also track time to the closing reply, model cost per creation, and whether users still open the project when they skip the question.

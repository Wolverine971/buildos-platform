<!-- apps/web/scripts/connect-screens/README.md -->

# Connect walkthrough screenshots

- **Last updated:** 2026-12-03
- **Status:** Active
- **Scope:** The real screenshots in the "Connect your AI" walkthrough on `/integrations`

ChatGPT, Claude and Gemini change their screens often. Each step in the walkthrough shows a
real screenshot with the day it was checked and the address where that screen lives, so people
can still find it after a redesign. A step with no screenshot shows a simplified drawing.

| What                          | Where                                                                  |
| ----------------------------- | ---------------------------------------------------------------------- |
| Steps, words, addresses       | `apps/web/src/lib/components/agent-setup/connect/connect-guides.ts`    |
| Which screenshots exist, when | `apps/web/src/lib/components/agent-setup/connect/connect-screens.json` |
| The images                    | `apps/web/static/integrations/screens/<key>.webp`                      |

## Refresh: once a month, or after ChatGPT, Claude or Gemini ships a redesign

1. See what's due: `node apps/web/scripts/connect-screens/status.mjs` (exits 1 when anything is
   older than 35 days or missing).
2. BuildOS's own screens (free, test account, nothing saved):
   `node apps/web/scripts/connect-screens/capture-buildos.mjs --base http://localhost:<port>`
   against a running web dev server.
3. ChatGPT, Claude and Gemini screens need DJ's signed-in Chrome. Ask Claude Code with Claude in
   Chrome: "Refresh the connect screenshots, following apps/web/scripts/connect-screens/README.md."
   The agent follows the rules below.
4. If a screen moved, update the step's words and `place` address in `connect-guides.ts` to
   match what the agent saw, then check `/integrations` in the browser.

5. Close the reminder: mark DJ's "Refresh agent connect screenshots (monthly)" task done in his
   BuildOS Workspace and create the same task due one month later (BuildOS tasks don't repeat on
   their own). The first one is due 2027-01-03.

## Rules for the agent taking third-party screenshots

- Never generate images. Only capture real screenshots.
- Change nothing on DJ's accounts: no final Create, Add, Save, Connect, Approve, Send or Install,
  no submitted forms, no sent messages, no setting left changed. Opening menus and dialogs is
  fine. Typing `BuildOS` and `https://build-os.com/mcp/buildos` into an add-server form is fine;
  then Cancel. Typing `@Build` in a composer is fine; then clear it without sending.
- Before each capture, hide personal data (chat titles, names, email, avatar, workspace names,
  installed plugins and connectors) by cropping or with injected CSS blur. Check the saved image.
- For each screen: read `window.innerWidth`, the crop rectangle and the "hot" element's
  `getBoundingClientRect()` in CSS pixels, take a screenshot with `save_to_disk`, then run:

    ```sh
    node apps/web/scripts/connect-screens/add-shot.mjs --key <key> --in <png> \
      --viewport <innerWidth> --crop x,y,w,h --hot x,y,w,h --page <https address>
    ```

    `--remove <key>` drops a shot so the step goes back to its drawing.

- Keys and what each shows (the `shot:` values in `connect-guides.ts`):
    - `chatgpt-plugins`: chatgpt.com/plugins, ring on "Add"
    - `chatgpt-add-menu`: the Add menu, ring on "Add custom MCP server"
    - `chatgpt-add-form`: the form filled in, ring on the server URL field
    - `chatgpt-mention`: a new chat with "@Build" typed, ring on BuildOS under Plugins
    - `claude-add-form`, `claude-connectors`: claude.ai/customize/connectors (the Chrome extension
      blocks Claude's settings pages; these stay drawings unless DJ captures them by hand)
    - `claude-chat-connectors`: a new chat, "+" then Plugins then Connectors
    - `gemini-settings`: Settings menu, ring on "Developer Mode"
    - `gemini-apps`: gemini.google.com/devmode "Choose an app", ring on "Create new"
    - `gemini-add-form`: "Connect to an MCP server" with the URL typed, ring on the URL field
- Report the exact labels and addresses seen at each step, especially anything that differs
  from the walkthrough's words.

## Taking one by hand

Take a normal macOS screenshot (⌘⇧4) of just the area, then run `add-shot.mjs` with
`--viewport` set to the image's width in points and `--crop 0,0,<w>,<h>` for the whole image.

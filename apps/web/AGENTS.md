<!-- apps/web/AGENTS.md -->
<!-- apps/web/AGENTS.md — auto-loaded for work under apps/web via apps/web/CLAUDE.md. -->

# BuildOS Web Rules

- After Svelte edits run `pnpm --filter @buildos/web check` (svelte-kit sync + svelte-check).
  Landmine: it deletes the dev server's generated proxy types, so every page 500s; run
  `touch apps/web/vite.config.ts` afterwards to restart Vite in place.
- Use the svelte plugin's skills and autofixer on components you write or change.
- Design system: Inkprint (`apps/web/docs/technical/components/INKPRINT_DESIGN_SYSTEM.md`).
  Keep its tokens, light/dark support, and accessibility conventions. New Lucide icons are added
  to `$lib/icons/lucide.ts`.
- At each `{@html}`, name the sanitizer or trusted source in the lint comment. Escape `<` when
  inserting JSON-LD into a script element.
- Element behavior goes in attachments (`{@attach}`, `src/lib/attachments/`), not `use:` actions
  (`use:enhance` stays).
- Wrap surfaces that render records or model output in `ErrorBoundary`
  (`$lib/components/ui/ErrorBoundary.svelte`).
- Don't migrate unrelated legacy syntax, stores, or component APIs while doing something else.
- Experimental async Svelte is off. Compiling even one component with `await` switches the whole
  runtime to async scheduling, so a "one-page pilot" is an app-wide change; needs a product call.
- Don't put `overflow-x: hidden` on page-level wrappers; it silently breaks `position: sticky`
  for everything inside. Use `overflow-x: clip`.

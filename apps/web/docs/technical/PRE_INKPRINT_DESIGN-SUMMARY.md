<!-- apps/web/docs/technical/PRE_INKPRINT_DESIGN-SUMMARY.md -->

# Pre-Inkprint Design Systems: Summary

Covers the archived design docs: `technical/components/BUILDOS_STYLE_GUIDE.md`,
`DESIGN_SYSTEM_GUIDE.md`, `DESIGN_REFACTOR_STATUS.md`, `technical/design-system/` (Scratchpad Ops
guide, dark mode, README), `technical/INKPRINT_MIGRATION.md`, `MODAL_LAZY_LOADING_SUMMARY.md`,
`MOBILE_PERFORMANCE_OPTIMIZATION_PLAN.md`, and `ANIMATION_PERFORMANCE_AUDIT.md`. Originals are in
`docs/archive/apps/web/docs/technical/`.

## What it was

1. **Apple-inspired style guide (to Oct 2025).** Blue and purple gradients, glassmorphism, cool
   grays. A three-phase refactor took a self-scored "design health" from 62 to 92 and added
   Badge and Alert components.
2. **Scratchpad Ops (late 2025).** An "industrial-creative" look with dithering textures and
   `dither-*` classes, built around a scratchpad (chaos) to structure (order) metaphor.
3. **Inkprint migration (from 2025-12-07).** A tracker for moving components and routes onto
   the new tokens. Nothing uses `dither-*` any more.
4. **Performance passes (Nov 2025).** Lazy-loading modals, a mobile performance plan, and GPU
   utility classes (`.gpu-accelerate`, `.hover-scale`) that have since been removed.

## What replaced it

**Inkprint** is the only design system:
[`INKPRINT_DESIGN_SYSTEM.md`](./components/INKPRINT_DESIGN_SYSTEM.md), with tokens in
`apps/web/src/lib/styles/inkprint.css` and `pnpm --filter=web guardrails:styles` enforcing the
style contracts.

## What's still true

- Use semantic tokens (`bg-card`, `text-foreground`, `border-border`), not hardcoded colors or
  gradients. Every component supports light and dark mode.
- Accessibility (WCAG AA contrast, focus states) was a requirement in every system and still is.
- Lazy-load heavy modals and animate only transform and opacity. Those principles outlived the
  utilities that implemented them.

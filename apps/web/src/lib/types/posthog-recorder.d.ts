// apps/web/src/lib/types/posthog-recorder.d.ts
// posthog-js ships its session recorder as a side-effect bundle without type declarations.
// Importing it registers the recorder on window.__PosthogExtensions__.
declare module 'posthog-js/dist/posthog-recorder';

// apps/web/src/routes/design-system/home-shots/tour/+page.ts
// Browser only: the real components here ask the API as they mount, and tour-stub.ts answers
// them in the browser. A server render would skip the stub.
export const ssr = false;

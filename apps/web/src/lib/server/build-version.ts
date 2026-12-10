// apps/web/src/lib/server/build-version.ts
//
// The browser build reads SvelteKit's version from <html data-build-version> instead of having
// it baked into a shared chunk, so a deploy only renames chunks whose code changed (see
// stableKitChunks in vite.config.ts). Every page must carry it: without it, the new-deploy
// check would think every page is out of date. app.html holds the marker; hooks.server.ts
// fills it on every page.

export const BUILD_VERSION_MARKER = '%buildos.version%';

/** Put the build version where app.html marks it. Leaves other HTML chunks untouched. */
export function stampBuildVersion(html: string, version: string): string {
	if (!html.includes(BUILD_VERSION_MARKER)) return html;
	return html.replace(BUILD_VERSION_MARKER, version.replace(/[^\w.-]/g, ''));
}

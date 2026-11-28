// apps/web/src/lib/utils/html-sanitizer/engine.node.ts
//
// Server engine: sanitize-html, given the policy as-is. This is the same call the renderers
// made before the policy/engine split, so server output is unchanged.
import sanitizeHtml from 'sanitize-html';
import type { HtmlPolicy } from './policy';

export function sanitizeWithPolicy(html: string, policy: HtmlPolicy): string {
	return sanitizeHtml(html, policy as sanitizeHtml.IOptions);
}

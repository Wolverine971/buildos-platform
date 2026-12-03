// apps/web/src/lib/utils/comment-plain-text.ts
// A stored comment as plain text for previews and notifications: people mentions
// ([[user:id|Ana]]) read "@Ana", other entity references read as their label.
// The [[type:id|label]] markup is a structured format, so matching it is safe.

import { stripEntityReferences } from '$lib/utils/entity-reference-parser';

const USER_REFERENCE = /\[\[user:[\w-]+\|([^\]]+)\]\]/gi;

export function commentPlainText(body: string): string {
	return stripEntityReferences(body.replace(USER_REFERENCE, '@$1'));
}

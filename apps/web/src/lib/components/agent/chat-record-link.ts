// Signed-in chat opens records in their workspace. A read-only host can supply an inline reader.
import { getContext, setContext } from 'svelte';

const readerKey = Symbol('chat record reader');
type Reader = (href: string) => void;

export function provideChatRecordReader(open: Reader) {
	setContext(readerKey, open);
}

export function chatRecordLink() {
	const open = getContext<Reader | undefined>(readerKey);
	return {
		tag: open ? ('button' as const) : ('a' as const),
		inline: Boolean(open),
		attrs: (href: string) =>
			open
				? { type: 'button' as const, onclick: () => open(href) }
				: { href, target: '_blank', rel: 'noopener noreferrer' }
	};
}

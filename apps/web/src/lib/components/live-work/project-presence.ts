// apps/web/src/lib/components/live-work/project-presence.ts
//
// The "still here" check-in: while a project is open in a visible tab, tell the
// server every 25 seconds so teammates see you there, and say "left" when the tab
// is hidden or closed. The server ignores it for anyone who hides their presence.

const BEAT_MS = 25_000;

export type PresenceViewing = { type: string; id: string } | null;

export function startProjectPresence(
	projectId: string,
	viewing: () => PresenceViewing = () => null
): { beat: () => void; stop: () => void } {
	const url = `/api/onto/projects/${projectId}/presence`;
	let timer: ReturnType<typeof setInterval> | null = null;

	const send = (leaving: boolean) => {
		// keepalive lets the "left" note finish while the page is closing.
		void fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(leaving ? { leaving: true } : { viewing: viewing() }),
			keepalive: true
		}).catch(() => undefined);
	};
	const beat = () => {
		if (document.visibilityState === 'visible') send(false);
	};
	const onVisibility = () => send(document.visibilityState !== 'visible');
	const onPageHide = () => send(true);

	beat();
	timer = setInterval(beat, BEAT_MS);
	document.addEventListener('visibilitychange', onVisibility);
	window.addEventListener('pagehide', onPageHide);

	return {
		/** Check in now, for example when the open item changes. */
		beat,
		stop() {
			if (timer) clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisibility);
			window.removeEventListener('pagehide', onPageHide);
			send(true);
		}
	};
}

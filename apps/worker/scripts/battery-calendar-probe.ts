// apps/worker/scripts/battery-calendar-probe.ts
import type { AgenticChatCalendarReadPortV1 } from '@buildos/agentic-chat-runtime/tools';

/** Only coverage metadata crosses the worker probe boundary. */
export async function probeBatteryCalendar(
	calendar: Pick<AgenticChatCalendarReadPortV1, 'listEvents'>,
	userId: string
) {
	// The user-calendar window requested by Cedar 10; no project or source selector.
	const read = await calendar.listEvents({
		userId,
		timeMin: '2026-09-14T13:00:00Z',
		timeMax: '2026-09-14T21:00:00Z',
		timeZone: 'America/New_York',
		maxResults: 100,
		budgetMs: 15_000
	});
	return {
		flow: {
			legacy_single_account: 'single_calendar',
			source_aware: 'multi_calendar',
			none: 'none'
		}[read.mode],
		coverage: read.coverage,
		readableSources: read.sourceCount,
		successfulSources: read.successfulSourceCount,
		failedSources: read.failedSourceCount,
		partial: read.partial || read.truncated === true,
		reasonCodes: [...new Set(read.sourceFailures.map((failure) => failure.reason_code))]
	};
}

export function assertCalendarProbe(
	probe: Awaited<ReturnType<typeof probeBatteryCalendar>>,
	webUrl: string
) {
	if (
		(probe.flow === 'single_calendar' || probe.flow === 'multi_calendar') &&
		probe.coverage === 'complete' &&
		Number.isSafeInteger(probe.readableSources) &&
		probe.readableSources > 0 &&
		probe.successfulSources === probe.readableSources &&
		probe.failedSources === 0 &&
		probe.partial === false &&
		probe.reasonCodes.length === 0
	)
		return;
	const reasons = probe.reasonCodes.join(', ') || probe.coverage;
	const action = probe.reasonCodes.includes('agent_access_required')
		? `Sign in as BuildOS Test at ${webUrl}/profile?tab=calendar and enable Agent access for the connected QA Google account.`
		: 'Check the dedicated test calendar and its readable sources, then repeat the free preflight.';
	throw new Error(`The agent calendar read failed (${reasons}). ${action}`);
}

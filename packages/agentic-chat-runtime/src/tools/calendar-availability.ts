// packages/agentic-chat-runtime/src/tools/calendar-availability.ts
import {
	civilDateBoundaryInstant,
	instantToZonedIso,
	isDateOnlyValue,
	isIsoInstantString
} from '@buildos/shared-agent-ops/dates/civil-date';
import type { AgenticChatCalendarReadSummaryV1 } from './calendar-reads';

const MINUTE = 60_000;
const MAX_SLOTS = 8;

type Interval = { start?: string | null; end?: string | null };

function instant(value: string | null | undefined, timezone: string): number {
	if (!value) return NaN;
	if (isIsoInstantString(value)) return Date.parse(value);
	if (!isDateOnlyValue(value)) return NaN;
	try {
		// Google all-day end dates are exclusive, including across DST changes.
		return Date.parse(civilDateBoundaryInstant(value, 'start', timezone));
	} catch {
		return NaN;
	}
}

/**
 * Compute candidates from the complete read before display deduplication or
 * compaction. Keep the buffer inside the read window, since events immediately
 * outside it are unknown. Never infer duration or padding from conversation text.
 */
export function calendarSlotSuggestions(input: {
	duration: number;
	buffer: number;
	timeMin: string;
	timeMax: string;
	timezone: string;
	read: AgenticChatCalendarReadSummaryV1;
	fullWindow: boolean;
	busy: Interval[];
}) {
	const { duration, buffer, timeMin, timeMax, timezone, read } = input;
	const unverified = (reason: string) => ({ status: 'unverified', reason }) as const;
	if (
		!Number.isInteger(duration) ||
		duration < 1 ||
		duration > 1440 ||
		!Number.isInteger(buffer) ||
		buffer < 0 ||
		buffer > 1440
	) {
		return unverified(
			'Use integer slot_minutes from 1 to 1440 and buffer_minutes from 0 to 1440.'
		);
	}
	if (
		!input.fullWindow ||
		read.mode === 'none' ||
		read.coverage !== 'complete' ||
		read.partial !== false ||
		read.truncated ||
		!Number.isInteger(read.source_count) ||
		read.source_count < 1 ||
		read.successful_source_count !== read.source_count ||
		read.failed_source_count !== 0 ||
		read.source_failures.length > 0
	) {
		return unverified(
			'Read all user calendars for one explicit, unfiltered window with complete coverage before proposing slots.'
		);
	}
	const pad = buffer * MINUTE;
	const length = duration * MINUTE;
	const windowStart = instant(timeMin, timezone);
	const windowEnd = instant(timeMax, timezone);
	if (!(windowStart < windowEnd)) return unverified('The calendar window is invalid.');
	const blocked: [number, number][] = [];
	for (const item of input.busy) {
		const start = instant(item.start, timezone);
		const end = instant(item.end, timezone);
		if (!(start < end)) return unverified('A busy event has incomplete or invalid times.');
		blocked.push([start - pad, end + pad]);
	}
	blocked.sort((a, b) => a[0] - b[0]);
	const slots: { start: string; end: string }[] = [];
	let cursor = windowStart + pad;
	const cutoff = windowEnd - pad;
	function fill(until: number) {
		cursor = Math.ceil(cursor / MINUTE) * MINUTE;
		while (cursor + length <= until && slots.length < MAX_SLOTS) {
			slots.push({
				start: instantToZonedIso(new Date(cursor).toISOString(), timezone)!,
				end: instantToZonedIso(new Date(cursor + length).toISOString(), timezone)!
			});
			cursor += length;
		}
	}
	for (const [start, end] of blocked) {
		if (cursor >= cutoff || slots.length >= MAX_SLOTS) break;
		fill(Math.min(start, cutoff));
		cursor = Math.max(cursor, end);
	}
	fill(cutoff);
	return {
		status: 'calculated',
		slot_minutes: duration,
		buffer_minutes: buffer,
		timezone,
		basis: 'First non-overlapping options. Buffers around busy events stay inside the checked window. No events were created.',
		slots
	} as const;
}

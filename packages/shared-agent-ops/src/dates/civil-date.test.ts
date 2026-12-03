// packages/shared-agent-ops/src/dates/civil-date.test.ts
import { describe, expect, it, vi } from 'vitest';
import {
	CivilDateError,
	civilDateBoundaryInstant,
	endOfDayCalendarDate,
	isPastDue,
	isStartAhead,
	hasCivilTimezoneSensitiveValue,
	hasDateOnlyValue,
	instantToZonedIso,
	isDateOnlyValue,
	isIsoInstantString,
	isLocalDateTimeValue,
	isValidIanaTimezone,
	localDateTimeInstant,
	normalizeDateOnlyInput,
	resolveUserCivilTimezone
} from './civil-date';

describe('civilDateBoundaryInstant', () => {
	it('resolves a due date to the last second of the civil day in the user timezone', () => {
		expect(civilDateBoundaryInstant('2026-09-18', 'end', 'America/New_York')).toBe(
			'2026-09-19T03:59:59.000Z'
		);
	});

	it('resolves a start date to the first moment of the civil day in the user timezone', () => {
		expect(civilDateBoundaryInstant('2026-09-18', 'start', 'America/New_York')).toBe(
			'2026-09-18T04:00:00.000Z'
		);
	});

	it('handles the fall-back DST day where the day starts in EDT and ends in EST', () => {
		// 2026-11-01: New York leaves DST at 06:00Z, so midnight is -04:00 and
		// 23:59:59 is -05:00. A single-pass offset would land an hour off.
		expect(civilDateBoundaryInstant('2026-11-01', 'start', 'America/New_York')).toBe(
			'2026-11-01T04:00:00.000Z'
		);
		expect(civilDateBoundaryInstant('2026-11-01', 'end', 'America/New_York')).toBe(
			'2026-11-02T04:59:59.000Z'
		);
	});

	it('handles a positive-offset timezone', () => {
		expect(civilDateBoundaryInstant('2026-09-18', 'start', 'Asia/Tokyo')).toBe(
			'2026-09-17T15:00:00.000Z'
		);
		expect(civilDateBoundaryInstant('2026-09-18', 'end', 'Asia/Tokyo')).toBe(
			'2026-09-18T14:59:59.000Z'
		);
	});

	it('falls back to UTC when no timezone resolves', () => {
		expect(civilDateBoundaryInstant('2026-09-18', 'end', null)).toBe(
			'2026-09-18T23:59:59.000Z'
		);
		expect(civilDateBoundaryInstant('2026-09-18', 'start', undefined)).toBe(
			'2026-09-18T00:00:00.000Z'
		);
		expect(civilDateBoundaryInstant('2026-09-18', 'end', 'Not/AZone')).toBe(
			'2026-09-18T23:59:59.000Z'
		);
	});

	it('rejects values that are not real calendar dates', () => {
		expect(() => civilDateBoundaryInstant('2026-02-30', 'start', 'UTC')).toThrow(
			CivilDateError
		);
		expect(() => civilDateBoundaryInstant('2026-13-01', 'start', 'UTC')).toThrow(
			CivilDateError
		);
	});
});

describe('normalizeDateOnlyInput', () => {
	it('interprets a bare date at the requested civil boundary', () => {
		expect(
			normalizeDateOnlyInput('2026-09-15', {
				boundary: 'end',
				timezone: 'America/New_York'
			})
		).toBe('2026-09-16T03:59:59.000Z');
	});

	it('passes a full datetime through unchanged by default', () => {
		expect(
			normalizeDateOnlyInput(' 2026-09-18T10:30:00-04:00 ', {
				boundary: 'end',
				timezone: 'America/New_York'
			})
		).toBe('2026-09-18T10:30:00-04:00');
	});

	it('normalizes a full datetime to ISO when the caller asks for it', () => {
		expect(
			normalizeDateOnlyInput('2026-09-18T10:30:00-04:00', {
				boundary: 'end',
				timezone: 'America/New_York',
				datetimeOutput: 'iso'
			})
		).toBe('2026-09-18T14:30:00.000Z');
	});

	it('resolves an offset-less wall-clock datetime in the user timezone, not UTC', () => {
		// Previously passed through raw; Postgres then stored 5 PM UTC (1 PM in New York).
		expect(
			normalizeDateOnlyInput('2026-09-23T17:00:00', {
				boundary: 'end',
				timezone: 'America/New_York'
			})
		).toBe('2026-09-23T21:00:00.000Z');
		expect(
			normalizeDateOnlyInput('2026-09-23T17:00', {
				boundary: 'start',
				timezone: 'America/New_York',
				datetimeOutput: 'iso'
			})
		).toBe('2026-09-23T21:00:00.000Z');
	});

	it('rejects unparseable and empty values', () => {
		expect(() => normalizeDateOnlyInput('next tuesday', { boundary: 'start' })).toThrow(
			CivilDateError
		);
		expect(() => normalizeDateOnlyInput('   ', { boundary: 'start' })).toThrow(CivilDateError);
	});
});

describe('date-only detection', () => {
	it('recognizes bare dates only', () => {
		expect(isDateOnlyValue('2026-09-18')).toBe(true);
		expect(isDateOnlyValue(' 2026-09-18 ')).toBe(true);
		expect(isDateOnlyValue('2026-09-18T00:00:00Z')).toBe(false);
		expect(isDateOnlyValue(null)).toBe(false);
		expect(hasDateOnlyValue([undefined, null, '2026-09-18T00:00:00Z'])).toBe(false);
		expect(hasDateOnlyValue([undefined, '2026-09-18'])).toBe(true);
	});

	it('validates IANA timezones', () => {
		expect(isValidIanaTimezone('America/New_York')).toBe(true);
		expect(isValidIanaTimezone('UTC')).toBe(true);
		expect(isValidIanaTimezone('Mars/Olympus')).toBe(false);
		expect(isValidIanaTimezone('')).toBe(false);
		expect(isValidIanaTimezone(null)).toBe(false);
	});
});

describe('resolveUserCivilTimezone', () => {
	function clientReturning(result: unknown) {
		const maybeSingle = vi.fn(async () => result);
		const eq = vi.fn(() => ({ maybeSingle }));
		const select = vi.fn(() => ({ eq }));
		const from = vi.fn(() => ({ select }));
		return { client: { from }, from, select, eq };
	}

	it('reads users.timezone', async () => {
		const { client, from, select } = clientReturning({
			data: { timezone: 'America/New_York' },
			error: null
		});
		await expect(resolveUserCivilTimezone(client, 'user-1')).resolves.toBe('America/New_York');
		expect(from).toHaveBeenCalledWith('users');
		expect(select).toHaveBeenCalledWith('timezone');
	});

	it('returns null for a missing, blank, or invalid timezone', async () => {
		await expect(
			resolveUserCivilTimezone(clientReturning({ data: null, error: null }).client, 'user-1')
		).resolves.toBeNull();
		await expect(
			resolveUserCivilTimezone(
				clientReturning({ data: { timezone: 'Mars/Olympus' }, error: null }).client,
				'user-1'
			)
		).resolves.toBeNull();
	});

	it('never throws when the lookup fails', async () => {
		const client = {
			from: () => {
				throw new Error('boom');
			}
		};
		await expect(resolveUserCivilTimezone(client, 'user-1')).resolves.toBeNull();
		await expect(resolveUserCivilTimezone(null, 'user-1')).resolves.toBeNull();
		await expect(
			resolveUserCivilTimezone(clientReturning({ data: null }).client, null)
		).resolves.toBeNull();
	});
});

describe('isIsoInstantString', () => {
	it('accepts only datetimes carrying an explicit offset', () => {
		expect(isIsoInstantString('2026-09-23T03:59:59Z')).toBe(true);
		expect(isIsoInstantString('2026-09-23T03:59:59.123Z')).toBe(true);
		expect(isIsoInstantString('2026-09-23T03:59:59+00:00')).toBe(true);
		expect(isIsoInstantString('2026-09-22T23:59:59-0400')).toBe(true);
		expect(isIsoInstantString('2026-09-23T03:59Z')).toBe(true);
	});

	it('rejects civil dates, naive datetimes, and non-strings', () => {
		// A bare calendar date is a civil day; rewriting it would invent a time.
		expect(isIsoInstantString('2026-09-22')).toBe(false);
		expect(isIsoInstantString('2026-09-22T10:00:00')).toBe(false);
		expect(isIsoInstantString('2026-09-22 10:00:00+00')).toBe(false);
		expect(isIsoInstantString('next tuesday')).toBe(false);
		expect(isIsoInstantString('')).toBe(false);
		expect(isIsoInstantString(null)).toBe(false);
		expect(isIsoInstantString(1758600000000)).toBe(false);
	});
});

describe('instantToZonedIso', () => {
	it('renders a UTC instant as the user timezone wall clock during EDT', () => {
		// The exact off-by-one-day case: 03:59:59Z is still September 22 in NY.
		expect(instantToZonedIso('2026-09-23T03:59:59+00:00', 'America/New_York')).toBe(
			'2026-09-22T23:59:59-04:00'
		);
		expect(instantToZonedIso('2026-09-23T03:59:59.000Z', 'America/New_York')).toBe(
			'2026-09-22T23:59:59-04:00'
		);
	});

	it('uses the DST-correct offset during EST', () => {
		expect(instantToZonedIso('2026-11-20T04:59:59Z', 'America/New_York')).toBe(
			'2026-11-19T23:59:59-05:00'
		);
	});

	it('re-renders an already-offset input in the target timezone', () => {
		expect(instantToZonedIso('2026-09-22T23:59:59-04:00', 'Asia/Tokyo')).toBe(
			'2026-09-23T12:59:59+09:00'
		);
		expect(instantToZonedIso('2026-09-22T23:59:59-04:00', 'America/New_York')).toBe(
			'2026-09-22T23:59:59-04:00'
		);
	});

	it('falls back to +00:00 when no timezone resolves', () => {
		expect(instantToZonedIso('2026-09-23T03:59:59Z', null)).toBe('2026-09-23T03:59:59+00:00');
		expect(instantToZonedIso('2026-09-23T03:59:59Z', undefined)).toBe(
			'2026-09-23T03:59:59+00:00'
		);
		expect(instantToZonedIso('2026-09-23T03:59:59Z', 'Mars/Olympus')).toBe(
			'2026-09-23T03:59:59+00:00'
		);
	});

	it('drops sub-second precision', () => {
		expect(instantToZonedIso('2026-09-23T03:59:59.987Z', 'UTC')).toBe(
			'2026-09-23T03:59:59+00:00'
		);
	});

	it('returns null for anything that is not an instant', () => {
		expect(instantToZonedIso('2026-09-22', 'America/New_York')).toBeNull();
		expect(instantToZonedIso('2026-09-22T10:00:00', 'America/New_York')).toBeNull();
		expect(instantToZonedIso('not a date', 'America/New_York')).toBeNull();
	});
});

describe('localDateTimeInstant', () => {
	it('uses the DST-correct offset on each side of a transition', () => {
		expect(localDateTimeInstant('2026-07-01T09:00:00', 'America/New_York')).toBe(
			'2026-07-01T13:00:00.000Z'
		);
		expect(localDateTimeInstant('2026-12-01T09:00:00', 'America/New_York')).toBe(
			'2026-12-01T14:00:00.000Z'
		);
	});

	it('handles positive offsets, space separators, and fractional seconds', () => {
		expect(localDateTimeInstant('2026-09-23 09:30:15.250', 'Asia/Kolkata')).toBe(
			'2026-09-23T04:00:15.250Z'
		);
	});

	it('falls back to UTC when no timezone resolves', () => {
		expect(localDateTimeInstant('2026-09-23T17:00:00', null)).toBe('2026-09-23T17:00:00.000Z');
		expect(localDateTimeInstant('2026-09-23T17:00:00', 'Not/AZone')).toBe(
			'2026-09-23T17:00:00.000Z'
		);
	});

	it('rejects impossible dates and times', () => {
		expect(() => localDateTimeInstant('2026-02-30T10:00:00', 'UTC')).toThrow(CivilDateError);
		expect(() => localDateTimeInstant('2026-09-23T24:30:00', 'UTC')).toThrow(CivilDateError);
		expect(() => localDateTimeInstant('2026-09-23T17:00:00Z', 'UTC')).toThrow(CivilDateError);
	});
});

describe('timezone-sensitive value detection', () => {
	it('flags bare dates and offset-less datetimes, not instants', () => {
		expect(isLocalDateTimeValue('2026-09-23T17:00:00')).toBe(true);
		expect(isLocalDateTimeValue(' 2026-09-23 17:00 ')).toBe(true);
		expect(isLocalDateTimeValue('2026-09-23T17:00:00Z')).toBe(false);
		expect(isLocalDateTimeValue('2026-09-23T17:00:00-04:00')).toBe(false);
		expect(isLocalDateTimeValue('2026-09-23')).toBe(false);
		expect(hasCivilTimezoneSensitiveValue([null, '2026-09-23T17:00:00'])).toBe(true);
		expect(hasCivilTimezoneSensitiveValue(['2026-09-23'])).toBe(true);
		expect(hasCivilTimezoneSensitiveValue(['2026-09-23T17:00:00.000Z', undefined])).toBe(false);
	});
});

describe('endOfDayCalendarDate', () => {
	it('reads a date-only due as the day it was set for, from any timezone', () => {
		// "Dec 2" set in Denver, New York, India, Hawaii and New Zealand summer.
		expect(
			endOfDayCalendarDate(civilDateBoundaryInstant('2026-12-02', 'end', 'America/Denver'))
		).toBe('2026-12-02');
		expect(
			endOfDayCalendarDate(civilDateBoundaryInstant('2026-12-02', 'end', 'America/New_York'))
		).toBe('2026-12-02');
		expect(
			endOfDayCalendarDate(civilDateBoundaryInstant('2026-12-02', 'end', 'Asia/Calcutta'))
		).toBe('2026-12-02');
		expect(
			endOfDayCalendarDate(civilDateBoundaryInstant('2026-12-02', 'end', 'Pacific/Honolulu'))
		).toBe('2026-12-02');
		expect(
			endOfDayCalendarDate(civilDateBoundaryInstant('2026-12-02', 'end', 'Pacific/Auckland'))
		).toBe('2026-12-02');
		expect(endOfDayCalendarDate('2026-12-02T23:59:59Z')).toBe('2026-12-02');
	});

	it('leaves clock times alone', () => {
		expect(endOfDayCalendarDate('2026-12-03T04:59:00.000Z')).toBeNull();
		expect(endOfDayCalendarDate('2026-12-02T15:30:00.000Z')).toBeNull();
		expect(endOfDayCalendarDate('2026-12-03T06:59:59.250Z')).toBeNull();
		expect(endOfDayCalendarDate('2026-12-03T06:58:59.000Z')).toBeNull();
		expect(endOfDayCalendarDate('not a date')).toBeNull();
	});
});

describe('plain date deadlines', () => {
	it('keeps a plain due date due through the end of that day where the viewer is', () => {
		// Dec 2 in New York ends at 05:00Z Dec 3; in Denver at 07:00Z.
		const task = { due_at: '2026-12-03T06:59:59.000Z', due_date: '2026-12-02' };
		expect(isPastDue(task, Date.parse('2026-12-03T04:59:00Z'), 'America/New_York')).toBe(false);
		expect(isPastDue(task, Date.parse('2026-12-03T05:00:01Z'), 'America/New_York')).toBe(true);
		expect(isPastDue(task, Date.parse('2026-12-03T06:00:00Z'), 'America/Denver')).toBe(false);
		expect(
			isPastDue(
				{ due_at: '2026-12-02T15:00:00Z', due_date: null },
				Date.parse('2026-12-02T15:01:00Z')
			)
		).toBe(true);
		expect(isPastDue({ due_at: null, due_date: null })).toBe(false);
	});

	it('treats a plain start date as begun from that day’s first moment where the viewer is', () => {
		const task = { start_at: '2026-12-02T05:00:00.000Z', start_date: '2026-12-02' };
		expect(isStartAhead(task, Date.parse('2026-12-02T06:00:00Z'), 'America/Denver')).toBe(true);
		expect(isStartAhead(task, Date.parse('2026-12-02T07:00:00Z'), 'America/Denver')).toBe(
			false
		);
		expect(
			isStartAhead({ start_at: '2026-12-02T15:00:00Z' }, Date.parse('2026-12-02T14:00:00Z'))
		).toBe(true);
	});
});

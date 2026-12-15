// apps/web/src/lib/utils/project-tour-state.test.ts
import { describe, expect, it } from 'vitest';
import {
	applyProjectTourEvent,
	isProjectTourEvent,
	projectTourOfferOpen,
	readProjectTour
} from './project-tour-state';

const NONE = { started_at: null, finished_at: null, dismissed_at: null };
const at = (iso: string) => new Date(iso);

describe('project tour state', () => {
	it('reads nothing from settings that have no tour, or a broken one', () => {
		expect(readProjectTour(null)).toEqual(NONE);
		expect(readProjectTour({ hide_presence: true })).toEqual(NONE);
		expect(readProjectTour({ project_tour: 'yes' })).toEqual(NONE);
		expect(readProjectTour({ project_tour: { started_at: 'not a date' } })).toEqual(NONE);
	});

	it('keeps the first start: taking the tour again does not restart the two days', () => {
		const first = applyProjectTourEvent(NONE, 'started', at('2026-12-15T10:00:00Z'));
		const again = applyProjectTourEvent(first, 'started', at('2026-12-16T18:00:00Z'));
		expect(again.started_at).toBe('2026-12-15T10:00:00.000Z');
	});

	it('offers the tour for two days to someone who left early, then stops by itself', () => {
		const left = applyProjectTourEvent(NONE, 'started', at('2026-12-15T10:00:00Z'));
		expect(projectTourOfferOpen(NONE, at('2026-12-15T10:00:00Z'))).toBe(false);
		expect(projectTourOfferOpen(left, at('2026-12-15T10:01:00Z'))).toBe(true);
		expect(projectTourOfferOpen(left, at('2026-12-17T09:59:00Z'))).toBe(true);
		expect(projectTourOfferOpen(left, at('2026-12-17T10:00:00Z'))).toBe(false);
	});

	it('stops offering once they finish it or wave it off', () => {
		const left = applyProjectTourEvent(NONE, 'started', at('2026-12-15T10:00:00Z'));
		const soon = at('2026-12-15T11:00:00Z');
		expect(projectTourOfferOpen(applyProjectTourEvent(left, 'finished', soon), soon)).toBe(
			false
		);
		expect(projectTourOfferOpen(applyProjectTourEvent(left, 'dismissed', soon), soon)).toBe(
			false
		);
	});

	it('round-trips through the saved settings', () => {
		const state = applyProjectTourEvent(NONE, 'finished', at('2026-12-15T10:00:00Z'));
		expect(readProjectTour({ hide_presence: true, project_tour: state })).toEqual(state);
	});

	it('knows its three events', () => {
		expect(isProjectTourEvent('started')).toBe(true);
		expect(isProjectTourEvent('finished')).toBe(true);
		expect(isProjectTourEvent('dismissed')).toBe(true);
		expect(isProjectTourEvent('reset')).toBe(false);
	});
});

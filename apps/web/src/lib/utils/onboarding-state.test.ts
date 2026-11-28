// apps/web/src/lib/utils/onboarding-state.test.ts
// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
	clearOnboardingDrafts,
	onboardingProgress,
	onboardingStep,
	onboardingStorageKey,
	readOnboardingDraft,
	resumeOnboardingStep,
	saveSignupHandle,
	takeSignupHandle,
	writeOnboardingDraft
} from './onboarding-state';

describe('onboarding milestones and account isolation', () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
	});
	it('never calls the Ready milestone complete until completion is committed', () => {
		expect(onboardingProgress(3)).toBe(60);
		expect(onboardingProgress(4)).toBe(80);
		expect(onboardingProgress(4, true)).toBe(100);
		// Answering both questions finishes the second step (the first project is step one).
		expect(onboardingStep(undefined, 'explore', 'low')).toBe(2);
		expect(onboardingStep(1, 'organize', null)).toBe(1);
		expect(onboardingStep(99)).toBe(4);
	});
	it('resumes at the box until there is something to build on, then at the questions', () => {
		const answered = { intent: 'organize', stakes: 'high' };
		// Brand new.
		expect(resumeOnboardingStep({ step: 0, hasStart: false })).toBe(0);
		// Answered the questions under the old order (questions first) but never made a project.
		expect(resumeOnboardingStep({ step: 1, ...answered, hasStart: false })).toBe(0);
		// First project made, questions not answered yet.
		expect(resumeOnboardingStep({ step: 1, hasStart: true })).toBe(1);
		expect(
			resumeOnboardingStep({ step: 1, intent: 'plan', stakes: null, hasStart: true })
		).toBe(1);
		// Project and answers: on to notifications, or wherever they had reached.
		expect(resumeOnboardingStep({ step: 1, ...answered, hasStart: true })).toBe(2);
		expect(resumeOnboardingStep({ step: 3, ...answered, hasStart: true })).toBe(3);
		// "Just looking" may skip the first project.
		expect(
			resumeOnboardingStep({ step: 0, intent: 'explore', stakes: 'low', hasStart: false })
		).toBe(2);
	});
	it('keeps drafts separate between accounts and rejects an owner mismatch', () => {
		writeOnboardingDraft('alice', 'capture', { draft: 'Private idea' });
		expect(readOnboardingDraft('bob', 'capture')).toBeNull();
		localStorage.setItem(
			onboardingStorageKey('bob', 'capture'),
			localStorage.getItem(onboardingStorageKey('alice', 'capture'))!
		);
		expect(readOnboardingDraft('bob', 'capture')).toBeNull();
		expect(readOnboardingDraft('alice', 'capture')).toEqual({ draft: 'Private idea' });
	});
	it('clears both current and legacy onboarding storage without deleting unrelated preferences', () => {
		writeOnboardingDraft('alice', 'capture', { draft: 'Private idea' });
		localStorage.setItem('theme', 'dark');
		sessionStorage.setItem('buildos_onboarding_step2_state', 'legacy');
		clearOnboardingDrafts();
		expect(readOnboardingDraft('alice', 'capture')).toBeNull();
		expect(sessionStorage.getItem('buildos_onboarding_step2_state')).toBeNull();
		expect(localStorage.getItem('theme')).toBe('dark');
	});
	it('hands a valid signup handle to onboarding once, and sign-out clears it', () => {
		saveSignupHandle('  @Sam-Rivera ');
		expect(takeSignupHandle()).toBe('sam-rivera');
		expect(takeSignupHandle()).toBeNull();

		saveSignupHandle('no spaces');
		expect(takeSignupHandle()).toBeNull();

		saveSignupHandle('samrivera');
		clearOnboardingDrafts();
		expect(takeSignupHandle()).toBeNull();
	});
});

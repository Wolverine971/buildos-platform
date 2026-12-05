// apps/web/src/lib/components/people/project-arrival.test.ts
import { describe, expect, it } from 'vitest';
import { projectArrivalHref } from './project-arrival';

describe('projectArrivalHref', () => {
	it('opens the project with the join welcome', () => {
		expect(projectArrivalHref('p 1', 'joined', 'read')).toBe(
			'/projects/p%201?joined=1&agentSetup=read'
		);
	});
	it('sends a new account to the "You’re in" setup start instead', () => {
		expect(projectArrivalHref('p1', 'joined', 'write', true)).toBe('/onboarding?joined=p1');
	});
	it('opens the project for someone already in it, even mid-setup', () => {
		expect(projectArrivalHref('p1', 'already_member', null, true)).toBe('/projects/p1');
	});
});

// apps/web/src/lib/components/onboarding-v3/ActivationReceipt.test.ts
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/svelte';
import type { ActivationPacket } from '$lib/utils/onboarding-state';
import ActivationReceipt from './ActivationReceipt.svelte';

// 2026-11-29: a new signup asked BuildOS to build a Linux distribution and was shown
// "Your project is ready". The receipt has to say plainly that nothing was built.
function packet(overrides: { build_request?: boolean; tasks?: number }): ActivationPacket {
	return {
		project: {
			id: 'project-1',
			name: 'DehdashtOS',
			description: 'A bootable Linux distribution.',
			next_step_short: null,
			...(overrides.build_request === undefined
				? {}
				: { build_request: overrides.build_request })
		},
		start_here: null,
		counts: { tasks: overrides.tasks ?? 0, goals: 0, documents: 1, plans: 0, milestones: 0 },
		sample_entities: []
	};
}

const NOT_BUILT = 'BuildOS didn’t build DehdashtOS';

describe('receipt for a project the person asked BuildOS to build', () => {
	afterEach(() => cleanup());

	it('says it was not built and counts the steps it laid out', () => {
		render(ActivationReceipt, {
			packet: packet({ build_request: true, tasks: 6 }),
			onRetry: () => {}
		});
		expect(screen.getByText(NOT_BUILT)).toBeTruthy();
		expect(screen.getByText(/laid out 6\s+steps to build from/)).toBeTruthy();
		expect(screen.getByText(/Do the building in your own tools/)).toBeTruthy();
	});

	it('points to chat when no steps were created', () => {
		render(ActivationReceipt, {
			packet: packet({ build_request: true, tasks: 0 }),
			onRetry: () => {}
		});
		expect(screen.getByText(NOT_BUILT)).toBeTruthy();
		expect(screen.getByText(/Ask in chat to break the work into\s+steps/)).toBeTruthy();
		expect(screen.queryByText(/laid out/)).toBeNull();
	});

	it('stays off an ordinary project', () => {
		for (const build_request of [false, undefined]) {
			render(ActivationReceipt, {
				packet: packet({ build_request, tasks: 3 }),
				onRetry: () => {}
			});
			expect(screen.queryByText(NOT_BUILT)).toBeNull();
			cleanup();
		}
	});
});

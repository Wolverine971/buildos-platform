// apps/web/src/lib/components/agent-setup/connect/connect-guides.test.ts
// Catches a walkthrough that would strand someone: a screenshot that 404s, a step with no
// way to verify, or a "where this lives" link that isn't a real address.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	BUILDOS_MCP_URL,
	CLAUDE_ADD_CONNECTOR_URL,
	CONNECT_APPS,
	checkedLabel
} from './connect-guides';
import screens from './connect-screens.json';

const flows = CONNECT_APPS.flatMap((app) =>
	[
		['signin', app.signin],
		['key', app.key]
	].flatMap(([method, flow]) => (flow && typeof flow === 'object' ? [{ app, method, flow }] : []))
);

describe('connect walkthrough', () => {
	it('ends every walkthrough with the live "did it work" check', () => {
		for (const { flow } of flows) {
			expect(flow.steps.at(-1)?.draw.kind).toBe('live');
			expect(new Set(flow.steps.map((step) => step.id)).size).toBe(flow.steps.length);
		}
	});

	it('has an image file for every screenshot in the manifest', () => {
		const statics = join(process.cwd(), 'static');
		for (const [key, shot] of Object.entries(screens)) {
			const file = shot.src.split('?')[0] ?? '';
			expect(file, key).toBe(`/integrations/screens/${key}.webp`);
			expect(existsSync(join(statics, file)), key).toBe(true);
			expect(shot.capturedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			if ('hot' in shot && shot.hot) {
				for (const n of Object.values(shot.hot)) expect(n).toBeGreaterThanOrEqual(0);
				expect(shot.hot.x + shot.hot.w).toBeLessThanOrEqual(1.01);
				expect(shot.hot.y + shot.hot.h).toBeLessThanOrEqual(1.01);
			}
		}
	});

	it('links every "where this lives" note to an https address', () => {
		for (const { flow } of flows)
			for (const step of flow.steps)
				if (step.place) {
					expect(step.place.href).toMatch(/^https:\/\//);
					expect(step.place.label).not.toMatch(/^https?:/);
				}
	});

	it('opens Claude with BuildOS filled in', () => {
		const url = new URL(CLAUDE_ADD_CONNECTOR_URL);
		expect(url.origin).toBe('https://claude.ai');
		expect(url.searchParams.get('connectorName')).toBe('BuildOS');
		expect(url.searchParams.get('connectorUrl')).toBe(BUILDOS_MCP_URL);
	});

	it('uses no em dashes in any words people read', () => {
		expect(JSON.stringify(CONNECT_APPS)).not.toContain('—');
	});

	it('formats the checked day as a local calendar date', () => {
		expect(checkedLabel('2026-12-03')).toBe('Dec 3, 2026');
	});
});

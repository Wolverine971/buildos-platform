// apps/web/src/routes/(public)/integrations/clients.test.ts
import { describe, expect, it } from 'vitest';
import { CONNECT_APPS } from '$lib/components/agent-setup/connect/connect-guides';
import { clientBySlug, clientForApp, clients } from './clients';

describe('connection guides', () => {
	it('opens the right guide for an old #app= link, and none without one', () => {
		expect(clientForApp('codex')?.slug).toBe('codex');
		expect(clientForApp('claude')?.slug).toBe('claude-web');
		expect(clientForApp('other')?.slug).toBe('other-apps');
		expect(clientForApp(null)).toBeUndefined();
		expect(clientForApp('')).toBeUndefined();
		expect(clientForApp('nope')).toBeUndefined();
	});
	it('has a guide page for every app in the setup picker', () => {
		for (const app of CONNECT_APPS) expect(clientForApp(app.id), app.id).toBeDefined();
	});
	it('links every picker app to a guide page that exists', () => {
		for (const app of CONNECT_APPS) {
			const slug = app.guide?.href.replace('/integrations/', '');
			expect(clientBySlug(slug), app.id).toBeDefined();
		}
	});
	it('uses unique slugs', () => {
		expect(new Set(clients.map((client) => client.slug)).size).toBe(clients.length);
	});
});

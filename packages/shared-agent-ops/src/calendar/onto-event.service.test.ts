// packages/shared-agent-ops/src/calendar/onto-event.service.test.ts
import type { Database } from '@buildos/shared-types';
import { createClient } from '@supabase/supabase-js';
import { expect, it } from 'vitest';
import { OntoEventService } from './onto-event.service';

it.each([
	{ edit: { title: 'Rescheduled' }, expected: { title: 'Rescheduled' } },
	{ edit: { recurrence: null }, expected: { recurrence: {} } },
	{ edit: { props: null }, expected: { props: {} } },
	{
		edit: { recurrence: ['RRULE:FREQ=WEEKLY'], props: { label: null }, endAt: null },
		expected: { recurrence: ['RRULE:FREQ=WEEKLY'], props: { label: null }, end_at: null }
	}
])('sends the calendar edit $edit as a partial update', async ({ edit, expected }) => {
	const patches: unknown[] = [];
	const client = createClient<Database>('http://localhost:54321', 'test-key', {
		auth: { persistSession: false, autoRefreshToken: false },
		global: {
			fetch: async (_url, init) => {
				patches.push(JSON.parse(String(init?.body)));
				return Response.json({ id: 'event-1' });
			}
		}
	});

	await OntoEventService.updateEvent(client, { id: 'event-1', ...edit });
	expect(patches).toEqual([expected]);
});

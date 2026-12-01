// apps/worker/scripts/battery-calendar-read.ts
// Run by the Cedar preflight with the production worker's Railway environment.
import { createCustomClient } from '@buildos/supabase-client';
import { HARNESS_ACCOUNT_EMAIL } from '../../../scripts/agentic/prod-battery-policy';
import { probeBatteryCalendar } from './battery-calendar-probe';
import { createWorkerAgenticChatCalendarReadPort } from '../src/workers/agentic-chat/tools/calendar-read-port';

async function main() {
	const [email, expectedDatabase] = process.argv.slice(2);
	const { PUBLIC_SUPABASE_URL: url, PRIVATE_SUPABASE_SERVICE_KEY: key } = process.env;
	if (!email || !HARNESS_ACCOUNT_EMAIL.test(email) || !url || url !== expectedDatabase || !key)
		throw new Error('Unexpected test identity or database');
	const client = createCustomClient(url, key);
	const { data, error } = await client.from('users').select('id').eq('email', email).single();
	if (error || !data) throw new Error('Test account lookup failed');

	const calendar = createWorkerAgenticChatCalendarReadPort({ client, userId: data.id });
	console.log(JSON.stringify(await probeBatteryCalendar(calendar, data.id)));
}

void main().catch(() => {
	// Provider exceptions can include request headers and calendar contents.
	process.exitCode = 1;
});

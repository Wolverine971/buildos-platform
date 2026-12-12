// apps/web/src/routes/profile/+page.ts
import type { PageLoad } from './$types';
import { resolveProfileTab, type ProfileTabId } from '$lib/components/profile/profile-tabs';

// Keep the first render server-side, but load only the selected panel. A change of
// tab reruns this universal load without repeating the server's account queries.
async function loadPanel(id: ProfileTabId) {
	switch (id) {
		case 'account':
			return {
				id,
				View: (await import('$lib/components/profile/AccountTab.svelte')).default
			} as const;
		case 'contacts':
			return {
				id,
				View: (await import('$lib/components/profile/ContactsTab.svelte')).default
			} as const;
		case 'cycles':
			return {
				id,
				View: (await import('$lib/components/profile/CyclesTab.svelte')).default
			} as const;
		case 'briefs':
			return {
				id,
				View: (await import('$lib/components/profile/BriefsTab.svelte')).default
			} as const;
		case 'calendar':
			return {
				id,
				View: (await import('$lib/components/profile/CalendarTab.svelte')).default
			} as const;
		case 'email':
			return {
				id,
				View: (await import('$lib/components/profile/EmailTab.svelte')).default
			} as const;
		case 'notifications':
			return {
				id,
				View: (await import('$lib/components/profile/NotificationsTab.svelte')).default
			} as const;
		case 'people':
			return {
				id,
				View: (await import('$lib/components/profile/PeopleAgentsTab.svelte')).default
			} as const;
		case 'data':
			return {
				id,
				View: (await import('$lib/components/profile/DataTab.svelte')).default
			} as const;
		case 'billing':
			return {
				id,
				View: (await import('$lib/components/profile/BillingTab.svelte')).default
			} as const;
	}
}

export const load: PageLoad = async ({ data, url }) => {
	const id = resolveProfileTab(url.searchParams.get('tab'), data);
	return { ...data, activeTab: id, panel: await loadPanel(id) };
};

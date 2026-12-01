// packages/shared-agent-ops/src/knowledge/instagram-export.test.ts
import { describe, expect, it } from 'vitest';
import {
	fixInstagramText,
	isInstagramExport,
	isInstagramPeopleFile,
	parseInstagramExport
} from './instagram-export';
import { planContactImport, readParsedContactPayload } from './contacts-import';

const DIR = 'connections/followers_and_following';
const follower = (handle: string) => ({
	title: '',
	media_list_data: [],
	string_list_data: [{ href: `https://www.instagram.com/${handle}`, value: handle, timestamp: 1 }]
});
const followed = (handle: string) => ({
	title: handle,
	string_list_data: [{ href: `https://www.instagram.com/_u/${handle}`, timestamp: 1 }]
});
const thread = (dir: string, ...names: string[]) => ({
	path: `your_instagram_activity/messages/inbox/${dir}/message_1.json`,
	text: JSON.stringify({
		participants: names.map((name) => ({ name })),
		messages: [{ sender_name: names[0], content: 'never read', timestamp_ms: 1 }],
		title: names[0]
	})
});

function exportFiles() {
	return [
		{
			path: `${DIR}/followers_1.json`,
			text: JSON.stringify(
				['quillonvarga', 'priya.n', 'fan_account', 'Dee.Rae'].map(follower)
			)
		},
		{
			path: `${DIR}/following.json`,
			text: JSON.stringify({
				relationships_following: [
					'quillonvarga',
					'priya.n',
					'dee.rae',
					'big_brand',
					'zedquill_'
				].map(followed)
			})
		},
		// You (DJ) are in every thread.
		thread('quillon_1', 'Quillon Varga', 'DJ Wayne'),
		thread('zed_2', 'Zed Quill', 'DJ Wayne'),
		thread('jos_3', 'JosÃ© Ortiz', 'DJ Wayne'),
		thread('gone_4', 'Instagram User', 'DJ Wayne'),
		thread('group_5', 'Quillon Varga', 'Priya N', 'DJ Wayne')
	];
}

describe('Instagram export', () => {
	it('repairs the export’s doubled UTF-8 and leaves other text alone', () => {
		expect(fixInstagramText('JosÃ©')).toBe('José');
		expect(fixInstagramText('José')).toBe('José');
		expect(fixInstagramText('Plain')).toBe('Plain');
	});

	it('opens only the files with people in them', () => {
		expect(isInstagramPeopleFile(`${DIR}/followers_1.json`)).toBe(true);
		expect(isInstagramPeopleFile(`${DIR}/following.json`)).toBe(true);
		expect(
			isInstagramPeopleFile('your_instagram_activity/messages/inbox/a_1/message_1.json')
		).toBe(true);
		expect(
			isInstagramPeopleFile('your_instagram_activity/messages/inbox/a_1/photos/x.jpg')
		).toBe(false);
		expect(isInstagramPeopleFile(`${DIR}/blocked_profiles.json`)).toBe(false);
		expect(isInstagramPeopleFile('connections/contacts/synced_contacts.json')).toBe(false);
		expect(isInstagramExport([`x/${DIR}/following.json`, 'media/a.jpg'])).toBe(true);
		expect(isInstagramExport(['Connections.csv'])).toBe(false);
	});

	it('keeps mutual follows and one-on-one DM people, named when a DM gives the name', () => {
		const parsed = parseInstagramExport(exportFiles());
		expect(parsed.format).toBe('instagram_zip');
		expect(parsed.instagram).toEqual({
			followers: 4,
			following: 5,
			mutual: 3,
			dm_people: 3,
			dm_linked: 2
		});
		const byName = new Map(parsed.contacts.map((c) => [c.name, c]));
		// A DM name spelled by one followed account takes that account.
		expect(byName.get('Quillon Varga')).toMatchObject({
			urls: [{ label: 'instagram', value: 'https://instagram.com/quillonvarga' }],
			instagram: { handle: 'quillonvarga', mutual: true, dm: true }
		});
		// zedquill_ is followed one way only, but the DM ties it to Zed Quill.
		expect(byName.get('Zed Quill')?.instagram).toEqual({
			handle: 'zedquill_',
			mutual: false,
			dm: true
		});
		// A mutual follow with no DM keeps its handle as its name.
		expect(byName.get('@priya.n')?.instagram).toEqual({
			handle: 'priya.n',
			mutual: true,
			dm: false
		});
		// A DM with no account that spells it: the name alone.
		expect(byName.get('José Ortiz')).toMatchObject({
			urls: [],
			instagram: { mutual: false, dm: true }
		});
		// Not people: one-way follows, deleted accounts, group chats, you.
		for (const name of ['@fan_account', '@big_brand', 'Instagram User', 'Priya N', 'DJ Wayne'])
			expect(byName.has(name)).toBe(false);
		expect(byName.has('@dee.rae')).toBe(true);
	});

	it('keeps distinct thread IDs and never assigns several names to a longer handle', () => {
		const files = [
			{
				path: DIR + '/following.json',
				text: JSON.stringify({
					relationships_following: ['annabellegreyhound', 'alexkim'].map(followed)
				})
			},
			thread('one', 'Owner', 'Ann Grey'),
			thread('two', 'Owner', 'Annabelle Grey'),
			thread('three', 'Owner', 'Alex Kim'),
			thread('four', 'Owner', 'Alex Kim')
		];
		const parsed = parseInstagramExport(files);
		expect(parsed.instagram.dm_linked).toBe(0);
		expect(parsed.contacts.map((c) => c.sourceId)).toEqual(['one', 'two', 'three', 'four']);
		const tied = parseInstagramExport([thread('single', 'Alex Kim', 'Owner')]);
		expect(tied.contacts).toEqual([]);
		expect(tied.skipped).toBe(1);
		expect(tied.ownerCandidates).toEqual(['Alex Kim', 'Owner']);
		expect(
			parseInstagramExport([thread('single', 'Alex Kim', 'Owner')], 'Owner').contacts.map(
				(c) => c.name
			)
		).toEqual(['Alex Kim']);
	});

	it('survives the trip to the server and saves as Instagram people with a link key', () => {
		const parsed = parseInstagramExport(exportFiles());
		const checked = readParsedContactPayload(JSON.parse(JSON.stringify(parsed)))!;
		expect(checked.format).toBe('instagram_zip');
		expect(checked.contacts.find((c) => c.name === 'Quillon Varga')?.instagram).toEqual({
			handle: 'quillonvarga',
			mutual: true,
			dm: true
		});
		const batch = planContactImport(checked.contacts, { format: 'instagram_zip' });
		const quillon = batch.entities.find((e) => e.name === 'Quillon Varga')!;
		expect(quillon.keys).toEqual([
			{ type: 'url', value: 'https://instagram.com/quillonvarga' },
			{ type: 'external', value: expect.stringMatching(/^instagram-thread:/) },
			{ type: 'external', value: expect.stringMatching(/^contact-row:instagram_zip:/) }
		]);
		expect(batch.facts).toContainEqual(
			expect.objectContaining({
				subject: 'self',
				predicate: 'knows',
				object: quillon.ref,
				qualifiers: { via: 'instagram', mutual: true, dm: true }
			})
		);
		expect(batch.facts).toContainEqual(
			expect.objectContaining({
				subject: quillon.ref,
				predicate: 'profile_url',
				qualifiers: { platform: 'instagram' }
			})
		);
	});
});

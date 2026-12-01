// apps/web/src/lib/components/knowledge/zip-entries.test.ts
import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { listZipEntries, readZipEntry } from './zip-entries';
import { readContactExport } from './read-contact-export';

/** A Blob that counts the bytes read through slice(). */
function counted(bytes: Uint8Array<ArrayBuffer>) {
	const blob = new Blob([bytes]);
	const stats = { read: 0 };
	const wrap = (b: Blob): Blob =>
		new Proxy(b, {
			get(target, prop) {
				if (prop === 'slice')
					return (start?: number, end?: number) => {
						const part = target.slice(start, end);
						stats.read += part.size;
						return part;
					};
				const value = Reflect.get(target, prop);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
	return { blob: wrap(blob), stats };
}

const DIR = 'connections/followers_and_following';
const follower = (h: string) => ({
	title: '',
	string_list_data: [{ href: `https://www.instagram.com/${h}`, value: h, timestamp: 1 }]
});

describe('zip-entries', () => {
	it('lists entries and reads stored and deflated ones by their byte range', async () => {
		const zip = zipSync({
			'a/stored.txt': [strToU8('plain text'), { level: 0 }],
			'a/deflated.txt': [strToU8('squeeze '.repeat(200)), { level: 9 }]
		});
		const entries = await listZipEntries(new Blob([zip]));
		expect(entries.map((e) => [e.name, e.method])).toEqual([
			['a/stored.txt', 0],
			['a/deflated.txt', 8]
		]);
		const decode = async (i: number) =>
			new TextDecoder().decode(await readZipEntry(new Blob([zip]), entries[i]!));
		expect(await decode(0)).toBe('plain text');
		expect(await decode(1)).toBe('squeeze '.repeat(200));
	});

	it('refuses something that is not a ZIP', async () => {
		await expect(listZipEntries(new Blob([strToU8('not a zip at all')]))).rejects.toThrow();
	});

	it('reads an Instagram export without touching its photos', async () => {
		const photo = new Uint8Array(3_000_000).map((_, i) => (i * 7919) % 251);
		const zip = zipSync({
			[`${DIR}/followers_1.json`]: strToU8(JSON.stringify([follower('quillonvarga')])),
			[`${DIR}/following.json`]: strToU8(
				JSON.stringify({
					relationships_following: [{ title: 'quillonvarga', string_list_data: [] }]
				})
			),
			'media/posts/big.jpg': [photo, { level: 0 }]
		});
		const { blob, stats } = counted(zip);
		const file = Object.assign(blob, { name: 'instagram-export.zip' }) as unknown as File;
		const parsed = await readContactExport(file);
		expect(parsed.format).toBe('instagram_zip');
		expect(parsed.contacts.map((c) => c.name)).toEqual(['@quillonvarga']);
		expect(stats.read).toBeLessThan(200_000);
	});
});

// Contact observations stay separate when their identifiers disagree. The in-memory index is
// updated for each row so a batch uses the same rules as several successive imports.
import { sha256 } from 'js-sha256';
import { isSpecificPersonName, normalizeKnowledgeName, type KnowledgeKey } from './normalize';
import { socialProfileFromUrl } from './social-profiles';

interface Person {
	id: string;
	name: string;
	keys: KnowledgeKey[];
}

const token = (key: KnowledgeKey) => `${key.type}:${key.value}`;
const isReplay = (key: KnowledgeKey) =>
	key.type === 'external' && key.value.startsWith('contact-row:');

/** Owner-scoped UUIDv8: a retry can recover an inserted observation even before keys were saved. */
export function contactObservationId(owner: string, keys: KnowledgeKey[]): string | null {
	const replay = keys.find(isReplay);
	if (!replay) return null;
	const hash = sha256(JSON.stringify([owner, replay.value]));
	return [
		hash.slice(0, 8),
		hash.slice(8, 12),
		'8' + hash.slice(13, 16),
		((parseInt(hash[16]!, 16) & 3) | 8).toString(16) + hash.slice(17, 20),
		hash.slice(20, 32)
	].join('-');
}

function exclusiveNamespace(key: KnowledgeKey): string | undefined {
	if (key.type === 'linkedin') return 'linkedin';
	if (key.type === 'url') return socialProfileFromUrl(key.value)?.platform;
	if (key.type === 'external' && key.value.startsWith('instagram-thread:'))
		return 'instagram-thread';
	return undefined;
}

function conflictingProfile(incoming: KnowledgeKey[], held: KnowledgeKey[]): boolean {
	return incoming.some((key) => {
		const namespace = exclusiveNamespace(key);
		if (!namespace) return false;
		const existing = held.filter((k) => exclusiveNamespace(k) === namespace);
		return existing.length > 0 && !existing.some((k) => k.value === key.value);
	});
}

export function planContactIdentities(
	incoming: Array<{ ref: string; name: string; keys: KnowledgeKey[] }>,
	existing: Person[],
	names: Map<string, string[]>
) {
	const people = new Map<string, Person>();
	const byKey = new Map<string, Set<string>>();
	const byName = new Map([...names].map(([name, ids]) => [name, new Set(ids)]));
	function index(person: Person) {
		people.set(person.id, person);
		for (const key of person.keys) {
			const ids = byKey.get(token(key)) ?? new Set<string>();
			ids.add(person.id);
			byKey.set(token(key), ids);
		}
	}
	for (const p of existing) index(p);
	const result: Array<{ ref: string; target: string; questions: string[]; reason: string }> = [];
	for (const row of incoming) {
		const name = normalizeKnowledgeName(row.name);
		const ids = new Set<string>();
		const corroborated = new Set<string>();
		let replay: string | undefined;
		for (const key of row.keys) {
			for (const id of byKey.get(token(key)) ?? []) {
				ids.add(id);
				if (isReplay(key)) replay = id;
				const weak = key.type === 'email' || key.type === 'phone';
				if (
					!weak ||
					(isSpecificPersonName(name) &&
						normalizeKnowledgeName(people.get(id)!.name) === name)
				)
					corroborated.add(id);
			}
		}
		let target = replay;
		const [only] = ids;
		if (
			!target &&
			only &&
			ids.size === 1 &&
			corroborated.has(only) &&
			!conflictingProfile(row.keys, people.get(only)!.keys)
		)
			target = only;
		const questions = target
			? [...ids].filter((id) => id !== target)
			: [...new Set([...ids, ...(byName.get(name) ?? [])])];
		const reason = ids.size
			? 'Contact identifiers need review'
			: 'Same name without a shared identifier';
		if (!target) target = 'new:' + row.ref;
		const prior = people.get(target);
		// A disputed key stays with its recorded owner. The separate observation can still be
		// found by its replay key, and its source facts retain every supplied value.
		const available = row.keys.filter(
			(k) =>
				k.type === 'email' ||
				k.type === 'phone' ||
				!byKey.has(token(k)) ||
				byKey.get(token(k))!.has(target)
		);
		index({
			id: target,
			name: prior?.name ?? row.name,
			keys: [
				...new Map(
					[...(prior?.keys ?? []), ...available].map((k) => [token(k), k])
				).values()
			]
		});
		const nameIds = byName.get(name) ?? new Set<string>();
		nameIds.add(target);
		byName.set(name, nameIds);
		result.push({ ref: row.ref, target, questions, reason });
	}
	return result;
}

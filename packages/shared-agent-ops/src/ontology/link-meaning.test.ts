// packages/shared-agent-ops/src/ontology/link-meaning.test.ts
import { describe, expect, it } from 'vitest';
import { homeParentOf, interpretLink, isHomeLink } from './link-meaning';

const e = (src_kind: string, rel: string, dst_kind: string) => ({
	src_kind,
	src_id: `${src_kind}-1`,
	rel,
	dst_kind,
	dst_id: `${dst_kind}-2`
});

describe('interpretLink', () => {
	it.each([
		['goal', 'has_milestone', 'milestone'],
		['goal', 'has', 'milestone'],
		['plan', 'has_task', 'task'],
		['plan', 'contains', 'task'],
		['plan', 'has', 'task'],
		['milestone', 'has_task', 'task'],
		['milestone', 'has_plan', 'plan'],
		['goal', 'has_plan', 'plan'],
		['task', 'has_event', 'event']
	])('%s %s %s is a home link (parent first)', (src, rel, dst) => {
		const link = interpretLink(e(src, rel, dst));
		expect(link).toMatchObject({ meaning: 'home', parent: { kind: src }, child: { kind: dst } });
	});

	it('reads old child-to-parent names the right way round', () => {
		expect(interpretLink(e('task', 'belongs_to_plan', 'plan'))).toMatchObject({
			meaning: 'home',
			parent: { kind: 'plan' },
			child: { kind: 'task' }
		});
	});

	it('a home name between kinds that cannot hold each other is not a home', () => {
		expect(interpretLink(e('task', 'has_task', 'goal')).meaning).toBe('other');
	});

	it.each([
		['task', 'supports_goal', 'goal'],
		['plan', 'supports', 'goal'],
		['goal', 'achieved_by', 'task']
	])('%s %s %s supports a goal', (src, rel, dst) => {
		expect(interpretLink(e(src, rel, dst))).toMatchObject({
			meaning: 'supports_goal',
			goal: { kind: 'goal' }
		});
	});

	it.each([
		['task', 'targets_milestone', 'milestone'],
		['task', 'contributes_to', 'milestone'],
		['plan', 'implements', 'milestone'],
		['plan', 'led_to', 'milestone']
	])('%s %s %s aims at a milestone', (src, rel, dst) => {
		expect(interpretLink(e(src, rel, dst)).meaning).toBe('aims_at_milestone');
	});

	it.each([
		['task', 'references', 'document'],
		['task', 'task_has_document', 'document'],
		['document', 'references', 'task'],
		['milestone', 'has', 'document'],
		['document', 'documents', 'milestone']
	])('%s %s %s uses a document', (src, rel, dst) => {
		expect(interpretLink(e(src, rel, dst))).toMatchObject({
			meaning: 'uses_document',
			document: { kind: 'document' }
		});
	});

	it('orders sequences: precedes/enabled run forward, depends_on runs backward', () => {
		expect(interpretLink(e('milestone', 'precedes', 'milestone'))).toMatchObject({
			meaning: 'comes_before',
			from: { id: 'milestone-1' },
			to: { id: 'milestone-2' }
		});
		expect(interpretLink(e('milestone', 'led_to', 'milestone')).meaning).toBe('comes_before');
		expect(interpretLink(e('task', 'depends_on', 'task'))).toMatchObject({
			meaning: 'comes_before',
			from: { id: 'task-2' },
			to: { id: 'task-1' }
		});
	});

	it('everything else is other', () => {
		expect(interpretLink(e('risk', 'related_to', 'milestone')).meaning).toBe('other');
		expect(interpretLink(e('document', 'has_part', 'document')).meaning).toBe('other');
	});
});

describe('isHomeLink / homeParentOf', () => {
	it('finds the parent only for the child end', () => {
		const edge = e('plan', 'contains', 'task');
		expect(isHomeLink(edge)).toBe(true);
		expect(homeParentOf(edge, { kind: 'task', id: 'task-2' })).toEqual({
			kind: 'plan',
			id: 'plan-1'
		});
		expect(homeParentOf(edge, { kind: 'plan', id: 'plan-1' })).toBeNull();
	});
});

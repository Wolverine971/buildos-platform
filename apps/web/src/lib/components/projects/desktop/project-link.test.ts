// apps/web/src/lib/components/projects/desktop/project-link.test.ts
import { describe, expect, it } from 'vitest';
import { projectLinkTarget } from './project-link';

const P = '11111111-1111-4111-8111-111111111111';
const I = '22222222-2222-4222-8222-222222222222';
const Q = '33333333-3333-4333-8333-333333333333';
const at = (path: string) => projectLinkTarget(new URL(`https://buildos.test${path}`));

describe('old project links open in the card', () => {
	it('reads docs and tasks into the reader', () => {
		expect(at(`/projects/${P}/documents/${I}`)).toMatchObject({
			projectId: P,
			item: { kind: 'document', id: I }
		});
		expect(at(`/projects/${P}/tasks/${I}`)?.item).toEqual({ kind: 'task', id: I });
		expect(at(`/projects/${P}?doc=${I}&openPublish=true`)).toMatchObject({
			item: { kind: 'document', id: I }
		});
		expect(at(`/projects/${P}?entity=goal&entity_id=${I}`)?.item).toEqual({
			kind: 'goal',
			id: I
		});
	});

	it('opens Organize ("Move to…") and a consolidation run as tools', () => {
		const organize = at(`/projects/${P}/organize?task=${I}&with=${Q}`);
		expect(organize?.item).toBeNull();
		expect(Object.fromEntries(organize!.arrival)).toEqual({
			tool: 'organize',
			with: Q,
			ref: `task:${I}`
		});
		expect(Object.fromEntries(at(`/projects/${P}/consolidate/${I}`)!.arrival)).toEqual({
			tool: 'consolidate',
			run: I
		});
	});

	it('keeps a project link’s tab and editor extras', () => {
		const target = at(`/projects/${P}?view=work&entity=risk&entity_id=${I}`);
		expect(target?.item).toBeNull();
		expect(target?.arrival.get('view')).toBe('work');
		expect(target?.arrival.get('entity')).toBe('risk');
	});

	it('opens an old plan or milestone link in the reader', () => {
		expect(at(`/projects/${P}?entity=plan&entity_id=${I}`)?.item).toEqual({
			kind: 'plan',
			id: I
		});
		expect(at(`/projects/${P}?entity=milestone&entity_id=${I}`)?.item).toEqual({
			kind: 'milestone',
			id: I
		});
	});

	it('leaves every other link alone', () => {
		expect(at('/projects')).toBeNull();
		expect(at(`/projects/not-a-uuid/documents/${I}`)).toBeNull();
		expect(at(`/projects/${P}/documents/${I}/extra`)).toBeNull();
		expect(at(`/projects/${P}/calendar`)).toBeNull();
		expect(at(`/today`)).toBeNull();
	});
});

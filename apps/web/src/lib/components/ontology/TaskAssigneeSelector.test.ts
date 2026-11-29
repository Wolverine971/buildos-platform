// apps/web/src/lib/components/ontology/TaskAssigneeSelector.test.ts
// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, expect, it } from 'vitest';
import TaskAssigneeSelector from './TaskAssigneeSelector.svelte';

afterEach(cleanup);

it('keeps the same remove button with its assignee across reordering, insertion and deletion', async () => {
	const props = {
		projectId: '',
		selectedActorIds: ['alex', 'blair'],
		fallbackAssignees: [
			{ actor_id: 'alex', name: 'Alex' },
			{ actor_id: 'blair', name: 'Blair' },
			{ actor_id: 'casey', name: 'Casey' }
		]
	};
	const { rerender } = render(TaskAssigneeSelector, { props });
	const alex = screen.getByTitle('Remove Alex');
	const blair = screen.getByTitle('Remove Blair');

	await rerender({ ...props, selectedActorIds: ['blair', 'casey', 'alex'] });
	expect(screen.getByTitle('Remove Blair')).toBe(blair);
	expect(screen.getByTitle('Remove Alex')).toBe(alex);

	await rerender({ ...props, selectedActorIds: ['casey', 'alex'] });
	expect(screen.queryByTitle('Remove Blair')).toBeNull();
	expect(screen.getByTitle('Remove Alex')).toBe(alex);
});

// apps/web/src/lib/components/layout/reader-chat-context.ts
import { createContext, onMount } from 'svelte';
import type { ReaderItem } from '$lib/components/projects/desktop/reader-model';

// The reader and Workspace can change selection without reloading the route.
export type ReaderChatContext = {
	readProject?: () => { id: string; name: string } | null;
	readItem?: () => {
		item: ReaderItem;
		itemTitle: string;
		projectId: string;
		projectName: string;
	};
};
export const [getReaderChatContext, setReaderChatContext, hasReaderChatContext] =
	createContext<ReaderChatContext>();

export function registerWorkspaceChatProject(
	readProject: NonNullable<ReaderChatContext['readProject']>
) {
	if (!hasReaderChatContext()) return;
	const context = getReaderChatContext();
	onMount(() => {
		context.readProject = readProject;
		return () => {
			if (context.readProject === readProject) delete context.readProject;
		};
	});
}

<!-- apps/web/src/lib/components/ontology/EntityRemoveConfirm.svelte -->
<!--
	The one "are you sure?" for archiving or deleting a task, doc, goal, plan, milestone or risk.
	It names the item, says what happens, and lists what it is connected to (the same ladder as
	the Connected list: goal › milestone › plan › task, then risks and documents apart), so a
	goal with plans and tasks under it is never removed blind. Connected items are kept. The links
	themselves stay in the database (a restore brings them back) and every reader skips them.
-->
<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import ConfirmationModal from '$lib/components/ui/ConfirmationModal.svelte';
	import { fetchLinkedEntities } from './linked-entities/linked-entities.service';
	import {
		ENTITY_SECTIONS,
		getEntityDisplayName,
		type EntityKind,
		type LinkedEntitiesResult,
		type LinkedEntity
	} from './linked-entities/linked-entities.types';
	import { ENTITY_KIND_ICONS } from './linked-entities/linked-entities-icons';
	import { CalendarDays, Repeat } from '$lib/icons/lucide';

	type RemoveKind = 'task' | 'document' | 'goal' | 'plan' | 'milestone' | 'risk';

	let {
		kind,
		id,
		projectId,
		name,
		action,
		loading = false,
		undoable = false,
		extra,
		onconfirm,
		oncancel
	}: {
		kind: RemoveKind;
		id: string;
		projectId: string;
		name: string;
		/** What the button does: "Archive" keeps it restorable, "Delete" removes it. */
		action: 'Archive' | 'Delete';
		loading?: boolean;
		/** The caller shows an Undo toast afterwards. */
		undoable?: boolean;
		/** A choice only this kind has (a task's calendar events), under what happens. */
		extra?: Snippet;
		/** Calendar choices per event id, for a task with calendar events. */
		onconfirm: (result: { calendarEvents?: Record<string, 'delete' | 'keep'> }) => void;
		oncancel: () => void;
	} = $props();

	const WORD: Record<RemoveKind, string> = {
		task: 'task',
		document: 'doc',
		goal: 'goal',
		plan: 'plan',
		milestone: 'milestone',
		risk: 'risk'
	};
	const word = $derived(WORD[kind]);

	// Read the same way as the Connected list.
	const ORDER: EntityKind[] = [
		'goal',
		'milestone',
		'plan',
		'task',
		'risk',
		'document',
		'requirement',
		'event'
	];
	const LADDER = new Set<EntityKind>(['goal', 'milestone', 'plan', 'task']);
	const SHOWN = 8;

	let linked = $state<LinkedEntitiesResult | null>(null);
	let loadFailed = $state(false);

	// A task's calendar events: whoever created an event owns it. Yours can come off everyone's
	// calendar; someone else's can only come off yours. See task-calendar-removal.ts.
	type CalendarEvent = {
		id: string;
		title: string;
		start_at: string;
		all_day: boolean;
		recurring: boolean;
		created_by_you: boolean;
		creator_name: string | null;
		on_your_calendar: boolean;
		your_calendar_name: string | null;
		your_calendar_read_only: boolean;
		teammate_copies: number;
		is_past: boolean;
		default_action: 'delete' | 'keep';
	};
	let calendarEvents = $state<CalendarEvent[] | null>(null);
	let calendarFailed = $state(false);
	let choices = $state<Record<string, 'delete' | 'keep'>>({});

	$effect(() => {
		if (kind !== 'task') return;
		const taskId = id;
		const controller = new AbortController();
		untrack(() => {
			calendarEvents = null;
			calendarFailed = false;
			choices = {};
		});
		fetch(`/api/onto/tasks/${taskId}/calendar-events`, { signal: controller.signal })
			.then(async (response) => {
				const body = await response.json().catch(() => null);
				if (!response.ok || !body?.success) throw new Error('load failed');
				const events = (body.data?.events ?? []) as CalendarEvent[];
				choices = Object.fromEntries(
					events.map((event) => [event.id, event.default_action])
				);
				calendarEvents = events;
			})
			.catch(() => {
				if (!controller.signal.aborted) calendarFailed = true;
			});
		return () => controller.abort();
	});

	const canRemove = (event: CalendarEvent) =>
		event.created_by_you || (event.on_your_calendar && !event.your_calendar_read_only);
	function eventWhen(event: CalendarEvent): string {
		const date = new Date(event.start_at);
		if (Number.isNaN(date.getTime())) return '';
		return event.all_day
			? date.toLocaleDateString(undefined, {
					weekday: 'short',
					month: 'short',
					day: 'numeric'
				})
			: date.toLocaleString(undefined, {
					weekday: 'short',
					month: 'short',
					day: 'numeric',
					hour: 'numeric',
					minute: '2-digit'
				});
	}
	function eventNote(event: CalendarEvent): string {
		if (!event.created_by_you) {
			const who = event.creator_name || 'Someone else';
			if (event.your_calendar_read_only)
				return `${who} created this. It's on a calendar you can only view, so it stays.`;
			if (!event.on_your_calendar) return `${who} created this. It's not on your calendar.`;
			return `${who} created this. It stays on their calendar and the team's.`;
		}
		const others = event.teammate_copies;
		return others > 0
			? `You created this. It's on your calendar and ${others} teammate${others === 1 ? "'s" : "s'"}.`
			: "You created this. It's on your calendar.";
	}
	function confirm() {
		onconfirm(
			kind === 'task' && calendarEvents?.length ? { calendarEvents: { ...choices } } : {}
		);
	}

	$effect(() => {
		const source = { kind, id, projectId };
		const controller = new AbortController();
		untrack(() => {
			linked = null;
			loadFailed = false;
		});
		fetchLinkedEntities(source.id, source.kind, source.projectId, {
			signal: controller.signal
		})
			.then((result) => (linked = result?.linkedEntities ?? ({} as LinkedEntitiesResult)))
			.catch(() => {
				if (!controller.signal.aborted) loadFailed = true;
			});
		return () => controller.abort();
	});

	const BUCKET: Record<EntityKind, keyof LinkedEntitiesResult> = {
		task: 'tasks',
		plan: 'plans',
		goal: 'goals',
		milestone: 'milestones',
		document: 'documents',
		risk: 'risks',
		event: 'events',
		requirement: 'requirements'
	};

	const rows = $derived.by(() => {
		if (!linked) return [];
		const out: Array<{
			kind: EntityKind;
			entity: LinkedEntity;
			depth: number;
			apart: boolean;
		}> = [];
		let step = 0;
		for (const entry of ORDER) {
			const list = linked[BUCKET[entry]] ?? [];
			if (!list.length) continue;
			const onLadder = LADDER.has(entry);
			for (const entity of list)
				out.push({ kind: entry, entity, depth: onLadder ? step : 0, apart: !onLadder });
			if (onLadder) step += 1;
		}
		return out;
	});
	const counts = $derived.by(() => {
		const tally = new Map<EntityKind, number>();
		for (const row of rows) tally.set(row.kind, (tally.get(row.kind) ?? 0) + 1);
		return ENTITY_SECTIONS.filter((section) => tally.has(section.kind)).map((section) => {
			const count = tally.get(section.kind) ?? 0;
			return `${count} ${(count === 1 ? section.label : section.labelPlural).toLowerCase()}`;
		});
	});
	const sectionFor = (entry: EntityKind) =>
		ENTITY_SECTIONS.find((section) => section.kind === entry);

	const outcome = $derived.by(() => {
		const back = undoable ? ' You can undo it for a few seconds after.' : '';
		if (action === 'Archive' && kind === 'document')
			return `The doc leaves your lists and search. Docs filed under it move up a level.${back}`;
		if (action === 'Archive') {
			// With Google events, the section below says what happens on calendars.
			const places =
				kind === 'task' && !calendarEvents?.length
					? 'lists, search and calendar'
					: 'lists and search';
			const restore =
				kind === 'risk'
					? ''
					: ' To bring it back, open Archived at the end of the project’s Structure tab.';
			return `The ${word} leaves your ${places}. It's kept, not erased.${restore}${back}`;
		}
		return `The ${word} is removed from the project and erased for good after 30 days.${back}`;
	});
</script>

<ConfirmationModal
	isOpen={true}
	title="{action} this {word}?"
	confirmText="{action} {word}"
	confirmVariant="danger"
	{loading}
	loadingText={action === 'Archive' ? 'Archiving…' : 'Deleting…'}
	icon="danger"
	onconfirm={confirm}
	{oncancel}
>
	{#snippet content()}
		<div class="grid gap-3 text-sm">
			<p class="font-medium text-foreground break-words">“{name || 'Untitled'}”</p>
			<p class="text-muted-foreground leading-relaxed">{outcome}</p>
			{@render extra?.()}
			{#if kind === 'task' && (calendarFailed || (calendarEvents && calendarEvents.length > 0))}
				<div class="rounded-lg border border-border bg-muted/30 text-left">
					<p
						class="flex items-center gap-1.5 border-b border-border/60 px-3 py-2 text-xs font-medium text-foreground"
					>
						<CalendarDays class="h-3.5 w-3.5" aria-hidden="true" /> Google Calendar
					</p>
					{#if calendarFailed}
						<p class="px-3 py-2 text-xs text-muted-foreground">
							Couldn't check its calendar events. Events still to come that you
							created will be removed; past ones stay.
						</p>
					{:else if calendarEvents}
						<ul class="grid gap-2 p-2" aria-label="Calendar events for this task">
							{#each calendarEvents as event (event.id)}
								<li class="grid gap-1.5 rounded-md px-1.5 py-1">
									<p class="flex min-w-0 items-center gap-1.5 text-foreground">
										<span class="truncate font-medium">{event.title}</span>
										{#if event.recurring}
											<Repeat
												class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
												aria-label="Repeats"
											/>
										{/if}
									</p>
									<p class="text-xs text-muted-foreground">
										{eventWhen(event)}{event.your_calendar_name
											? ` · ${event.your_calendar_name}`
											: ''}{event.is_past ? ' · past' : ''}
									</p>
									<p class="text-xs text-muted-foreground">{eventNote(event)}</p>
									<div
										class="inline-flex w-full rounded-lg border border-border bg-background p-0.5"
										role="radiogroup"
										aria-label="What happens to “{event.title}”"
									>
										{#each ['delete', 'keep'] as const as option (option)}
											{@const label =
												option === 'keep'
													? event.created_by_you
														? 'Keep, just unlink'
														: 'Keep'
													: event.created_by_you
														? event.recurring
															? 'Delete every repeat for everyone'
															: 'Delete for everyone'
														: 'Remove from mine'}
											<button
												type="button"
												role="radio"
												aria-checked={choices[event.id] === option}
												disabled={option === 'delete' && !canRemove(event)}
												class="min-h-9 flex-1 rounded-md px-2 text-xs font-medium transition-colors disabled:opacity-40 {choices[
													event.id
												] === option
													? option === 'delete'
														? 'bg-destructive/10 text-destructive'
														: 'bg-muted text-foreground'
													: 'text-muted-foreground hover:text-foreground'}"
												onclick={() => (choices[event.id] = option)}
											>
												{label}
											</button>
										{/each}
									</div>
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			{/if}

			<div class="rounded-lg border border-border bg-muted/30 text-left">
				<p class="border-b border-border/60 px-3 py-2 text-xs text-muted-foreground">
					{#if loadFailed}
						Couldn't load what it's connected to.
					{:else if !linked}
						Checking what it's connected to…
					{:else if rows.length === 0}
						{calendarEvents?.length
							? 'Not connected to anything else in the project.'
							: 'Not connected to anything.'}
					{:else}
						Connected to {counts.join(', ')}. These stay; they just stop showing this
						{word}.
					{/if}
				</p>
				{#if rows.length > 0}
					<ul class="grid gap-0.5 p-1.5" aria-label="Connected to this {word}">
						{#each rows.slice(0, SHOWN) as row, index (row.entity.id + row.kind)}
							{@const section = sectionFor(row.kind)}
							{@const Icon = ENTITY_KIND_ICONS[row.kind]}
							<li
								class="flex items-center gap-2 py-1.5 pr-2 text-foreground {row.apart &&
								index > 0 &&
								!rows[index - 1]?.apart
									? 'mt-1 border-t border-border/60 pt-2'
									: ''}"
								style:padding-left="{8 + row.depth * 16}px"
							>
								<Icon class="h-4 w-4 shrink-0 {section?.iconColor ?? ''}" />
								<span class="min-w-0 flex-1 truncate"
									>{getEntityDisplayName(row.entity)}</span
								>
								<span class="shrink-0 text-xs text-muted-foreground"
									>{section?.label ?? row.kind}</span
								>
							</li>
						{/each}
					</ul>
					{#if rows.length > SHOWN}
						<p class="px-3 pb-2 text-xs text-muted-foreground">
							and {rows.length - SHOWN} more
						</p>
					{/if}
				{/if}
			</div>
		</div>
	{/snippet}
</ConfirmationModal>

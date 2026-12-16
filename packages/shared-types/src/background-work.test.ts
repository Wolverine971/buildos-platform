// packages/shared-types/src/background-work.test.ts
import { describe, expect, it } from 'vitest';
import { Constants } from './database.types';
import {
	BACKGROUND_WORK,
	RETIRED_JOB_TYPES,
	backgroundWorkByKey,
	backgroundWorkDid,
	backgroundWorkRunsOn,
	backgroundWorkForJobType,
	projectIdFromJobMetadata
} from './background-work';

const JOB_TYPES: readonly string[] = Constants.public.Enums.queue_type;

describe('background work catalog', () => {
	it('classifies every queue job type, or lists it as retired', () => {
		const unclassified = JOB_TYPES.filter(
			(jobType) => !backgroundWorkForJobType(jobType) && !RETIRED_JOB_TYPES.includes(jobType)
		);
		// A new job type must be given a weight, triggers, a purpose and a visibility
		// in BACKGROUND_WORK before it ships.
		expect(unclassified).toEqual([]);
	});

	it('never lists a job type twice or as both live and retired', () => {
		const seen = new Map<string, string>();
		for (const kind of BACKGROUND_WORK) {
			for (const jobType of kind.jobTypes) {
				expect(seen.get(jobType), `${jobType} is in two kinds`).toBeUndefined();
				seen.set(jobType, kind.key);
				expect(RETIRED_JOB_TYPES).not.toContain(jobType);
			}
		}
	});

	it('only names job types the database knows', () => {
		const known = new Set(JOB_TYPES);
		const unknown = [
			...BACKGROUND_WORK.flatMap((kind) => kind.jobTypes),
			...RETIRED_JOB_TYPES
		].filter((jobType) => !known.has(jobType));
		expect(unknown).toEqual([]);
	});

	it('gives every kind a unique key, at least one trigger and plain lines', () => {
		const keys = BACKGROUND_WORK.map((kind) => kind.key);
		expect(new Set(keys).size).toBe(keys.length);
		for (const kind of BACKGROUND_WORK) {
			expect(kind.triggers.length, kind.key).toBeGreaterThan(0);
			for (const line of [kind.name, kind.doing, kind.did]) {
				expect(line.trim().length, kind.key).toBeGreaterThan(0);
				expect(line, kind.key).not.toMatch(/—/);
			}
		}
	});

	it('keeps plumbing hidden and gives project work a way to find its project', () => {
		for (const kind of BACKGROUND_WORK) {
			if (kind.weight === 'plumbing') expect(kind.visibility, kind.key).toBe('hidden');
			if (kind.scope === 'project') expect(kind.project.from, kind.key).not.toBe('none');
			if (kind.scope === 'person') expect(kind.project.from, kind.key).toBe('none');
		}
	});

	it('reads the project id from whichever metadata key a job uses', () => {
		const review = backgroundWorkForJobType('extract_task_entities')!;
		expect(projectIdFromJobMetadata(review, { projectId: 'p-1' })).toBe('p-1');
		expect(projectIdFromJobMetadata(review, { project_id: 'p-2' })).toBe('p-2');
		expect(projectIdFromJobMetadata(review, { other: 'x' })).toBeNull();
		expect(projectIdFromJobMetadata(review, null)).toBeNull();
		const homes = backgroundWorkForJobType('workspace_suggest')!;
		expect(projectIdFromJobMetadata(homes, { workspaceProjectId: 'w-1' })).toBe('w-1');
		// Kinds that find their project another way never guess from metadata.
		const memory = backgroundWorkForJobType('capture_chat_checkpoint')!;
		expect(projectIdFromJobMetadata(memory, { projectId: 'p-1' })).toBeNull();
	});

	it('folds repeats into one "just happened" line', () => {
		const tasks = backgroundWorkForJobType('extract_task_entities')!;
		expect(backgroundWorkDid(tasks, 1)).toBe('Read a task for people, dates and links');
		expect(backgroundWorkDid(tasks, 3)).toBe('Read 3 tasks for people, dates and links');
		const emoji = backgroundWorkForJobType('pick_project_emoji')!;
		expect(backgroundWorkDid(emoji, 4)).toBe('Picked the tile emoji');
	});

	it('keeps the saved-text label private to the person whose chat it is', () => {
		const label = backgroundWorkForJobType('label_chat_saved_text')!;
		expect(label).toMatchObject({
			weight: 'helper',
			usesAi: true,
			scope: 'person',
			visibility: 'hidden',
			project: { from: 'none' }
		});
		expect(projectIdFromJobMetadata(label, { sessionId: 's-1', projectId: 'p-1' })).toBeNull();
	});

	it('starts background agents on a schedule or as a check-back, and knows where work runs', () => {
		const agent = backgroundWorkForJobType('agent_run')!;
		expect(agent.triggers).toEqual(expect.arrayContaining(['schedule', 'check_later']));
		expect(backgroundWorkRunsOn(agent)).toBe('buildos');
		expect(backgroundWorkRunsOn(backgroundWorkByKey('outside_agent')!)).toBe('outside');
	});
});

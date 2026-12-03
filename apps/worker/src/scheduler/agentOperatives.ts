// apps/worker/src/scheduler/agentOperatives.ts
import { randomUUID } from 'node:crypto';
import { addMinutes } from 'date-fns';

import type { AgentOperativeRowShape, Json } from '@buildos/shared-types';
import { validateAgentRunMetadata } from '@buildos/shared-types';

import { queue } from '../lib/queue';
import { supabase } from '../lib/supabase';
import { checkOperativeProjectAccess } from './operativeProjectAccess';
import { calculateNextOperativeRunTime } from './operativeScheduleTime';

export { calculateNextOperativeRunTime };

type AgentOperativeRow = AgentOperativeRowShape;

// A worker that crashes between locking an Operative and clearing the lock
// leaves schedule_locked_at set forever, permanently excluding it from the
// due-scan. Treat locks older than this as abandoned and reclaimable.
export const STALE_OPERATIVE_LOCK_MS = 15 * 60 * 1000;

export function isOperativeScheduleLockClaimable(
	scheduleLockedAt: string | null,
	now: Date = new Date(),
	staleLockMs: number = STALE_OPERATIVE_LOCK_MS
): boolean {
	if (!scheduleLockedAt) return true;
	const lockedAtMs = new Date(scheduleLockedAt).getTime();
	if (!Number.isFinite(lockedAtMs)) return true;
	return now.getTime() - lockedAtMs >= staleLockMs;
}

async function deferOperativeSchedule(
	operativeId: string,
	message: string,
	retryAt: Date = addMinutes(new Date(), 15)
) {
	await supabase
		.from('agent_operatives')
		.update({
			next_run_at: retryAt.toISOString(),
			schedule_locked_at: null,
			schedule_error: message
		})
		.eq('id', operativeId);
}

async function disableOperativeSchedule(operativeId: string, message: string) {
	const { error } = await supabase
		.from('agent_operatives')
		.update({
			schedule_enabled: false,
			next_run_at: null,
			schedule_locked_at: null,
			schedule_error: message
		})
		.eq('id', operativeId);
	if (error) {
		console.error(`🧭 Failed to disable Operative ${operativeId}: ${error.message}`);
	}
}

/**
 * Spend cap for a scheduled run of a saved agent that has none of its own. Matches
 * DEFAULT_STANDARD_AGENT_RUN_COST_USD in apps/web/src/lib/server/agent-runs/dispatch.ts.
 */
export const DEFAULT_SCHEDULED_AGENT_RUN_COST_USD = 0.5;

/** A one-time job ("check back Friday") runs once, then its schedule turns off. */
export function isOneTimeOperative(operative: Pick<AgentOperativeRow, 'schedule_frequency'>) {
	return operative.schedule_frequency === 'once';
}

async function enqueueScheduledOperativeRun(
	operative: AgentOperativeRow,
	scheduledFor: Date,
	nextRunAt: Date | null
): Promise<{ runId?: string; error?: string }> {
	const savedBudgets =
		operative.budgets &&
		typeof operative.budgets === 'object' &&
		!Array.isArray(operative.budgets)
			? (operative.budgets as Record<string, Json | undefined>)
			: {};
	// A saved agent stores no spend cap, and the run worker refuses to make a model
	// call without one, so every scheduled run failed at its first step.
	const budgets: Record<string, Json | undefined> =
		savedBudgets.max_cost_usd === undefined
			? { ...savedBudgets, max_cost_usd: DEFAULT_SCHEDULED_AGENT_RUN_COST_USD }
			: savedBudgets;
	const metadata = {
		run_id: randomUUID(),
		trigger: 'scheduled' as const,
		context_type: operative.context_type,
		project_id: operative.project_id,
		scope_mode: operative.scope_mode,
		allowed_ops: operative.allowed_ops,
		review_required: operative.review_required,
		budgets
	};
	// Validate before inserting: an invalid Operative would otherwise leave a
	// failed Agent Run row behind on every retry.
	try {
		validateAgentRunMetadata(metadata);
	} catch (error) {
		return { error: error instanceof Error ? error.message : 'invalid run metadata' };
	}

	const { data: run, error: runError } = await supabase
		.from('agent_runs')
		.insert({
			id: metadata.run_id,
			user_id: operative.user_id,
			trigger: 'scheduled',
			operative_id: operative.id,
			label: operative.label,
			goal: operative.goal,
			instructions: operative.instructions,
			expected_output: operative.expected_output,
			context_type: operative.context_type,
			project_id: operative.project_id,
			scope_mode: operative.scope_mode,
			allowed_ops: operative.allowed_ops,
			review_required: operative.review_required,
			status: 'queued',
			budgets,
			// A job set up in chat reports each run back into that chat
			// (agentRunJournal posts the result to parent_session_id).
			parent_session_id: operative.source_session_id ?? null
		})
		.select('id')
		.single();

	if (runError || !run?.id) return { error: runError?.message ?? 'failed to create run' };

	const jobMetadata = { ...metadata, run_id: run.id };
	try {
		await queue.add(
			'agent_run',
			operative.user_id,
			jobMetadata as Record<string, Json | undefined>,
			{
				priority: 8,
				scheduledFor,
				dedupKey: `agent-operative:${operative.id}:${scheduledFor.toISOString()}`
			}
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : 'failed to queue run';
		await supabase
			.from('agent_runs')
			.update({ status: 'failed', error: `queue_error: ${message}` })
			.eq('id', run.id);
		return { error: message };
	}

	const { error: scheduleError } = await supabase
		.from('agent_operatives')
		.update({
			last_run_at: scheduledFor.toISOString(),
			last_run_id: run.id,
			// A one-time job is done once its run is queued.
			...(nextRunAt
				? { next_run_at: nextRunAt.toISOString() }
				: { next_run_at: null, schedule_enabled: false }),
			schedule_locked_at: null,
			schedule_error: null
		})
		.eq('id', operative.id);
	if (scheduleError) {
		// The run is already queued, so reporting failure (which defers and
		// retries this slot) would schedule it twice. Surface it loudly instead.
		console.error(
			`🧭 Queued Agent Run ${run.id} but failed to advance Operative ${operative.id}: ${scheduleError.message}`
		);
	}

	return { runId: run.id };
}

export async function checkAndScheduleAgentOperatives(now: Date = new Date()): Promise<void> {
	const dueThrough = addMinutes(now, 5);
	const staleLockThreshold = new Date(now.getTime() - STALE_OPERATIVE_LOCK_MS);
	const { data: operatives, error } = await supabase
		.from('agent_operatives')
		.select('*')
		.eq('schedule_enabled', true)
		.or(`schedule_locked_at.is.null,schedule_locked_at.lt.${staleLockThreshold.toISOString()}`)
		.not('next_run_at', 'is', null)
		.lte('next_run_at', dueThrough.toISOString())
		.order('next_run_at', { ascending: true })
		.limit(25);

	if (error) {
		console.error('🧭 Failed to fetch scheduled Operatives:', error);
		return;
	}
	if (!operatives?.length) return;

	console.log(`🧭 Found ${operatives.length} scheduled Operative(s) due soon`);

	for (const candidate of operatives as AgentOperativeRow[]) {
		if (!candidate.next_run_at) {
			console.warn(`🧭 Skipping Operative ${candidate.id} because next_run_at is missing`);
			continue;
		}
		const scheduledFor = new Date(candidate.next_run_at);
		const oneTime = isOneTimeOperative(candidate);
		const nextRunAt = oneTime
			? null
			: calculateNextOperativeRunTime(
					candidate,
					new Date(Math.max(scheduledFor.getTime(), now.getTime()) + 1000)
				);
		if (!oneTime && !nextRunAt) {
			await deferOperativeSchedule(candidate.id, 'Could not calculate next run time');
			continue;
		}

		// Match on the schedule_locked_at value we just observed (null or a stale
		// timestamp) so two scheduler replicas can't both win the claim.
		const observedLockedAt = candidate.schedule_locked_at;
		let lockUpdate = supabase
			.from('agent_operatives')
			.update({ schedule_locked_at: now.toISOString(), schedule_error: null })
			.eq('id', candidate.id)
			.eq('next_run_at', candidate.next_run_at);
		lockUpdate = observedLockedAt
			? lockUpdate.eq('schedule_locked_at', observedLockedAt)
			: lockUpdate.is('schedule_locked_at', null);

		const { data: locked, error: lockError } = await lockUpdate.select('*').maybeSingle();
		if (lockError) {
			console.error(`🧭 Failed to lock Operative ${candidate.id}:`, lockError);
			continue;
		}
		if (!locked) continue;

		if (observedLockedAt) {
			console.warn(
				`🧭 Reclaimed stale schedule lock for Operative ${candidate.id} (was locked at ${observedLockedAt})`
			);
		}

		const access = await checkOperativeProjectAccess(locked as AgentOperativeRow);
		if (!access.ok) {
			if (access.revoked) {
				await disableOperativeSchedule(candidate.id, access.message);
				console.warn(`🧭 Disabled Operative ${candidate.id}: ${access.message}`);
			} else {
				await deferOperativeSchedule(candidate.id, access.message);
			}
			continue;
		}

		// Only work actually in flight counts. Runs waiting on the person (an answer, or
		// changes to review) hold no worker, and every scheduled run from chat ends
		// waiting for review: counting those stalled a daily job after three unreviewed
		// results, for the 14 days they stay open.
		const { count: activeCount, error: activeError } = await supabase
			.from('agent_runs')
			.select('id', { count: 'exact', head: true })
			.eq('user_id', candidate.user_id)
			.in('status', ['queued', 'running', 'paused']);
		if (activeError) {
			await deferOperativeSchedule(
				candidate.id,
				`Failed to check active runs: ${activeError.message}`
			);
			continue;
		}
		if ((activeCount ?? 0) >= 3) {
			await deferOperativeSchedule(
				candidate.id,
				'Held back: 3 of your agents are already running'
			);
			continue;
		}

		const result = await enqueueScheduledOperativeRun(
			locked as AgentOperativeRow,
			scheduledFor,
			nextRunAt
		);
		if (result.error) {
			await deferOperativeSchedule(candidate.id, result.error);
			console.error(`🧭 Failed to enqueue Operative ${candidate.id}: ${result.error}`);
			continue;
		}
		console.log(`🧭 Scheduled Operative ${candidate.id} as Agent Run ${result.runId}`);
	}
}

// apps/worker/tests/voiceNoteTranscriptionJob.test.ts
import { beforeEach, expect, it, vi } from 'vitest';
import { SmartLLMService, type TranscriptionOptions } from '@buildos/smart-llm';
import { deferred } from './helpers/deferred';
import { classifyQueueError } from '../src/lib/queueErrors';
import type { ProcessingJob } from '../src/lib/supabaseQueue';
import type { VoiceNoteTranscriptionJobMetadata } from '@buildos/shared-types';

const ports = vi.hoisted(() => {
	vi.stubEnv('PRIVATE_OPENROUTER_API_KEY', 'unit-test-only');
	vi.stubEnv('TRANSCRIPTION_OPENROUTER_MODEL', 'first-test-model');
	vi.stubEnv('TRANSCRIPTION_OPENROUTER_FALLBACK_MODELS', 'second-test-model');
	return {
		from: vi.fn(),
		rpc: vi.fn(),
		download: vi.fn(),
		transcribe: vi.fn(),
		logError: vi.fn()
	};
});
vi.mock('../src/lib/supabase', () => ({
	supabase: {
		rpc: ports.rpc,
		from: ports.from,
		storage: { from: () => ({ download: ports.download }) }
	}
}));
vi.mock('../src/lib/errorLogger', () => ({ logWorkerError: ports.logError }));
vi.mock('../src/lib/services/smart-llm-service', () => ({
	SmartLLMService: class {
		transcribeAudio = ports.transcribe;
	}
}));
import { processVoiceNoteTranscriptionJob } from '../src/workers/voice-notes/voiceNoteTranscriptionWorker';

const owner = '20000000-0000-4000-8000-000000000001';
const other = '20000000-0000-4000-8000-000000000002';
const id = '30000000-0000-4000-8000-000000000001';
const now = '2026-11-29T15:00:00Z';
function job(
	voiceNoteId = id,
	metadataOwner = owner
): ProcessingJob<VoiceNoteTranscriptionJobMetadata> {
	return {
		id: 'voice-1',
		queueRowId: '40000000-0000-4000-8000-000000000001',
		processingToken: '50000000-0000-4000-8000-000000000001',
		userId: owner,
		correlationId: null,
		attempts: 0,
		data: { voiceNoteId, userId: metadataOwner },
		signal: new AbortController().signal,
		updateProgress: vi.fn(),
		log: vi.fn()
	};
}

function fixture(
	overrides: Record<string, unknown> = {},
	fault?: 'before' | 'after' | (() => Promise<never>)
) {
	const note: Record<string, unknown> = {
		id,
		user_id: owner,
		storage_bucket: 'voice_notes',
		storage_path: owner + '/sample.webm',
		mime_type: 'audio/webm',
		transcript: null,
		transcription_status: 'pending',
		deleted_at: null,
		metadata: { label: 'original' },
		updated_at: now,
		...overrides
	};
	let held: string | null = null;
	ports.rpc.mockImplementation(async (name: string, args: Record<string, string>) => {
		if (name === 'claim_voice_note_transcription') {
			expect(args.p_voice_note_id).toBe(id);
			expect(args.p_queue_row_id).toBeTruthy();
			expect(args.p_processing_token).toBeTruthy();
			if (held) return { data: null, error: null };
			held = crypto.randomUUID();
			return { data: held, error: null };
		}
		expect(name).toBe('release_rejected_voice_note_transcription');
		expect(args).toEqual({ p_voice_note_id: id, p_dispatch_id: held });
		held = null;
		return { data: null, error: null };
	});
	const reads: unknown[] = [];
	let revision = 0;
	ports.from.mockImplementation(() => {
		const filters: Array<() => boolean> = [];
		let patch: Record<string, unknown> | undefined;
		const run = () => {
			if (!filters.every((matches) => matches())) return { data: null, error: null };
			if (!patch) reads.push(note.user_id);
			else {
				if (typeof fault === 'function' && patch.transcription_status === 'complete')
					return fault();
				if (fault === 'before' && patch.transcription_status === 'complete') {
					fault = undefined;
					return { data: null, error: { message: 'write interrupted' } };
				}
				Object.assign(note, patch, {
					updated_at: new Date(Date.parse(now) + ++revision * 1000).toISOString()
				});
				if (fault === 'after' && patch.transcription_status === 'complete')
					return { data: null, error: { message: 'lost reply' } };
			}
			return { data: { ...note }, error: null };
		};
		const query = {
			select: () => query,
			update: (values: Record<string, unknown>) => {
				patch = values;
				return query;
			},
			eq: (key: string, value: unknown) => {
				filters.push(() => note[key] === value);
				return query;
			},
			is: (key: string, value: unknown) => {
				filters.push(() => note[key] === value);
				return query;
			},
			single: async () => run(),
			maybeSingle: async () => run(),
			then: (resolve: (value: Awaited<ReturnType<typeof run>>) => unknown) =>
				Promise.resolve(run()).then(resolve)
		};
		return query;
	});
	return { note, reads };
}

beforeEach(() => {
	vi.clearAllMocks();
	ports.download.mockResolvedValue({ data: new Blob(['audio']), error: null });
	ports.transcribe.mockResolvedValue({ text: 'Saved words', model: 'test-transcriber' });
});

// Failure: an untrusted or incomplete job reference reads or changes a different person's note.
// Trigger: mismatched queue and metadata owners, invalid note ID, or an owned job referencing a foreign row.
// Expected: permanent rejection, no note content returned, no change to the row and zero paid reads.
it.each(['foreign row', 'foreign metadata', 'invalid id'])(
	'rejects %s before accessing audio',
	async (kind) => {
		const { note, reads } = fixture({ user_id: kind === 'foreign row' ? other : owner });
		const before = structuredClone(note);
		await expect(
			processVoiceNoteTranscriptionJob(
				job(
					kind === 'invalid id' ? 'invalid' : id,
					kind === 'foreign metadata' ? other : owner
				)
			)
		).rejects.toMatchObject({ kind: 'permanent' });
		expect(reads).toEqual([]);
		expect(note).toEqual(before);
		expect(ports.download).not.toHaveBeenCalled();
		expect(ports.transcribe).not.toHaveBeenCalled();
		if (kind !== 'foreign row') expect(ports.from).not.toHaveBeenCalled();
	}
);

// Failure: a late provider reply or failure handler overwrites a user's correction or a deleted note.
// Trigger: the owner edits or deletes the note while the transcription call is outstanding.
// Expected: both completion and failure leave the later row exactly as the owner saved it.
it.each(['edit', 'delete'])(
	'preserves a concurrent %s on either provider outcome',
	async (change) => {
		for (const outcome of ['reply', 'error']) {
			const { note } = fixture();
			const latest = {
				...note,
				updated_at: '2026-11-29T15:10:00Z',
				...(change === 'edit'
					? {
							transcript: 'My correction',
							transcription_status: 'complete',
							metadata: { label: 'edited' }
						}
					: { deleted_at: '2026-11-29T15:10:00Z' })
			};
			ports.transcribe.mockImplementationOnce(async () => {
				Object.assign(note, structuredClone(latest));
				if (outcome === 'error') throw new Error('provider unavailable');
				return { text: 'Older words', model: 'test-transcriber' };
			});
			const result = processVoiceNoteTranscriptionJob(job());
			if (outcome === 'error') await expect(result).rejects.toThrow('provider unavailable');
			else await expect(result).resolves.toMatchObject({ skipped: true });
			expect(note).toEqual(latest);
		}
	}
);

// Failure: a lost save acknowledgement downgrades a completed note and bills the retry a second time.
// Trigger: the first write fails before commit or loses its response after commit, then the queue replays the job.
// Expected: the transcript stays complete and only one audio download and one transcription occur.
it.each(['before', 'after'] as const)(
	'preserves the paid result when the save fails %s commit',
	async (fault) => {
		const { note } = fixture({}, fault);
		await expect(processVoiceNoteTranscriptionJob(job())).resolves.toMatchObject({
			success: true
		});
		await expect(processVoiceNoteTranscriptionJob(job())).resolves.toMatchObject({
			skipped: true,
			reason: 'already_transcribed'
		});
		expect(note).toMatchObject({ transcription_status: 'complete', transcript: 'Saved words' });
		expect(ports.download).toHaveBeenCalledTimes(1);
		expect(ports.transcribe).toHaveBeenCalledTimes(1);
	}
);

// Failure: a terminal note runs another paid transcription.
// Trigger: the queue replays a deleted, deliberately skipped, or completed note with an empty transcript.
// Expected: the original row is unchanged and no storage or provider call runs.
it.each([
	{ deleted_at: now },
	{ transcription_status: 'skipped' },
	{ transcription_status: 'complete', transcript: '' }
])('leaves terminal note %j alone', async (state) => {
	const { note } = fixture(state);
	const before = structuredClone(note);
	await expect(processVoiceNoteTranscriptionJob(job())).resolves.toMatchObject({ skipped: true });
	expect(note).toEqual(before);
	expect(ports.download).not.toHaveBeenCalled();
	expect(ports.transcribe).not.toHaveBeenCalled();
});

// Failure: saving a paid transcript discards an unrelated metadata edit or loses the transcript.
// Trigger: the owner links the note and saves metadata during the paid call.
// Expected: both changes persist and the provider is called once.
it('saves the existing result across an unrelated edit', async () => {
	const { note } = fixture();
	ports.transcribe.mockImplementationOnce(async () => {
		Object.assign(note, { metadata: { tag: 'later' }, updated_at: '2026-11-29T15:12:00Z' });
		return { text: 'Paid words', model: 'test-transcriber' };
	});
	await expect(processVoiceNoteTranscriptionJob(job())).resolves.toMatchObject({
		success: true,
		transcriptLength: 10
	});
	expect(note).toMatchObject({
		transcription_status: 'complete',
		transcript: 'Paid words',
		metadata: { tag: 'later' }
	});
	expect(ports.transcribe).toHaveBeenCalledTimes(1);
});

// Failure: a provider limit triggers retries and fallback calls inside every queue attempt.
// Trigger: the HTTP transport returns 402 or 429 on both eligible and exhausted queue attempts.
// Expected: exactly one HTTP call per queue attempt, an eligible note stays pending, and exhaustion records failure.
it.each([402, 429])('lets the queue back off after HTTP %i', async (status) => {
	const http = vi.fn(
		async () => new Response('{}', { status, headers: { 'content-type': 'application/json' } })
	);
	const service = new SmartLLMService({ apiKey: 'unit-test-only', fetch: http });
	ports.transcribe.mockImplementation((options: TranscriptionOptions) =>
		service.transcribeAudio({ ...options, initialRetryDelayMs: 0 })
	);
	const { note } = fixture();
	for (const attempts of [0, 1]) {
		const result = await processVoiceNoteTranscriptionJob({
			...job(),
			attempts,
			maxAttempts: 2
		}).catch((error) => error);
		expect(result).toBeInstanceOf(Error);
		expect(classifyQueueError(result).kind).toBe('transient');
		expect(http).toHaveBeenCalledTimes(attempts + 1);
		expect(note.transcription_status).toBe(attempts === 0 ? 'pending' : 'failed');
	}
});

// Failure: overlapping jobs send the same audio twice or discard the first worker's result.
// Trigger: hold its provider reply while another queue row handles the same note.
// Expected: one send, the note stays pending during overlap and the original transcript completes it.
it('admits one of two overlapping jobs for one note', async () => {
	const { note } = fixture();
	const started = deferred<void>();
	const reply = deferred<void>();
	ports.transcribe.mockImplementationOnce(async () => {
		started.resolve();
		await reply.promise;
		return { text: 'Only paid result', model: 'test' };
	});
	const first = processVoiceNoteTranscriptionJob(job());
	await started.promise;
	try {
		await expect(
			processVoiceNoteTranscriptionJob({ ...job(), queueRowId: other })
		).resolves.toMatchObject({ skipped: true });
		expect(note.transcription_status).toBe('pending');
		expect(ports.transcribe).toHaveBeenCalledTimes(1);
	} finally {
		reply.resolve();
		await first;
	}
	expect(note).toMatchObject({
		transcript: 'Only paid result',
		transcription_status: 'complete'
	});
});

// Failure: a worker resends audio after an ambiguous provider or database response.
// Trigger: lose a request response, get invalid or empty output, or interrupt every transcript save, then replay with a fresh token.
// Expected: one HTTP POST across both jobs, an observable failure, and no replacement charge.
it.each(['network', 'server', 'prompt rejection', 'empty', 'malformed', 'save'])(
	'holds the dispatch after %s failure',
	async (fault) => {
		const { note } = fixture();
		const http = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
			if (fault === 'network') throw new TypeError('lost response');
			if (fault === 'server') return new Response('{}', { status: 503 });
			if (fault === 'prompt rejection') return new Response('{}', { status: 422 });
			if (fault === 'malformed') return new Response('{');
			return Response.json({ text: fault === 'empty' ? '' : 'Paid result' });
		});
		const service = new SmartLLMService({ apiKey: 'unit-test-only', fetch: http });
		ports.transcribe.mockImplementation(async (options: TranscriptionOptions) => {
			const result = await service.transcribeAudio({ ...options, initialRetryDelayMs: 0 });
			if (fault === 'save') {
				// The paid result is lost before the first save reaches the database.
				ports.from.mockImplementationOnce(() => {
					throw new Error('database disconnected');
				});
			}
			return result;
		});
		await expect(processVoiceNoteTranscriptionJob(job())).rejects.toThrow();
		await expect(
			processVoiceNoteTranscriptionJob({ ...job(), processingToken: other })
		).rejects.toMatchObject({ kind: 'permanent' });
		expect(note.transcription_status).toBe('failed');
		expect(http).toHaveBeenCalledTimes(1);
		const request = http.mock.calls[0]?.[1];
		expect(request?.redirect).toBe('error');
		expect(JSON.parse(String(request?.body)).provider.allow_fallbacks).toBe(false);
	}
);

// Failure: a lost acknowledgement of a committed claim authorizes a fresh worker to send.
// Trigger: commit the claim, lose its acknowledgement before sending any audio, and restart the job.
// Expected: both invocations together make zero paid requests.
it('fails closed when the dispatch acknowledgement is lost', async () => {
	fixture();
	const reserve = ports.rpc.getMockImplementation()!;
	ports.rpc.mockImplementationOnce(async (...args) => {
		await reserve(...args);
		return { data: null, error: { message: 'lost claim response' } };
	});
	await expect(processVoiceNoteTranscriptionJob(job())).rejects.toThrow('lost claim response');
	await expect(
		processVoiceNoteTranscriptionJob({ ...job(), processingToken: other })
	).resolves.toMatchObject({ skipped: true });
	expect(ports.transcribe).not.toHaveBeenCalled();
});

// Failure: a process dies after the provider accepts audio, so its cleanup never runs.
// Trigger: strand the first invocation at the provider or at the first database save, then redeliver to a fresh worker.
// Expected: recovery can run with zero help from the first worker and makes no second submission.
it.each(['provider response', 'transcript save'])(
	'survives process loss awaiting %s',
	async (cut) => {
		const reachedCut = deferred<void>();
		const stopHere = () => {
			reachedCut.resolve();
			return new Promise<never>(() => {});
		};
		fixture({}, cut === 'transcript save' ? stopHere : undefined);
		ports.transcribe.mockImplementationOnce(async () => {
			if (cut === 'provider response') return stopHere();
			return { text: 'Paid result', model: 'test' };
		});
		void processVoiceNoteTranscriptionJob(job());
		await reachedCut.promise;
		await expect(
			processVoiceNoteTranscriptionJob({ ...job(), processingToken: other })
		).resolves.toMatchObject({ skipped: true });
		expect(ports.transcribe).toHaveBeenCalledTimes(1);
	}
);

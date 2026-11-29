// apps/worker/tests/briefAudioReplay.test.ts
import { beforeEach, expect, it, vi } from 'vitest';
import { workerMemoryTables } from './helpers/workerMemoryTables';
import { processBriefAudio } from '../src/workers/briefAudio/briefAudioWorker';
const io = vi.hoisted(() => ({ from: vi.fn(), upload: vi.fn(), list: vi.fn(), synth: vi.fn() }));
vi.mock('../src/lib/supabase', () => ({
	supabase: { from: io.from, storage: { from: () => ({ upload: io.upload, list: io.list }) } }
}));
vi.mock('../src/lib/errorLogger', () => ({ logWorkerError: vi.fn() }));
vi.mock('../src/workers/briefAudio/briefAudioSynthesis', () => ({
	resolveBriefAudioProviderForWorker: () => 'kokoro',
	synthesizeBriefAudioForWorker: io.synth
}));
function setup() {
	const db = workerMemoryTables({
		users: [{ id: 'owner', is_admin: true, voice_narration_enabled: true }],
		ontology_daily_briefs: [
			{
				id: 'brief',
				user_id: 'owner',
				brief_date: '2026-11-28',
				executive_summary: 'Two meetings today.',
				audio_status: 'pending',
				audio_requested_at: '2026-11-28T12:00:00Z',
				audio_storage_path: 'owner/brief.mp3'
			}
		]
	});
	io.from.mockImplementation(db.from);
	const files = new Set<string>();
	io.upload.mockImplementation(async (path) => {
		files.add(path);
		return { error: null };
	});
	io.list.mockImplementation(async (dir) => ({
		data: [...files]
			.filter((path) => path.startsWith(dir + '/'))
			.map((path) => ({ name: path.slice(dir.length + 1) })),
		error: null
	}));
	const job = {
		id: 'job',
		userId: 'owner',
		data: { briefId: 'brief' },
		log: vi.fn(),
		updateProgress: vi.fn()
	} as any;
	return { db, job, files };
}
const audio = {
	mp3: Buffer.from('fake audio'),
	voice: 'voice',
	model: 'model',
	durationMs: 42,
	generationMs: 12
};
beforeEach(() => {
	vi.resetAllMocks();
	io.synth.mockResolvedValue(audio);
});

// Failure: one narration is synthesized and uploaded twice.
// Trigger: after the upload, the worker dies before it publishes the ready receipt.
// Expected: replay finishes the original object with its duration and voice, at one provider call.
it('recovers an uploaded narration and skips a later ready replay', async () => {
	const { db, job, files } = setup();
	let interrupted = false;
	job.updateProgress.mockImplementation(async (progress: { current: number }) => {
		if (progress.current === 90 && !interrupted) {
			interrupted = true;
			throw new Error('interrupted after upload');
		}
	});
	await expect(processBriefAudio(job)).rejects.toThrow('interrupted after upload');
	await processBriefAudio(job);
	await processBriefAudio(job);
	expect(io.synth).toHaveBeenCalledTimes(1);
	expect(io.upload).toHaveBeenCalledTimes(1);
	const brief = db.rows.ontology_daily_briefs![0]!;
	expect(files.has(brief.audio_storage_path)).toBe(true);
	expect(brief).toMatchObject({
		audio_status: 'ready',
		audio_voice: 'voice',
		audio_duration_ms: 42
	});
});

// Failure: an upload publishes private narration after the recipient revokes it.
// Trigger: deletion or disabling narration while synthesis is in flight.
// Expected: no upload and no ready receipt.
it.each(['revoked', 'deleting'])('discards synthesized audio when %s', async (change) => {
	const { db, job } = setup();
	io.synth.mockImplementation(async () => {
		if (change === 'revoked') db.rows.users![0]!.voice_narration_enabled = false;
		else db.rows.users![0]!.deletion_status = 'pending';
		return audio;
	});
	await processBriefAudio(job);
	expect(io.upload).not.toHaveBeenCalled();
	expect(db.rows.ontology_daily_briefs![0]!.audio_status).toBe('none');
});

// Failure: a malformed or foreign brief ID incurs synthesis or changes the other brief.
// Trigger: queue owner and brief owner differ, or metadata omits the brief ID.
// Expected: no provider or upload and the fixture's state stays pending.
it.each(['foreign', 'missing'])('rejects a %s brief before synthesis', async (change) => {
	const { db, job } = setup();
	if (change === 'foreign') db.rows.ontology_daily_briefs![0]!.user_id = 'someone-else';
	else job.data = {};
	await expect(processBriefAudio(job)).rejects.toThrow(
		change === 'foreign' ? 'Brief not found' : 'Missing briefId'
	);
	if (change === 'missing') expect(io.from).not.toHaveBeenCalled();
	expect(io.synth).not.toHaveBeenCalled();
	expect(io.upload).not.toHaveBeenCalled();
	expect(db.rows.ontology_daily_briefs![0]!.audio_status).toBe('pending');
});

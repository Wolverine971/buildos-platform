// apps/web/src/lib/services/agentic-chat-v2/worker-transport-client.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	captureEvent: vi.fn()
}));

vi.mock('$lib/services/posthog', () => ({
	captureEvent: mocks.captureEvent
}));
import {
	AgenticChatAdmissionTimeoutError,
	requestAgenticChatWorkerAdmission,
	type AgenticChatWorkerCommand
} from './worker-transport-client';
import { workerAdmissionRequestSchema } from '../../../routes/api/agent/v2/turns/worker-admission-schema';

const SESSION_ID = 'd2000000-0000-4000-8000-000000000001';
const request = {
	clientTurnId: 'client-turn-1',
	streamRunId: 'stream-run-1',
	context: { type: 'global', entityId: null, projectId: null }
};

describe('Agentic Chat worker transport client', () => {
	beforeEach(() => {
		mocks.captureEvent.mockReset();
	});

	it('submits text, attachment, and voice context to worker admission', async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			Response.json({ success: true, data: { outcome: 'newly_admitted' } }, { status: 202 })
		);
		const result = await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command: {
				clientTurnId: request.clientTurnId,
				streamRunId: request.streamRunId,
				sessionId: SESSION_ID,
				context: { type: 'project', entityId: SESSION_ID, projectId: SESSION_ID },
				message: 'Worker hello',
				attachments: [
					{
						attachment_kind: 'onto_asset',
						media_type: 'image',
						asset_id: 'd5000000-0000-4000-8000-000000000001',
						project_id: SESSION_ID,
						display_order: 0
					},
					{
						attachment_kind: 'temporary_file',
						media_type: 'image',
						temporary_attachment_id: 'temporary-1',
						storage_bucket: 'onto-assets',
						storage_path:
							'users/d1000000-0000-4000-8000-000000000001/chat-temp/temporary-1.png',
						file_name: 'screenshot.png',
						content_type: 'image/png',
						file_size_bytes: 2048,
						width: 640,
						height: 480,
						checksum_sha256: 'a'.repeat(64),
						expires_at: '2026-08-25T03:00:00.000Z',
						display_order: 1
					}
				],
				projectFocus: {
					focusType: 'project-wide',
					focusEntityId: null,
					focusEntityName: null,
					projectId: SESSION_ID,
					projectName: 'Canary Project'
				},
				voiceNoteGroupId: 'd6000000-0000-4000-8000-000000000001',
				preparedPromptKey: 'prepared-key'
			}
		});
		expect(result.response.status).toBe(202);
		expect(result.payload).toMatchObject({ success: true });
		const submittedBody = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
		expect(workerAdmissionRequestSchema.safeParse(submittedBody).success).toBe(true);
		expect(submittedBody).toEqual({
			clientTurnId: request.clientTurnId,
			streamRunId: request.streamRunId,
			sessionId: SESSION_ID,
			context: { type: 'project', entityId: SESSION_ID, projectId: SESSION_ID },
			message: 'Worker hello',
			attachments: [
				{
					attachmentKind: 'onto_asset',
					mediaType: 'image',
					assetId: 'd5000000-0000-4000-8000-000000000001',
					projectId: SESSION_ID,
					displayOrder: 0
				},
				{
					attachmentKind: 'temporary_file',
					mediaType: 'image',
					temporaryAttachmentId: 'temporary-1',
					storageBucket: 'onto-assets',
					storagePath:
						'users/d1000000-0000-4000-8000-000000000001/chat-temp/temporary-1.png',
					fileName: 'screenshot.png',
					contentType: 'image/png',
					fileSizeBytes: 2048,
					width: 640,
					height: 480,
					checksumSha256: 'a'.repeat(64),
					expiresAt: '2026-08-25T03:00:00.000Z',
					displayOrder: 1
				}
			],
			projectFocus: {
				focusType: 'project-wide',
				focusEntityId: null,
				focusEntityName: null,
				projectId: SESSION_ID,
				projectName: 'Canary Project'
			},
			voiceNoteGroupId: 'd6000000-0000-4000-8000-000000000001',
			preparedPromptKey: 'prepared-key'
		});
	});

	it('preserves the document organization intent and exact published version for workflow admission', async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			Response.json(
				{
					success: true,
					data: { outcome: 'newly_admitted', reviewMode: 'project_review' }
				},
				{ status: 202 }
			)
		);
		const contextPlan = {
			version: 'context_plan_v1' as const,
			policy: 'safe_v1' as const,
			source: 'curated' as const,
			items: [],
			dropped: [],
			topScore: null,
			checked: 3,
			unchecked: 0
		};
		await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command: {
				clientTurnId: request.clientTurnId,
				streamRunId: request.streamRunId,
				sessionId: null,
				context: { type: 'project', entityId: SESSION_ID, projectId: SESSION_ID },
				message: 'Suggest a structure for our project documents.',
				attachments: [],
				projectFocus: null,
				voiceNoteGroupId: null,
				preparedPromptKey: null,
				reviewIntent: 'document_organization',
				publishedSpecialist: {
					draftId: 'd8000000-0000-4000-8000-000000000001',
					version: 2,
					snapshotHash: 'a'.repeat(64),
					contextPlan
				}
			}
		});
		const submittedBody = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
		expect(submittedBody.reviewIntent).toBe('document_organization');
		expect(submittedBody.publishedSpecialist).toEqual({
			draftId: 'd8000000-0000-4000-8000-000000000001',
			version: 2,
			snapshotHash: 'a'.repeat(64),
			contextPlan
		});
		expect(workerAdmissionRequestSchema.safeParse(submittedBody).success).toBe(true);
	});

	it('admits in one lease-less request so admission decides the transport inline', async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			Response.json({ success: true, data: { outcome: 'newly_admitted' } }, { status: 202 })
		);
		await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command: {
				clientTurnId: request.clientTurnId,
				streamRunId: request.streamRunId,
				sessionId: null,
				context: request.context,
				message: 'First message in a new chat',
				attachments: [],
				projectFocus: null,
				voiceNoteGroupId: null,
				preparedPromptKey: null
			}
		});
		const submittedBody = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
		expect(submittedBody).not.toHaveProperty('leaseToken');
		expect(submittedBody).toMatchObject({
			clientTurnId: request.clientTurnId,
			streamRunId: request.streamRunId,
			sessionId: null
		});
		const parsed = workerAdmissionRequestSchema.safeParse(submittedBody);
		expect(parsed.success).toBe(true);
		expect(parsed.data?.leaseToken).toBeNull();
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(fetchImpl.mock.calls[0]?.[0]).toBe('/api/agent/v2/turns');
	});

	it('sends a launch skill request as a structured field only when one is set', async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			Response.json({ success: true, data: { outcome: 'newly_admitted' } }, { status: 202 })
		);
		const command = {
			clientTurnId: request.clientTurnId,
			streamRunId: request.streamRunId,
			sessionId: null,
			context: request.context,
			message: 'Use the Going Viral skill on my launch post.',
			attachments: [],
			projectFocus: null,
			voiceNoteGroupId: null,
			preparedPromptKey: null
		};
		await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command: { ...command, requestedSkillId: 'going_viral' }
		});
		await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command: { ...command, requestedSkillId: null }
		});
		const [launched, later] = fetchImpl.mock.calls.map((call) =>
			JSON.parse(String(call[1]?.body))
		);
		expect(launched.requestedSkillId).toBe('going_viral');
		expect(later).not.toHaveProperty('requestedSkillId');
		const parsed = workerAdmissionRequestSchema.safeParse(launched);
		expect(parsed.success).toBe(true);
		expect(parsed.data?.requestedSkillId).toBe('going_viral');
		expect(workerAdmissionRequestSchema.parse(later).requestedSkillId).toBeNull();
	});

	it('sends the attached files only when the composer attached some', async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			Response.json({ success: true, data: { outcome: 'newly_admitted' } }, { status: 202 })
		);
		const PDF_ID = 'd3000000-0000-4000-8000-000000000001';
		const command: AgenticChatWorkerCommand = {
			clientTurnId: request.clientTurnId,
			streamRunId: request.streamRunId,
			sessionId: null,
			context: request.context as AgenticChatWorkerCommand['context'],
			message: 'Compare the roster with the survey.',
			attachments: [],
			projectFocus: null,
			voiceNoteGroupId: null,
			preparedPromptKey: null
		};
		const files = [
			{ name: 'crew-roster.csv', kind: 'document' as const },
			{ name: 'breakwater-survey.pdf', kind: 'pdf' as const, assetId: PDF_ID }
		];
		await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command: { ...command, attachedFiles: files }
		});
		await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command: { ...command, attachedFiles: [] }
		});
		await requestAgenticChatWorkerAdmission({ fetchImpl, command });
		const [withFiles, emptyList, without] = fetchImpl.mock.calls.map((call) =>
			JSON.parse(String(call[1]?.body))
		);
		expect(withFiles.attachedFiles).toEqual(files);
		expect(emptyList).not.toHaveProperty('attachedFiles');
		expect(without).not.toHaveProperty('attachedFiles');
		expect(workerAdmissionRequestSchema.parse(withFiles).attachedFiles).toEqual(files);
	});

	it('returns non-success admission responses without parsing them as authority', async () => {
		const response = Response.json({ code: 'WORKER_CAPACITY_EXCEEDED' }, { status: 503 });
		const result = await requestAgenticChatWorkerAdmission({
			fetchImpl: vi.fn<typeof fetch>(async () => response),
			command: {
				clientTurnId: request.clientTurnId,
				streamRunId: request.streamRunId,
				sessionId: SESSION_ID,
				context: request.context,
				message: 'Worker hello',
				attachments: [],
				projectFocus: null,
				voiceNoteGroupId: null,
				preparedPromptKey: null
			}
		});
		expect(result).toEqual({ response, payload: null });
	});

	it('captures non-blocking prepared-admission timings without identifiers or prompt content', async () => {
		mocks.captureEvent.mockReturnValue(new Promise(() => {}));
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			Response.json(
				{ success: true, data: { outcome: 'newly_admitted' } },
				{
					status: 202,
					headers: {
						'Server-Timing':
							'prepared-admission;dur=171;desc="hit", worker-preparation;dur=246, worker-admission;dur=144'
					}
				}
			)
		);
		const nowMs = vi.fn().mockReturnValueOnce(100).mockReturnValueOnce(615.4);

		await requestAgenticChatWorkerAdmission({
			fetchImpl,
			nowMs,
			command: {
				clientTurnId: request.clientTurnId,
				streamRunId: request.streamRunId,
				sessionId: SESSION_ID,
				context: { type: 'project', entityId: SESSION_ID, projectId: SESSION_ID },
				message: 'Sensitive prompt must not be captured',
				attachments: [],
				projectFocus: null,
				voiceNoteGroupId: null,
				preparedPromptKey: 'pp_v1.opaque'
			}
		});

		expect(mocks.captureEvent).toHaveBeenCalledWith(
			'agentic_chat_admission_completed',
			{
				client_admission_round_trip_ms: 515.4,
				prepared_inspection_ms: 171,
				worker_preparation_ms: 246,
				worker_admission_ms: 144,
				worker_server_total_ms: 390,
				prepared_admission_outcome: 'hit',
				prepared_admission_hit: true,
				prepared_prompt_requested: true,
				response_status: 202,
				response_ok: true,
				admission_attempt: 1,
				context_type: 'project',
				has_attachments: false
			},
			{ delivery: 'immediate_fetch' }
		);
		const properties = mocks.captureEvent.mock.calls[0]?.[1] ?? {};
		expect(JSON.stringify(properties)).not.toContain('Sensitive prompt');
		expect(JSON.stringify(properties)).not.toContain(SESSION_ID);
	});
});

describe('Agentic Chat worker admission retry', () => {
	const command: AgenticChatWorkerCommand = {
		clientTurnId: request.clientTurnId,
		streamRunId: request.streamRunId,
		sessionId: null,
		context: request.context as AgenticChatWorkerCommand['context'],
		message: 'First message in a new chat',
		attachments: [],
		projectFocus: null,
		voiceNoteGroupId: null,
		preparedPromptKey: null
	};
	const duplicate = {
		success: true,
		data: {
			outcome: 'matching_duplicate',
			status: 'queued',
			handle: { turnRunId: 'd4000000-0000-4000-8000-000000000001' }
		}
	};

	beforeEach(() => {
		mocks.captureEvent.mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	function errorResponse(status: number, code?: string): Response {
		return code
			? Response.json({ success: false, error: 'Unavailable', code }, { status })
			: new Response('<html>Bad gateway</html>', { status });
	}

	it('re-POSTs the identical body after a lost response and adopts the duplicate', async () => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockRejectedValueOnce(new TypeError('Failed to fetch'))
			.mockResolvedValueOnce(Response.json(duplicate, { status: 200 }));

		const result = await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command,
			retryDelayMs: 1
		});

		expect(fetchImpl).toHaveBeenCalledTimes(2);
		const [first, second] = fetchImpl.mock.calls.map((call) => call[1]?.body);
		expect(second).toBe(first);
		expect(JSON.parse(String(second))).toMatchObject({
			clientTurnId: request.clientTurnId,
			streamRunId: request.streamRunId
		});
		expect(result.response.status).toBe(200);
		expect(result.payload).toEqual(duplicate);
	});

	it('uses one delayed sessionless recovery replay with the original serialized body', async () => {
		const mutableCommand = { ...command };
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockRejectedValueOnce(new TypeError('lost response'))
			.mockImplementationOnce(async () => {
				mutableCommand.message = 'a newer draft';
				return errorResponse(503, 'WORKER_ADMISSION_UNAVAILABLE');
			})
			.mockResolvedValueOnce(Response.json(duplicate));
		const result = await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command: mutableCommand,
			retryDelayMs: 1
		});
		expect(fetchImpl).toHaveBeenCalledTimes(3);
		expect(new Set(fetchImpl.mock.calls.map((call) => call[1]?.body)).size).toBe(1);
		expect(result.payload).toEqual(duplicate);
	});

	it('bounds sessionless recovery to three attempts when all requests time out', async () => {
		vi.useFakeTimers();
		const fetchImpl = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
		const pending = requestAgenticChatWorkerAdmission({ fetchImpl, command });
		const outcome = expect(pending).rejects.toBeInstanceOf(AgenticChatAdmissionTimeoutError);
		await vi.advanceTimersByTimeAsync(30_000 + 750 + 30_000 + 2_000 + 30_000);
		await outcome;
		expect(fetchImpl).toHaveBeenCalledTimes(3);
	});

	it('times out a silent attempt after 30 s, then retries once', async () => {
		vi.useFakeTimers();
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockImplementationOnce(() => new Promise<Response>(() => {}))
			.mockResolvedValueOnce(Response.json(duplicate, { status: 200 }));

		const pending = requestAgenticChatWorkerAdmission({ fetchImpl, command });
		await vi.advanceTimersByTimeAsync(29_999);
		expect(fetchImpl).toHaveBeenCalledOnce();
		expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
		await vi.advanceTimersByTimeAsync(750);

		await expect(pending).resolves.toMatchObject({ payload: duplicate });
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});

	it('gives up after one retry for a known session and reports the timeout', async () => {
		vi.useFakeTimers();
		const fetchImpl = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));

		const pending = requestAgenticChatWorkerAdmission({
			fetchImpl,
			command: { ...command, sessionId: SESSION_ID }
		});
		const outcome = expect(pending).rejects.toBeInstanceOf(AgenticChatAdmissionTimeoutError);
		await vi.advanceTimersByTimeAsync(30_000 + 750 + 30_000);
		await outcome;
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});

	it.each([202, 503])(
		'times out a stalled %s admission body after headers arrive',
		async (status) => {
			vi.useFakeTimers();
			let releaseBody!: (value: unknown) => void;
			const response = new Response(null, { status });
			vi.spyOn(response, 'json').mockImplementation(
				() =>
					new Promise((resolve) => {
						releaseBody = resolve;
					})
			);
			vi.spyOn(response, 'clone').mockReturnValue(response);
			const fetchImpl = vi
				.fn<typeof fetch>()
				.mockResolvedValueOnce(response)
				.mockResolvedValueOnce(Response.json(duplicate));
			const pending = requestAgenticChatWorkerAdmission({ fetchImpl, command });
			await vi.advanceTimersByTimeAsync(30_750);
			try {
				expect(fetchImpl).toHaveBeenCalledTimes(2);
				await expect(pending).resolves.toMatchObject({ payload: duplicate });
				expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
			} finally {
				releaseBody(duplicate);
				await vi.runAllTimersAsync();
				await pending;
			}
		}
	);

	it('aborts while a successful admission body is still loading', async () => {
		vi.useFakeTimers();
		let releaseBody!: (value: unknown) => void;
		const response = new Response(null, { status: 202 });
		vi.spyOn(response, 'json').mockImplementation(
			() =>
				new Promise((resolve) => {
					releaseBody = resolve;
				})
		);
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response);
		const controller = new AbortController();
		const pending = requestAgenticChatWorkerAdmission({
			fetchImpl,
			command,
			signal: controller.signal
		});
		const settled = vi.fn();
		const outcome = pending.then(settled, settled);
		await vi.advanceTimersByTimeAsync(1);
		controller.abort();
		await vi.advanceTimersByTimeAsync(1);
		try {
			expect(settled).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }));
			expect(fetchImpl).toHaveBeenCalledOnce();
		} finally {
			releaseBody(duplicate);
			await outcome;
		}
	});

	it.each([
		['the unknown-outcome code', () => errorResponse(503, 'WORKER_ADMISSION_UNAVAILABLE')],
		['a bare 502', () => errorResponse(502)],
		['a bare 503', () => errorResponse(503)],
		['a bare 504', () => errorResponse(504)]
	])('retries once on %s', async (_label, firstResponse) => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(firstResponse())
			.mockResolvedValueOnce(Response.json(duplicate, { status: 200 }));

		const result = await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command,
			retryDelayMs: 1
		});

		expect(fetchImpl).toHaveBeenCalledTimes(2);
		expect(result.payload).toEqual(duplicate);
	});

	it.each([
		['a provable not-admitted 503', 503, 'WORKER_ADMISSION_NOT_ADMITTED'],
		['a capacity 503', 503, 'WORKER_CAPACITY_EXCEEDED'],
		['an idempotency conflict', 409, 'WORKER_IDEMPOTENCY_CONFLICT'],
		['a rate limit', 429, 'AGENTIC_CHAT_RATE_LIMITED'],
		['an invalid command', 422, 'INVALID_WORKER_COMMAND'],
		['a bare 500', 500, undefined]
	])('never retries %s', async (_label, status, code) => {
		const fetchImpl = vi.fn<typeof fetch>(async () => errorResponse(status, code));

		const result = await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command,
			retryDelayMs: 1
		});

		expect(fetchImpl).toHaveBeenCalledOnce();
		expect(result.response.status).toBe(status);
		expect(result.payload).toBeNull();
	});

	it('returns the second unknown outcome with its error body still readable', async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			errorResponse(503, 'WORKER_ADMISSION_UNAVAILABLE')
		);

		const result = await requestAgenticChatWorkerAdmission({
			fetchImpl,
			command: { ...command, sessionId: SESSION_ID },
			retryDelayMs: 1
		});

		expect(fetchImpl).toHaveBeenCalledTimes(2);
		await expect(result.response.json()).resolves.toMatchObject({
			code: 'WORKER_ADMISSION_UNAVAILABLE'
		});
		expect(mocks.captureEvent.mock.calls.map((call) => call[1].admission_attempt)).toEqual([
			1, 2
		]);
	});

	it('aborts the request and never retries when the user leaves mid-admission', async () => {
		const controller = new AbortController();
		const fetchImpl = vi.fn<typeof fetch>(
			(_input, init) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () =>
						reject(new DOMException('Aborted', 'AbortError'))
					);
				})
		);

		const pending = requestAgenticChatWorkerAdmission({
			fetchImpl,
			command,
			signal: controller.signal,
			retryDelayMs: 1
		});
		controller.abort();

		await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
		expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(fetchImpl).toHaveBeenCalledOnce();
	});

	it('cancels a pending retry when the user leaves during the backoff', async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const fetchImpl = vi.fn<typeof fetch>(async () => {
			throw new TypeError('Failed to fetch');
		});

		const pending = requestAgenticChatWorkerAdmission({
			fetchImpl,
			command,
			signal: controller.signal
		});
		const outcome = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
		await vi.advanceTimersByTimeAsync(100);
		controller.abort();
		await outcome;
		await vi.advanceTimersByTimeAsync(5_000);
		expect(fetchImpl).toHaveBeenCalledOnce();
	});
});

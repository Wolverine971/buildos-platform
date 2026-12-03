// apps/web/src/lib/components/agent/agent-chat-attachments.svelte.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatAttachmentRef } from '@buildos/shared-types';
import type { OntologyImageAsset } from '$lib/components/ontology/image-assets/types';
import type { AgentChatImageAttachment, UIMessage } from './agent-chat.types';
import {
	AGENT_CHAT_MAX_IMAGE_ATTACHMENTS,
	AGENT_CHAT_OCR_POLL_INITIAL_DELAY_MS,
	AGENT_CHAT_UPLOAD_STALL_MS,
	createAttachmentController,
	describeAttachmentOcrStatus,
	hasDuplicateAttachmentChecksum,
	imageAttachmentToRef,
	shouldPollOcrStatus,
	type AttachmentControllerDeps
} from './agent-chat-attachments.svelte';

function jsonResponse(body: unknown, ok = true): Response {
	return {
		ok,
		status: ok ? 200 : 400,
		statusText: ok ? 'OK' : 'Bad Request',
		json: vi.fn().mockResolvedValue(body)
	} as unknown as Response;
}

function makeFile(name = 'screenshot.png', type = 'image/png', size = 1024): File {
	return new File([new Uint8Array(size)], name, { type });
}

function makeAttachment(
	overrides: Partial<AgentChatImageAttachment> = {}
): AgentChatImageAttachment {
	return {
		id: 'attachment-1',
		fileName: 'screenshot.png',
		contentType: 'image/png',
		fileSizeBytes: 1024,
		previewUrl: 'blob:screenshot',
		status: 'ready',
		statusLabel: 'OCR ready',
		attachmentKind: 'onto_asset',
		assetId: 'asset-1',
		projectId: 'project-1',
		storageBucket: 'onto-assets',
		storagePath: 'projects/project-1/assets/asset-1/original.png',
		checksumSha256: 'checksum-1',
		width: 800,
		height: 600,
		ocrStatus: 'complete',
		extractionSummary: 'summary',
		extractedTextPreview: 'text',
		...overrides
	};
}

function makeAsset(overrides: Partial<OntologyImageAsset> = {}): OntologyImageAsset {
	return {
		id: 'asset-1',
		project_id: 'project-1',
		kind: 'image',
		storage_bucket: 'onto-assets',
		storage_path: 'projects/project-1/assets/asset-1/original.png',
		original_filename: 'Project image.png',
		content_type: 'image/png',
		file_size_bytes: 4096,
		checksum_sha256: 'asset-checksum',
		width: 1200,
		height: 800,
		alt_text: null,
		caption: null,
		metadata: {},
		ocr_status: 'complete',
		ocr_error: null,
		ocr_model: null,
		ocr_version: 1,
		ocr_started_at: null,
		ocr_completed_at: null,
		extracted_text: 'Detected words',
		extracted_text_source: 'ocr',
		extracted_text_updated_at: null,
		extracted_text_updated_by: null,
		extraction_summary: 'Detected words summary',
		extraction_metadata: {},
		created_by: 'user-1',
		created_at: '2026-06-22T00:00:00Z',
		updated_at: '2026-06-22T00:00:00Z',
		deleted_at: null,
		...overrides
	} as OntologyImageAsset;
}

function createHarness(overrides: Partial<AttachmentControllerDeps> = {}) {
	const state: {
		isBrowser: boolean;
		projectId: string | null;
		messages: UIMessage[];
		nextId: number;
		nextPreview: number;
	} = {
		isBrowser: true,
		projectId: 'project-1',
		messages: [],
		nextId: 0,
		nextPreview: 0
	};
	const fetchImpl = vi.fn();
	const uploadFileToSignedStorageUrl = vi.fn().mockResolvedValue(undefined);
	const toastError = vi.fn();
	const logWarn = vi.fn();
	const revokeObjectUrl = vi.fn();
	const computeSha256 = vi.fn().mockResolvedValue('checksum-1');
	const readImageDimensions = vi.fn().mockResolvedValue({ width: 800, height: 600 });

	const controller = createAttachmentController({
		getBrowser: () => state.isBrowser,
		getProjectId: () => state.projectId,
		getMessages: () => state.messages,
		setMessages: (updater) => {
			state.messages = updater(state.messages);
		},
		toastError,
		logWarn,
		fetchImpl: fetchImpl as unknown as typeof fetch,
		uploadFileToSignedStorageUrl,
		createObjectUrl: (file) => `blob:${file.name}:${++state.nextPreview}`,
		revokeObjectUrl,
		randomUUID: () => `attachment-${++state.nextId}`,
		computeSha256,
		readImageDimensions,
		...overrides
	});

	return {
		controller,
		state,
		fetchImpl,
		uploadFileToSignedStorageUrl,
		toastError,
		logWarn,
		revokeObjectUrl,
		computeSha256,
		readImageDimensions
	};
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('attachment helpers', () => {
	it('describes and polls OCR statuses consistently', () => {
		expect(shouldPollOcrStatus('pending')).toBe(true);
		expect(shouldPollOcrStatus('processing')).toBe(true);
		expect(shouldPollOcrStatus('complete')).toBe(false);
		expect(shouldPollOcrStatus('failed')).toBe(false);
		expect(describeAttachmentOcrStatus('complete')).toBe('Ready');
		expect(describeAttachmentOcrStatus('failed')).toBe('Ready');
		expect(describeAttachmentOcrStatus('processing')).toBe('Ready · reading text');
		expect(describeAttachmentOcrStatus('unknown')).toBe('Ready · reading text');
	});

	it('detects duplicate checksums excluding the current attachment', () => {
		const attachments = [
			makeAttachment({ id: 'a', checksumSha256: 'same' }),
			makeAttachment({ id: 'b', checksumSha256: 'other' })
		];
		expect(hasDuplicateAttachmentChecksum(attachments, 'c', 'same')).toBe(true);
		expect(hasDuplicateAttachmentChecksum(attachments, 'a', 'same')).toBe(false);
	});

	it('converts ready onto and temporary attachments into stream refs', () => {
		const ontoRef = imageAttachmentToRef(makeAttachment(), 0, {
			includePreviewUrl: true,
			projectId: 'fallback-project'
		});
		expect(ontoRef).toMatchObject({
			attachment_kind: 'onto_asset',
			media_type: 'image',
			asset_id: 'asset-1',
			project_id: 'project-1',
			display_order: 0,
			metadata: { preview_url: '/api/onto/assets/asset-1/render?width=160' }
		});

		const tempRef = imageAttachmentToRef(
			makeAttachment({
				attachmentKind: 'temporary_file',
				projectId: null,
				assetId: 'temp-1',
				storagePath: 'users/user-1/chat-temp/temp-1/original.png',
				ocrStatus: 'skipped'
			}),
			1,
			{ includePreviewUrl: true }
		);
		expect(tempRef).toMatchObject({
			attachment_kind: 'temporary_file',
			temporary_attachment_id: 'temp-1',
			project_id: null,
			metadata: { preview_url: 'blob:screenshot' }
		});
	});
});

describe('AttachmentController — draft validation and refs', () => {
	it('ignores file handling outside the browser', () => {
		const h = createHarness();
		h.state.isBrowser = false;
		h.controller.handleFiles([makeFile()]);
		expect(h.controller.imageAttachments).toEqual([]);
		expect(h.fetchImpl).not.toHaveBeenCalled();
	});

	it('reports unsupported files and keeps the original selected file list filtering in the controller', () => {
		const h = createHarness();
		const pdf = makeFile('brief.pdf', 'application/pdf');
		h.controller.handleFiles([pdf]);
		expect(h.toastError).toHaveBeenCalledWith('Drop an image file to attach it.');
		expect(h.controller.imageAttachments).toEqual([]);
	});

	it('adds image files up to the attachment limit and reports skipped unsupported files', () => {
		const h = createHarness();
		h.fetchImpl.mockResolvedValue(
			jsonResponse({
				data: {
					asset: {
						id: 'asset-1',
						project_id: null,
						kind: 'temporary_file',
						storage_bucket: 'onto-assets',
						storage_path: 'users/user-1/chat-temp/asset-1/original.png',
						ocr_status: 'skipped',
						expires_at: '2026-06-23T00:00:00Z'
					},
					upload: { signed_url: 'https://upload.local', path: 'path', token: 'token' }
				}
			})
		);

		h.controller.handleFiles([makeFile('a.png'), makeFile('notes.txt', 'text/plain')]);

		expect(h.toastError).toHaveBeenCalledWith(
			'Only image files can be attached here; unsupported files were skipped.'
		);
		expect(h.controller.imageAttachments).toHaveLength(1);
		expect(h.controller.imageAttachments[0]).toMatchObject({
			id: 'attachment-1',
			fileName: 'a.png',
			previewUrl: 'blob:a.png:1',
			status: 'hashing'
		});
	});

	it('rejects files above the 25MB limit', () => {
		const h = createHarness();
		const huge = makeFile('huge.png', 'image/png', 25 * 1024 * 1024 + 1);
		h.controller.handleFiles([huge]);
		expect(h.toastError).toHaveBeenCalledWith('huge.png exceeds the 25MB limit.');
		expect(h.controller.imageAttachments).toEqual([]);
	});

	it('attaches existing project images and rejects duplicate assets', () => {
		const h = createHarness();
		const attached = h.controller.attachExistingImage(makeAsset({ ocr_status: 'processing' }));
		expect(attached).toBe(true);
		expect(h.controller.imageAttachments[0]).toMatchObject({
			id: 'attachment-1',
			assetId: 'asset-1',
			status: 'ready',
			statusLabel: 'Ready · reading text',
			previewUrl: '/api/onto/assets/asset-1/render?width=160'
		});

		const duplicate = h.controller.attachExistingImage(makeAsset());
		expect(duplicate).toBe(false);
		expect(h.toastError).toHaveBeenCalledWith('This image is already attached to the draft.');
		expect(h.controller.imageAttachments).toHaveLength(1);
	});

	it('enforces the attachment limit for existing images', () => {
		const h = createHarness();
		h.controller.imageAttachments = Array.from(
			{ length: AGENT_CHAT_MAX_IMAGE_ATTACHMENTS },
			(_, index) => makeAttachment({ id: `attachment-${index}`, assetId: `asset-${index}` })
		);
		expect(h.controller.attachExistingImage(makeAsset({ id: 'extra-asset' }))).toBe(false);
		expect(h.toastError).toHaveBeenCalledWith(
			`Attach up to ${AGENT_CHAT_MAX_IMAGE_ATTACHMENTS} images per message.`
		);
	});

	it('builds ready refs and excludes pending or failed attachments', () => {
		const h = createHarness();
		h.controller.imageAttachments = [
			makeAttachment({ id: 'ready', status: 'ready', assetId: 'asset-ready' }),
			makeAttachment({ id: 'deduped', status: 'deduped', assetId: 'asset-deduped' }),
			makeAttachment({ id: 'uploading', status: 'uploading', assetId: 'asset-uploading' }),
			makeAttachment({ id: 'error', status: 'error', assetId: 'asset-error' })
		];

		const refs = h.controller.buildReadyRefs(false);
		expect(refs.map((ref) => ref.asset_id)).toEqual(['asset-ready', 'asset-deduped']);
		expect(refs.every((ref) => ref.metadata === null)).toBe(true);

		const optimisticRefs = h.controller.buildReadyRefs(true);
		expect(optimisticRefs[0]?.metadata).toEqual({
			preview_url: '/api/onto/assets/asset-ready/render?width=160'
		});
	});

	it('revokes local preview URLs on remove and cleanup, but not on clearDraft/restoreDraft', () => {
		const h = createHarness();
		h.fetchImpl.mockResolvedValue(
			jsonResponse({
				data: {
					asset: {
						id: 'temp-1',
						project_id: null,
						kind: 'temporary_file',
						storage_bucket: 'onto-assets',
						storage_path: 'users/user-1/chat-temp/temp-1/original.png',
						ocr_status: 'skipped'
					},
					upload: { signed_url: 'https://upload.local', path: 'path', token: 'token' }
				}
			})
		);
		h.controller.handleFiles([makeFile('first.png')]);
		const snapshot = h.controller.imageAttachments;

		h.controller.clearDraft();
		expect(h.revokeObjectUrl).not.toHaveBeenCalled();
		expect(h.controller.imageAttachments).toEqual([]);

		h.controller.restoreDraft(snapshot);
		h.controller.remove(snapshot[0]!.id);
		expect(h.revokeObjectUrl).toHaveBeenCalledWith('blob:first.png:1');
	});
});

describe('AttachmentController — upload lifecycle', () => {
	it('uploads temporary images and marks them ready without OCR polling', async () => {
		const h = createHarness();
		h.state.projectId = null;
		h.fetchImpl.mockResolvedValueOnce(
			jsonResponse({
				data: {
					asset: {
						id: 'temp-asset',
						project_id: null,
						kind: 'temporary_file',
						storage_bucket: 'onto-assets',
						storage_path: 'users/user-1/chat-temp/temp-asset/original.png',
						ocr_status: 'skipped',
						expires_at: '2026-06-23T00:00:00Z'
					},
					upload: { signed_url: 'https://upload.local', path: 'path', token: 'token' }
				}
			})
		);

		h.controller.handleFiles([makeFile('temp.png')]);

		await vi.waitFor(() => {
			expect(h.controller.imageAttachments[0]?.status).toBe('ready');
		});
		expect(h.uploadFileToSignedStorageUrl).toHaveBeenCalledTimes(1);
		expect(h.controller.imageAttachments[0]).toMatchObject({
			attachmentKind: 'temporary_file',
			assetId: 'temp-asset',
			projectId: null,
			storagePath: 'users/user-1/chat-temp/temp-asset/original.png',
			ocrStatus: 'skipped'
		});
		const refs = h.controller.buildReadyRefs(true);
		expect(refs[0]).toMatchObject({
			attachment_kind: 'temporary_file',
			temporary_attachment_id: 'temp-asset',
			metadata: { preview_url: 'blob:temp.png:1' }
		});
	});

	it('queues OCR for uploaded project images and applies the completed asset snapshot', async () => {
		const h = createHarness();
		h.fetchImpl
			.mockResolvedValueOnce(
				jsonResponse({
					data: {
						asset: {
							id: 'asset-uploaded',
							project_id: 'project-1',
							kind: 'image',
							storage_bucket: 'onto-assets',
							storage_path: 'projects/project-1/assets/asset-uploaded/original.png',
							ocr_status: 'pending'
						},
						upload: {
							signed_url: 'https://upload.local',
							path: 'projects/project-1/assets/asset-uploaded/original.png',
							token: 'token'
						}
					}
				})
			)
			.mockResolvedValueOnce(
				jsonResponse({
					data: {
						asset: {
							id: 'asset-uploaded',
							project_id: 'project-1',
							storage_bucket: 'onto-assets',
							storage_path: 'projects/project-1/assets/asset-uploaded/original.png',
							ocr_status: 'complete',
							extraction_summary: 'Summary text',
							extracted_text: 'Full extracted text'
						}
					}
				})
			);

		h.controller.handleFiles([makeFile('project.png')]);

		await vi.waitFor(() => {
			expect(h.controller.imageAttachments[0]?.statusLabel).toBe('Ready');
		});
		expect(h.fetchImpl).toHaveBeenNthCalledWith(2, '/api/onto/assets/asset-uploaded/complete', {
			method: 'POST'
		});
		expect(h.controller.imageAttachments[0]).toMatchObject({
			status: 'ready',
			attachmentKind: 'onto_asset',
			assetId: 'asset-uploaded',
			extractionSummary: 'Summary text',
			extractedTextPreview: 'Full extracted text'
		});
	});

	it('drops the same photo attached twice instead of leaving a card that blocks sending', async () => {
		const toastInfo = vi.fn();
		const h = createHarness({ toastInfo });
		h.computeSha256.mockResolvedValue('same-checksum');
		h.controller.imageAttachments = [
			makeAttachment({ id: 'existing', checksumSha256: 'same-checksum' })
		];

		h.controller.handleFiles([makeFile('duplicate.png')]);

		await vi.waitFor(() => {
			expect(h.controller.imageAttachments.map((item) => item.id)).toEqual(['existing']);
		});
		expect(h.fetchImpl).not.toHaveBeenCalled();
		expect(toastInfo).toHaveBeenCalledWith('That photo is already attached.');
		expect(h.controller.hasPendingOrFailedImageAttachments).toBe(false);
	});

	it.each([
		{ deduped: false, expectCleanup: true },
		{ deduped: true, expectCleanup: false }
	])(
		'cleans up only a row this request created when the upload fails (deduped=$deduped)',
		async ({ deduped, expectCleanup }) => {
			const h = createHarness();
			h.uploadFileToSignedStorageUrl.mockRejectedValueOnce(new Error('network down'));
			h.fetchImpl
				.mockResolvedValueOnce(
					jsonResponse({
						data: {
							asset: {
								id: 'asset-empty',
								project_id: 'project-1',
								kind: 'image',
								storage_bucket: 'onto-assets',
								storage_path: 'projects/project-1/assets/asset-empty/original.png',
								ocr_status: 'pending'
							},
							deduped,
							upload: {
								signed_url: 'https://upload.local',
								path: 'projects/project-1/assets/asset-empty/original.png',
								token: 'token'
							}
						}
					})
				)
				.mockResolvedValue(jsonResponse({ data: { deleted: true } }));

			h.controller.handleFiles([makeFile('flaky.png')]);

			await vi.waitFor(() => {
				expect(h.controller.imageAttachments[0]?.status).toBe('error');
			});
			const deleteCalls = h.fetchImpl.mock.calls.filter(
				([, init]) => (init as RequestInit | undefined)?.method === 'DELETE'
			);
			expect(deleteCalls).toEqual(
				expectCleanup ? [['/api/onto/assets/asset-empty', { method: 'DELETE' }]] : []
			);
			expect(h.toastError).toHaveBeenCalledWith('network down');
		}
	);

	it('surfaces upload creation failures on the attachment and through toast', async () => {
		const h = createHarness();
		h.fetchImpl.mockResolvedValueOnce(jsonResponse({ error: 'Quota exceeded' }, false));

		h.controller.handleFiles([makeFile('quota.png')]);

		await vi.waitFor(() => {
			expect(h.controller.imageAttachments[0]?.status).toBe('error');
		});
		expect(h.controller.imageAttachments[0]).toMatchObject({
			statusLabel: 'Upload failed',
			error: 'Quota exceeded'
		});
		expect(h.toastError).toHaveBeenCalledWith('Quota exceeded');
	});
});

describe('AttachmentController — OCR polling', () => {
	it('polls draft attachments and updates matching optimistic message attachments', async () => {
		vi.useFakeTimers();
		const h = createHarness();
		h.state.messages = [
			{
				id: 'message-1',
				type: 'user',
				role: 'user',
				content: 'Attached 1 image',
				timestamp: new Date(),
				attachments: [
					{
						attachment_kind: 'onto_asset',
						media_type: 'image',
						asset_id: 'asset-1',
						project_id: 'project-1',
						ocr_status: 'pending',
						metadata: null
					} satisfies ChatAttachmentRef
				]
			} as UIMessage
		];
		h.fetchImpl.mockResolvedValue(
			jsonResponse({
				data: {
					asset: {
						id: 'asset-1',
						original_filename: 'updated.png',
						content_type: 'image/png',
						file_size_bytes: 2048,
						width: 640,
						height: 480,
						checksum_sha256: 'updated-checksum',
						ocr_status: 'complete',
						extraction_summary: 'OCR done',
						extracted_text: 'OCR done with full text'
					}
				}
			})
		);

		h.controller.attachExistingImage(makeAsset({ id: 'asset-1', ocr_status: 'processing' }));

		await vi.advanceTimersByTimeAsync(AGENT_CHAT_OCR_POLL_INITIAL_DELAY_MS);

		expect(h.controller.imageAttachments[0]).toMatchObject({
			statusLabel: 'Ready',
			ocrStatus: 'complete',
			extractionSummary: 'OCR done',
			extractedTextPreview: 'OCR done with full text'
		});
		expect(h.state.messages[0]?.attachments?.[0]).toMatchObject({
			file_name: 'updated.png',
			ocr_status: 'complete',
			extraction_summary: 'OCR done',
			extracted_text_preview: 'OCR done with full text',
			metadata: { preview_url: '/api/onto/assets/asset-1/render?width=160' }
		});
	});

	it('polls persisted message attachments independently of draft state', async () => {
		vi.useFakeTimers();
		const h = createHarness();
		h.state.messages = [
			{
				id: 'message-1',
				type: 'user',
				role: 'user',
				content: 'Attached 1 image',
				timestamp: new Date(),
				attachments: [
					{
						attachment_kind: 'onto_asset',
						media_type: 'image',
						asset_id: 'asset-1',
						project_id: 'project-1',
						ocr_status: 'pending',
						metadata: null
					} satisfies ChatAttachmentRef
				]
			} as UIMessage
		];
		h.fetchImpl.mockResolvedValue(
			jsonResponse({
				data: {
					asset: {
						id: 'asset-1',
						ocr_status: 'complete',
						extraction_summary: 'Ready',
						extracted_text: 'Ready full text'
					}
				}
			})
		);

		h.controller.scheduleMessageOcrPoll('message-1', 'asset-1', 'pending');

		await vi.advanceTimersByTimeAsync(AGENT_CHAT_OCR_POLL_INITIAL_DELAY_MS);

		expect(h.state.messages[0]?.attachments?.[0]).toMatchObject({
			ocr_status: 'complete',
			extraction_summary: 'Ready',
			extracted_text_preview: 'Ready full text'
		});
	});

	it('cleanup clears pending OCR timers and revokes tracked preview URLs', async () => {
		vi.useFakeTimers();
		const h = createHarness();
		h.fetchImpl.mockResolvedValue(jsonResponse({ data: { asset: { id: 'asset-1' } } }));
		h.controller.attachExistingImage(makeAsset({ id: 'asset-1', ocr_status: 'processing' }));
		h.controller.handleFiles([makeFile('local.png')]);

		h.controller.cleanup();
		await vi.advanceTimersByTimeAsync(AGENT_CHAT_OCR_POLL_INITIAL_DELAY_MS);

		expect(h.fetchImpl).not.toHaveBeenCalled();
		expect(h.revokeObjectUrl).toHaveBeenCalledWith('blob:local.png:1');
		expect(h.controller.imageAttachments).toEqual([]);
	});

	it('cleanup invalidates OCR polls that are already in flight', async () => {
		vi.useFakeTimers();
		const h = createHarness();
		h.state.messages = [
			{
				id: 'message-1',
				type: 'user',
				role: 'user',
				content: 'Attached 1 image',
				timestamp: new Date(),
				attachments: [
					{
						attachment_kind: 'onto_asset',
						media_type: 'image',
						asset_id: 'asset-1',
						project_id: 'project-1',
						ocr_status: 'pending',
						metadata: null
					} satisfies ChatAttachmentRef
				]
			} as UIMessage
		];
		let resolveFetch: (response: Response) => void = () => {};
		h.fetchImpl.mockReturnValue(
			new Promise<Response>((resolve) => {
				resolveFetch = resolve;
			})
		);

		h.controller.scheduleMessageOcrPoll('message-1', 'asset-1', 'pending');
		await vi.advanceTimersByTimeAsync(AGENT_CHAT_OCR_POLL_INITIAL_DELAY_MS);
		expect(h.fetchImpl).toHaveBeenCalledTimes(1);

		h.controller.cleanup();
		resolveFetch(
			jsonResponse({
				data: {
					asset: {
						id: 'asset-1',
						ocr_status: 'complete',
						extraction_summary: 'Should not apply',
						extracted_text: 'Should not apply'
					}
				}
			})
		);
		await Promise.resolve();
		await Promise.resolve();

		const attachment = h.state.messages[0]?.attachments?.[0];
		expect(attachment?.ocr_status).toBe('pending');
		expect(attachment?.extraction_summary).toBeUndefined();
		expect(attachment?.extracted_text_preview).toBeUndefined();
	});
});

describe('AttachmentController — photos never sent do not stay in the project', () => {
	function freshUploadResponses(h: ReturnType<typeof createHarness>, assetId = 'asset-fresh') {
		h.fetchImpl.mockImplementation(async (url: string, init?: RequestInit) => {
			if (url === '/api/agent/chat-attachments') {
				return jsonResponse({
					data: {
						asset: {
							id: assetId,
							project_id: 'project-1',
							kind: 'image',
							storage_bucket: 'onto-assets',
							storage_path: `projects/project-1/assets/${assetId}/original.png`,
							ocr_status: 'pending'
						},
						deduped: false,
						upload: { signed_url: 'https://upload.local', path: 'p', token: 't' }
					}
				});
			}
			if (url.endsWith('/complete')) {
				return jsonResponse({
					data: {
						asset: { id: assetId, project_id: 'project-1', ocr_status: 'complete' }
					}
				});
			}
			if (init?.method === 'DELETE') return jsonResponse({ data: { deleted: true } });
			return jsonResponse({ data: { asset: { id: assetId, ocr_status: 'complete' } } });
		});
	}
	const deletes = (h: ReturnType<typeof createHarness>) =>
		h.fetchImpl.mock.calls
			.filter(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE')
			.map(([url]) => url);

	it('deletes a photo uploaded for this draft when it is removed', async () => {
		const h = createHarness();
		freshUploadResponses(h);
		h.controller.handleFiles([makeFile('a.png')]);
		await vi.waitFor(() => expect(h.controller.imageAttachments[0]?.status).toBe('ready'));

		h.controller.remove('attachment-1');

		expect(deletes(h)).toEqual(['/api/onto/assets/asset-fresh']);
	});

	it('deletes unsent draft photos when the chat closes, but keeps sent ones', async () => {
		const h = createHarness();
		freshUploadResponses(h);
		h.controller.handleFiles([makeFile('a.png')]);
		await vi.waitFor(() => expect(h.controller.imageAttachments[0]?.status).toBe('ready'));

		// Sent: the photo now belongs to the project.
		h.controller.clearDraft();
		h.controller.cleanup();
		expect(deletes(h)).toEqual([]);

		const h2 = createHarness();
		freshUploadResponses(h2, 'asset-unsent');
		h2.controller.handleFiles([makeFile('b.png')]);
		await vi.waitFor(() => expect(h2.controller.imageAttachments[0]?.status).toBe('ready'));
		h2.controller.cleanup();
		expect(deletes(h2)).toEqual(['/api/onto/assets/asset-unsent']);
	});

	it('a failed send hands its photos back as draft photos again', async () => {
		const h = createHarness();
		freshUploadResponses(h);
		h.controller.handleFiles([makeFile('a.png')]);
		await vi.waitFor(() => expect(h.controller.imageAttachments[0]?.status).toBe('ready'));
		const snapshot = h.controller.imageAttachments;

		h.controller.clearDraft();
		h.controller.restoreDraft(snapshot);
		h.controller.remove('attachment-1');

		expect(deletes(h)).toEqual(['/api/onto/assets/asset-fresh']);
	});

	it('never deletes a photo picked from the project or matched to an earlier upload', async () => {
		const h = createHarness();
		h.controller.attachExistingImage(makeAsset());
		h.controller.remove('attachment-1');

		h.fetchImpl.mockResolvedValueOnce(
			jsonResponse({
				data: {
					asset: {
						id: 'asset-old',
						project_id: 'project-1',
						kind: 'image',
						ocr_status: 'complete'
					},
					deduped: true,
					upload: null
				}
			})
		);
		h.controller.handleFiles([makeFile('again.png')]);
		await vi.waitFor(() => expect(h.controller.imageAttachments[0]?.status).toBe('deduped'));
		h.controller.remove(h.controller.imageAttachments[0]!.id);

		expect(deletes(h)).toEqual([]);
	});

	it('removing a photo mid-upload deletes it and never starts reading its text', async () => {
		const h = createHarness();
		freshUploadResponses(h);
		let finishUpload!: () => void;
		h.uploadFileToSignedStorageUrl.mockImplementationOnce(
			() => new Promise<void>((resolve) => (finishUpload = resolve))
		);
		h.controller.handleFiles([makeFile('a.png')]);
		await vi.waitFor(() => expect(h.uploadFileToSignedStorageUrl).toHaveBeenCalled());

		h.controller.remove('attachment-1');
		finishUpload();

		await vi.waitFor(() => expect(deletes(h)).toEqual(['/api/onto/assets/asset-fresh']));
		expect(h.fetchImpl.mock.calls.some(([url]) => String(url).endsWith('/complete'))).toBe(
			false
		);
	});
});

describe('AttachmentController — stuck states', () => {
	it('a stalled upload stops blocking: removing it lets the next photo upload', async () => {
		const h = createHarness();
		h.computeSha256.mockImplementation(async (file: File) => `sum-${file.name}`);
		let n = 0;
		h.fetchImpl.mockImplementation(async (url: string) => {
			if (url === '/api/agent/chat-attachments') {
				n += 1;
				return jsonResponse({
					data: {
						asset: {
							id: `asset-${n}`,
							project_id: null,
							kind: 'temporary_file',
							ocr_status: 'skipped'
						},
						upload: { signed_url: 'https://upload.local', path: 'p', token: 't' }
					}
				});
			}
			return jsonResponse({ data: {} });
		});
		// The first two uploads hang forever (a phone on a dead connection).
		h.uploadFileToSignedStorageUrl
			.mockImplementationOnce(() => new Promise<void>(() => {}))
			.mockImplementationOnce(() => new Promise<void>(() => {}));

		h.controller.handleFiles([makeFile('1.png'), makeFile('2.png'), makeFile('3.png')]);
		await vi.waitFor(() => expect(h.uploadFileToSignedStorageUrl).toHaveBeenCalledTimes(2));
		expect(h.controller.imageAttachments[2]?.status).toBe('hashing');

		h.controller.remove('attachment-1');

		await vi.waitFor(() =>
			expect(h.controller.imageAttachments.find((a) => a.id === 'attachment-3')?.status).toBe(
				'ready'
			)
		);
	});

	it('a stalled upload turns into a clear failure instead of spinning forever', async () => {
		vi.useFakeTimers();
		const h = createHarness({ setTimeoutImpl: setTimeout, clearTimeoutImpl: clearTimeout });
		h.fetchImpl.mockResolvedValue(
			jsonResponse({
				data: {
					asset: {
						id: 'asset-t',
						project_id: null,
						kind: 'temporary_file',
						ocr_status: 'skipped'
					},
					upload: { signed_url: 'https://upload.local', path: 'p', token: 't' }
				}
			})
		);
		h.uploadFileToSignedStorageUrl.mockImplementationOnce(() => new Promise<void>(() => {}));

		h.controller.handleFiles([makeFile('slow.png')]);
		await vi.waitFor(() => expect(h.uploadFileToSignedStorageUrl).toHaveBeenCalled());
		await vi.advanceTimersByTimeAsync(AGENT_CHAT_UPLOAD_STALL_MS + 10);

		expect(h.controller.imageAttachments[0]).toMatchObject({ status: 'error' });
		expect(h.controller.imageAttachments[0]?.error).toMatch(/taking too long/);
	});

	it('an old project photo whose upload never finished shows a clear error, not "ready"', async () => {
		const h = createHarness();
		h.fetchImpl.mockResolvedValueOnce(
			jsonResponse({ error: 'Uploaded file not found in storage' }, false)
		);

		h.controller.attachExistingImage(makeAsset({ id: 'asset-broken', ocr_status: 'pending' }));
		expect(h.controller.hasSendableImageAttachments).toBe(false);

		await vi.waitFor(() => expect(h.controller.imageAttachments[0]?.status).toBe('error'));
		expect(h.fetchImpl).toHaveBeenCalledWith('/api/onto/assets/asset-broken/complete', {
			method: 'POST'
		});
		expect(h.controller.imageAttachments[0]?.error).toMatch(/never finished uploading/);
	});

	it('an old project photo whose text was never read is checked, then ready', async () => {
		const h = createHarness();
		h.fetchImpl
			.mockResolvedValueOnce(
				jsonResponse({
					data: { asset: { id: 'asset-1', ocr_status: 'pending' }, queued: true }
				})
			)
			.mockResolvedValue(
				jsonResponse({ data: { asset: { id: 'asset-1', ocr_status: 'pending' } } })
			);

		h.controller.attachExistingImage(makeAsset({ ocr_status: 'pending' }));

		await vi.waitFor(() => expect(h.controller.imageAttachments[0]?.status).toBe('ready'));
		expect(h.controller.imageAttachments[0]?.statusLabel).toBe('Ready · reading text');
		expect(h.controller.hasSendableImageAttachments).toBe(true);
	});
});

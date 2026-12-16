// apps/web/src/routes/api/agent/v2/turns/worker-admission-schema.ts
//
// Request-envelope schema for the worker turn admission route, extracted from
// +server.ts to keep the route under the route-size-guard limit.
import { z } from 'zod';
import type { ChatAttachmentRef } from '@buildos/shared-types';
import { normalizeFastContextType } from '$lib/services/agentic-chat-v2/scope';
import {
	CHAT_ATTACHED_FILES_MAX,
	CHAT_ATTACHED_FILE_KINDS,
	CHAT_ATTACHED_FILE_NAME_MAX_CHARS,
	type ChatAttachedFileV1
} from '$lib/services/agentic-chat-v2/saved-texts/attached-files';

const canonicalText = (maximum: number) =>
	z
		.string()
		.min(1)
		.max(maximum)
		.refine((value) => value === value.trim(), 'Value must not have surrounding whitespace');
const nullableUuid = z
	.string()
	.uuid()
	.transform((value) => value.toLowerCase())
	.nullable();
// Continuity is now read server-side from the session's committed turn events.
// Tabs opened before that change still send their copy; accept and drop it so
// an optional recall packet can never block a user's message.
const ignoredClientLastTurnContext = z
	.unknown()
	.optional()
	.transform(() => undefined);
const projectFocusSchema = z
	.object({
		focusType: z.enum([
			'project-wide',
			'task',
			'goal',
			'plan',
			'document',
			'milestone',
			'risk',
			'requirement'
		]),
		focusEntityId: nullableUuid,
		focusEntityName: z.string().max(1000).nullable(),
		projectId: z
			.string()
			.uuid()
			.transform((value) => value.toLowerCase()),
		projectName: z.string().min(1).max(1000)
	})
	.strict();
// A chat about one knowledge entry (a person, an organization…). Only the id: the server loads
// the entry with the user's own access, so a name or kind from the browser is never trusted.
const knowledgeFocusSchema = z
	.object({
		entityId: z
			.string()
			.uuid()
			.transform((value) => value.toLowerCase())
	})
	.strict();
// Guided search: knowledge entries the user ticked under a search result before sending. Only
// ids, for the same reason; the cap matches KNOWLEDGE_SELECTION_MAX.
const knowledgeSelectionSchema = z
	.object({
		entityIds: z
			.array(
				z
					.string()
					.uuid()
					.transform((value) => value.toLowerCase())
			)
			.min(1)
			.max(12)
	})
	.strict();
const projectAttachmentSchema = z
	.object({
		attachmentKind: z.literal('onto_asset'),
		mediaType: z.literal('image'),
		assetId: z
			.string()
			.uuid()
			.transform((value) => value.toLowerCase()),
		projectId: nullableUuid.optional().default(null),
		displayOrder: z.number().int().min(0).max(100).optional()
	})
	.strict()
	.transform(
		(value): ChatAttachmentRef => ({
			attachment_kind: 'onto_asset',
			media_type: 'image',
			asset_id: value.assetId,
			project_id: value.projectId,
			display_order: value.displayOrder
		})
	);
const temporaryAttachmentSchema = z
	.object({
		attachmentKind: z.literal('temporary_file'),
		mediaType: z.literal('image'),
		temporaryAttachmentId: canonicalText(256),
		storageBucket: canonicalText(128),
		storagePath: canonicalText(2048),
		fileName: z.string().max(1024).nullable().optional().default(null),
		contentType: canonicalText(256),
		fileSizeBytes: z
			.number()
			.int()
			.positive()
			.max(100 * 1024 * 1024),
		width: z.number().int().positive().max(100_000).nullable().optional().default(null),
		height: z.number().int().positive().max(100_000).nullable().optional().default(null),
		checksumSha256: z
			.string()
			.regex(/^[0-9a-f]{64}$/)
			.nullable()
			.optional()
			.default(null),
		expiresAt: z.string().datetime().nullable().optional().default(null),
		displayOrder: z.number().int().min(0).max(100).optional()
	})
	.strict()
	.transform(
		(value): ChatAttachmentRef => ({
			attachment_kind: 'temporary_file',
			media_type: 'image',
			temporary_attachment_id: value.temporaryAttachmentId,
			storage_bucket: value.storageBucket,
			storage_path: value.storagePath,
			file_name: value.fileName,
			content_type: value.contentType,
			file_size_bytes: value.fileSizeBytes,
			width: value.width,
			height: value.height,
			checksum_sha256: value.checksumSha256,
			expires_at: value.expiresAt,
			display_order: value.displayOrder,
			role: 'analysis_target'
		})
	);
// Tasker 178: the files the composer put into this message (name, kind, and a PDF's saved
// file id). It comes from what the composer did, never from the message text. Optional:
// a body without it admits exactly as before.
const attachedFileSchema = z
	.object({
		name: z.string().min(1).max(CHAT_ATTACHED_FILE_NAME_MAX_CHARS),
		kind: z.enum(CHAT_ATTACHED_FILE_KINDS),
		assetId: z
			.string()
			.uuid()
			.transform((value) => value.toLowerCase())
			.optional()
	})
	.strict()
	.transform(
		(value): ChatAttachedFileV1 => ({
			name: value.name,
			kind: value.kind,
			...(value.assetId ? { assetId: value.assetId } : {})
		})
	);
export const workerAdmissionRequestSchema = z
	.object({
		// Retired: nothing mints a transport lease any more, and admission always
		// resolves the transport decision inline. A token is rejected like any
		// unknown field; only an absent or null value parses (to null, unread).
		// TODO: drop this key once worker-transport-client.test.ts and
		// agentic-e2e/harness/worker-client.test.ts stop asserting it parses to null.
		leaseToken: z.null().optional().default(null),
		clientTurnId: canonicalText(256),
		streamRunId: canonicalText(256),
		sessionId: nullableUuid.optional().default(null),
		context: z
			.object({
				type: z.enum([
					'global',
					'project',
					'calendar',
					'daily_brief',
					'general',
					'project_create',
					'daily_brief_update',
					'ontology'
				]),
				entityId: nullableUuid,
				projectId: nullableUuid
			})
			.strict()
			.transform((context) => ({
				...context,
				type: normalizeFastContextType(context.type)
			})),
		message: z.string().max(100_000),
		attachments: z
			.array(z.union([projectAttachmentSchema, temporaryAttachmentSchema]))
			.max(16)
			.optional()
			.default([]),
		attachedFiles: z.array(attachedFileSchema).max(CHAT_ATTACHED_FILES_MAX).optional(),
		projectFocus: projectFocusSchema.nullable().optional().default(null),
		knowledgeFocus: knowledgeFocusSchema.nullable().optional().default(null),
		knowledgeSelection: knowledgeSelectionSchema.nullable().optional().default(null),
		lastTurnContext: ignoredClientLastTurnContext,
		voiceNoteGroupId: nullableUuid.optional().default(null),
		preparedPromptKey: canonicalText(2048).nullable().optional().default(null),
		// Tasker 86: a request only. The server switch, cohort, and shape decide
		// whether it is admitted as a raw v4 project review.
		publishedSpecialist: z
			.object({
				draftId: z.string().uuid(),
				version: z.number().int().min(1).max(50),
				snapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
				selectionDecisionId: z.string().uuid().optional(),
				// Evidence the user curated in Workflow Lab; validated by the context finder.
				contextPlan: z.unknown().optional()
			})
			.strict()
			.nullable()
			.optional(),
		reviewIntent: z
			.enum(['project_review', 'document_organization'])
			.nullable()
			.optional()
			.default(null),
		// The skill a chat launch named ("Try in BuildOS"), sent on the launch's
		// first turn. A request only: preparation preloads it after it resolves
		// in the skill registry and ignores anything else.
		requestedSkillId: canonicalText(128).nullable().optional().default(null)
	})
	.strict()
	.superRefine((value, context) => {
		if (value.reviewIntent && (value.knowledgeFocus || value.knowledgeSelection)) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['reviewIntent'],
				message: 'Project reviews do not support knowledge entry focus or selection'
			});
		}
		if (value.publishedSpecialist && value.reviewIntent !== 'document_organization') {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['publishedSpecialist'],
				message: 'A published specialist requires document organization review'
			});
		}
		if (
			value.context.type === 'project' &&
			(!value.context.entityId ||
				!value.context.projectId ||
				value.context.entityId !== value.context.projectId)
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['context'],
				message: 'Project context must identify one exact project'
			});
		}
		if (value.projectFocus && value.projectFocus.projectId !== value.context.projectId) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['projectFocus', 'projectId'],
				message: 'Project focus must match the admitted context'
			});
		}
	});

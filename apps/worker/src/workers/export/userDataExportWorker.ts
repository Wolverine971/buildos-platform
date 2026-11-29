// apps/worker/src/workers/export/userDataExportWorker.ts
//
// Queue job 'user_data_export' (Settings → Your data → Download my data). Builds
// the user's zip (exportContent.ts), uploads it in parts no larger than the
// Storage object limit to the private user-exports bucket, and marks the
// user_data_exports row ready through complete_user_data_export(), which starts
// the 7-day download window. A failed attempt settles its claim before removing
// any objects, so a lost completion response cannot erase a published archive.
//
// An account being deleted is never exported: users.deletion_status is checked
// before anything is read and again right before each part is uploaded.
import { randomUUID } from 'node:crypto';
import {
	type UserDataExportJobMetadata,
	isValidUUID,
	userDataExportObjectPath
} from '@buildos/shared-types';
import { supabase } from '../../lib/supabase';
import { PermanentQueueError } from '../../lib/queueErrors';
import type { ProcessingJob } from '../../lib/supabaseQueue';
import { PartedZipWriter } from './exportArchive';
import {
	EXPORT_STAGES,
	type ExportCounts,
	type ExportDb,
	ExportError,
	type ExportStage,
	buildUserDataExport
} from './exportContent';

export { userDataExportObjectPath };

export const USER_DATA_EXPORT_JOB = 'user_data_export' as const;
export const USER_DATA_EXPORT_BUCKET = 'user-exports';

// The bucket allows 50 MiB per object (20260924190300); parts stay under it.
const DEFAULT_PART_MAX_BYTES = 40 * 1024 * 1024;

export function userDataExportPartMaxBytes(): number {
	const configured = Number.parseInt(process.env.USER_DATA_EXPORT_PART_MAX_BYTES ?? '', 10);
	return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_PART_MAX_BYTES;
}

export type UserDataExportResult =
	| { success: true; exportId: string; partCount: number; byteSize: number; counts: ExportCounts }
	| { success: false; exportId: string; skipped: true; reason: string };

function errorCode(error: unknown): string {
	if (error instanceof ExportError) return error.code;
	return 'unexpected';
}

async function assertAccountNotDeleting(db: ExportDb, userId: string): Promise<void> {
	const { data, error } = await db
		.from('users')
		.select('deletion_status')
		.eq('id', userId)
		.maybeSingle();
	if (error) throw new ExportError('load_account_failed');
	if (!data) throw new ExportError('account_not_found');
	if (data.deletion_status !== null && data.deletion_status !== 'none') {
		throw new ExportError('account_deletion_pending');
	}
}

export async function processUserDataExportJob(
	job: ProcessingJob<UserDataExportJobMetadata>,
	deps: { db?: ExportDb; partMaxBytes?: number } = {}
): Promise<UserDataExportResult> {
	const db = deps.db ?? (supabase as unknown as ExportDb);
	const { exportId, userId } = job.data ?? ({} as Partial<UserDataExportJobMetadata>);
	if (
		typeof exportId !== 'string' ||
		!isValidUUID(exportId) ||
		typeof userId !== 'string' ||
		!isValidUUID(userId) ||
		userId !== job.userId
	) {
		throw new PermanentQueueError(
			'invalid_metadata',
			'user_data_export needs its export and user'
		);
	}

	const { data: row, error: rowError } = await db
		.from('user_data_exports')
		.select('status, storage_path')
		.eq('id', exportId)
		.eq('user_id', userId)
		.maybeSingle();
	if (rowError) throw new Error('user_data_export row unreadable');
	if (!row) throw new PermanentQueueError('export_not_found', 'user_data_export row missing');
	if (row.status === 'failed')
		throw new PermanentQueueError('export_failed', 'user data export previously failed');
	if (row.status !== 'queued' && row.status !== 'running') {
		return { success: false, exportId, skipped: true, reason: row.status };
	}

	const attemptId = row.status === 'running' ? randomUUID() : undefined;
	const firstPath = userDataExportObjectPath(userId, exportId, 1, attemptId);
	const claim = db
		.from('user_data_exports')
		.update({
			status: 'running',
			started_at: new Date().toISOString(),
			storage_path: firstPath,
			error_code: null
		})
		.eq('id', exportId)
		.eq('user_id', userId)
		.eq('status', row.status);
	const { data: claimed, error: startError } = await (
		row.storage_path === null
			? claim.is('storage_path', null)
			: claim.eq('storage_path', row.storage_path)
	)
		.select('id')
		.maybeSingle();
	if (startError) throw new Error('user_data_export claim failed');
	if (!claimed) throw new Error('user_data_export claim changed');

	const attemptedPaths: string[] = [];
	const bucket = db.storage.from(USER_DATA_EXPORT_BUCKET);
	let built: Extract<UserDataExportResult, { success: true }> | undefined;
	try {
		await assertAccountNotDeleting(db, userId);

		const writer = new PartedZipWriter({
			maxPartBytes: deps.partMaxBytes ?? userDataExportPartMaxBytes(),
			onPart: async (part) => {
				// A deletion that starts mid-build must not leave a zip behind.
				await assertAccountNotDeleting(db, userId);
				if (job.signal.aborted) throw new ExportError('aborted');
				const path = userDataExportObjectPath(userId, exportId, part.index, attemptId);
				attemptedPaths.push(path);
				const { error } = await bucket.upload(path, part.bytes, {
					contentType: 'application/zip',
					upsert: false
				});
				if (error) throw new ExportError('upload_failed');
			}
		});

		const counts = await buildUserDataExport({
			db,
			userId,
			addFile: (path, data, options) => writer.addFile(path, data, options),
			checkpoint: async (stage: ExportStage) => {
				if (job.signal.aborted) throw new ExportError('aborted');
				const index = EXPORT_STAGES.indexOf(stage);
				await job.updateProgress({
					current: index + 1,
					total: EXPORT_STAGES.length + 1,
					message: stage
				});
			}
		});
		const { partCount, totalBytes } = await writer.finish();

		await assertAccountNotDeleting(db, userId);
		if (job.signal.aborted) throw new ExportError('aborted');
		built = { success: true, exportId, partCount, byteSize: totalBytes, counts };
		const { data: deadline, error: completeError } = await db.rpc('complete_user_data_export', {
			p_export_id: exportId,
			p_storage_path: firstPath,
			p_byte_size: totalBytes,
			p_part_count: partCount
		});
		if (completeError || !deadline) throw new ExportError('complete_failed');

		console.log(
			`📦 user_data_export ${exportId}: ${partCount} part(s), ${totalBytes} bytes, projects=${counts.projects} documents=${counts.documents} tasks=${counts.tasks} chats=${counts.chats} briefs=${counts.briefs} braindumps=${counts.braindumps} voice_notes=${counts.voiceNotes} uploads=${counts.uploads} missing_files=${counts.missingFiles}`
		);
		return built;
	} catch (error) {
		const code = built ? 'complete_failed' : errorCode(error);
		// Settle the row before deleting any bytes. Completion may have committed
		// even when its reply was lost, or a retry may now own a different path.
		const { data: failed, error: failError } = await db
			.from('user_data_exports')
			.update({ status: 'failed', error_code: code, completed_at: new Date().toISOString() })
			.eq('id', exportId)
			.eq('user_id', userId)
			.eq('status', 'running')
			.eq('storage_path', firstPath)
			.select('id')
			.maybeSingle();
		if (failError) throw new Error('user_data_export outcome unavailable');
		let currentStatus: string | undefined;
		if (!failed) {
			const { data: current, error: readError } = await db
				.from('user_data_exports')
				.select('status, storage_path, byte_size, part_count')
				.eq('id', exportId)
				.eq('user_id', userId)
				.maybeSingle();
			if (readError) throw new Error('user_data_export outcome unavailable');
			currentStatus = current?.status;
			if (current?.storage_path === firstPath && current.status === 'ready') {
				if (
					!built ||
					current.byte_size !== built.byteSize ||
					current.part_count !== built.partCount
				) {
					throw new Error('user_data_export publication mismatch');
				}
				return built;
			}
		}
		if (attemptedPaths.length > 0) {
			const { error: removeError } = await bucket.remove(attemptedPaths);
			if (removeError) console.warn(`⚠️ user_data_export ${exportId}: part cleanup deferred`);
		}
		if (!failed) {
			if (currentStatus === 'failed')
				throw new PermanentQueueError(
					'export_failed',
					'user data export previously failed'
				);
			if (currentStatus === 'running' || currentStatus === 'queued')
				throw new Error('user_data_export claim changed');
			return { success: false, exportId, skipped: true, reason: 'superseded' };
		}
		console.warn(`⚠️ user_data_export ${exportId} failed (code=${code})`);
		throw new PermanentQueueError(code, `user data export failed (${code})`);
	}
}

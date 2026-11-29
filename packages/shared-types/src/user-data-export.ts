// packages/shared-types/src/user-data-export.ts
import { isValidUUID } from './validation';

/** The first build uses the original name. A retry of a running build owns a new set of parts. */
export function userDataExportObjectPath(
	userId: string,
	exportId: string,
	part = 1,
	attemptId?: string
): string {
	const base = attemptId ? `${userId}/${exportId}.${attemptId}` : `${userId}/${exportId}`;
	return part <= 1 ? base + '.zip' : `${base}.part${part}.zip`;
}

export function publishedUserDataExportPartPath(
	userId: string,
	exportId: string,
	firstPath: string,
	part: number
): string | null {
	if (firstPath === userDataExportObjectPath(userId, exportId)) {
		return userDataExportObjectPath(userId, exportId, part);
	}
	const prefix = `${userId}/${exportId}.`;
	if (!firstPath.startsWith(prefix) || !firstPath.endsWith('.zip')) return null;
	const attemptId = firstPath.slice(prefix.length, -4);
	return isValidUUID(attemptId)
		? userDataExportObjectPath(userId, exportId, part, attemptId)
		: null;
}

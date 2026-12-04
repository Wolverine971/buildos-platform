// apps/web/src/routes/api/onto/plans/[id]/restore/+server.ts
// POST: bring back an archived plan (clears deleted_at and archived_at). See restore-entity.ts.
import { restoreHandler } from '$lib/server/ontology/restore-entity';

export const POST = restoreHandler('plan');

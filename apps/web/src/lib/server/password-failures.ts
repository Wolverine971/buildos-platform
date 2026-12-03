// apps/web/src/lib/server/password-failures.ts
import { createAdminSupabaseClient } from '$lib/supabase/admin';

// The shared Database type is generated from the deployed schema during release.
type FailureRecorder = {
	rpc(
		name: 'record_password_failure',
		args: { p_email: string }
	): PromiseLike<{ error: unknown }>;
};

/** Only a password check made by this server can contribute to the account flag. */
export async function recordInvalidPassword(email: string, authError: { code?: string }) {
	if (authError.code !== 'invalid_credentials') return;
	try {
		const recorder = createAdminSupabaseClient() as unknown as FailureRecorder;
		const { error } = await recorder.rpc('record_password_failure', {
			p_email: email
		});
		if (error) throw error;
	} catch {
		console.error('[Auth] Failed to record an invalid-password attempt');
	}
}

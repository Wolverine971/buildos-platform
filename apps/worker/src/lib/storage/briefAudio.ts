// apps/worker/src/lib/storage/briefAudio.ts
import { supabase } from '../supabase';

export const BRIEF_AUDIO_BUCKET = 'brief-audio';

export function buildBriefAudioStoragePath(userId: string, briefId: string): string {
	return `${userId}/${briefId}.mp3`;
}

// The object name identifies this narration request and its input. A previous
// version of the same brief cannot satisfy a retry's storage receipt.
export async function hasBriefAudioObject(userId: string, path: string): Promise<boolean> {
	const name = path.slice(userId.length + 1);
	const { data, error } = await supabase.storage
		.from(BRIEF_AUDIO_BUCKET)
		.list(userId, { search: name });
	if (error) throw new Error(`Failed to inspect brief audio: ${error.message}`);
	return data.some((object) => object.name === name);
}

export async function uploadBriefAudio(params: {
	storagePath: string;
	audio: Buffer;
}): Promise<string> {
	const { storagePath } = params;

	const { error } = await supabase.storage
		.from(BRIEF_AUDIO_BUCKET)
		.upload(storagePath, params.audio, {
			contentType: 'audio/mpeg',
			cacheControl: '31536000',
			upsert: true
		});

	if (error) {
		throw new Error(`Failed to upload brief audio: ${error.message}`);
	}

	return storagePath;
}

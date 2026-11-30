// apps/worker/scripts/zz-pdf-e2e.ts
//
// TEMPORARY end-to-end check for PDFs kept as project files (delete after use).
// Runs as the BuildOS Test account, in its Workspace, against the real database and
// storage: saves three sample PDFs, runs the worker's PDF read on each, then uses the
// agent's file tools to search and read pages. With --paid it reads exactly three picture
// pages with the vision model (a line chart, a diagram, a scan) and prints the real cost.
// Everything it creates is deleted at the end.
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import dotenv from 'dotenv';

dotenv.config();

const SAMPLES =
	'/private/tmp/claude-501/-Users-djwayne-buildos-platform/e291512d-44b7-4090-8db6-d7c578562deb/scratchpad/pdflab-samples';
const PREFIX = 'PDFE2E · ';
const PAID = process.argv.includes('--paid');
const FILES = [
	{ file: 'report.pdf', name: 'household-report.pdf', picturePage: 10, expect: 'line chart' },
	{ file: 'paper.pdf', name: 'attention-paper.pdf', picturePage: 3, expect: 'diagram' },
	{ file: 'scanned.pdf', name: 'scanned-page.pdf', picturePage: 1, expect: 'scan' }
];

async function main() {
	const { supabase } = await import('../src/lib/supabase');
	const { processPdfAsset } = await import('../src/workers/assets/pdfAssetWorker');
	const { getOntoAsset, readOntoAssetPages, searchOntoAssets, createOpenRouterPdfPageVisionV1 } =
		await import('@buildos/agentic-chat-runtime/tools');
	const { OPENROUTER_PRIVATE_PROVIDER } = await import('@buildos/smart-llm');
	const db = supabase as any;

	const { data: user } = await db
		.from('users')
		.select('id')
		.eq('email', 'agentic-e2e-harness@example.com')
		.single();
	const { data: actor } = await db
		.from('onto_actors')
		.select('id')
		.eq('user_id', user.id)
		.single();
	const { data: workspaceId, error: workspaceError } = await db.rpc(
		'ensure_workspace_project_for_user',
		{ p_user_id: user.id }
	);
	if (workspaceError || !workspaceId) throw new Error(`workspace: ${workspaceError?.message}`);
	console.log('test account workspace ready');

	const cleanup = async () => {
		const { data: mine } = await db
			.from('onto_assets')
			.select('id, storage_path')
			.eq('project_id', workspaceId)
			.like('original_filename', `${PREFIX}%`);
		for (const asset of mine ?? []) {
			const { data: pages } = await db
				.from('onto_asset_pages')
				.select('image_path')
				.eq('asset_id', asset.id);
			const paths = [
				asset.storage_path,
				...(pages ?? []).map((p: any) => p.image_path)
			].filter(Boolean);
			for (let i = 0; i < paths.length; i += 100) {
				await db.storage.from('onto-assets').remove(paths.slice(i, i + 100));
			}
			await db.from('onto_assets').delete().eq('id', asset.id);
		}
		// Drop the embedding jobs the fixture rows queued.
		await db
			.from('queue_jobs')
			.delete()
			.eq('user_id', user.id)
			.eq('status', 'pending')
			.in('job_type', ['embed_onto_entity', 'extract_onto_asset_ocr']);
		return (mine ?? []).length;
	};
	console.log('swept leftovers from an earlier run:', await cleanup());

	// The access port the worker gives the tools, reduced to this one account.
	const context: any = {
		client: db,
		userId: user.id,
		timezone: null,
		access: {
			getActorId: async () => actor.id,
			resolveProjectSummaries: async () => [{ id: workspaceId, state_key: 'active' }],
			assertProjectAccess: async (projectId: string) => {
				if (projectId !== workspaceId) throw new Error('no access');
			},
			assertEntityAccess: async () => undefined
		}
	};
	let cost = 0;
	const usages: unknown[] = [];
	if (PAID) {
		context.pdfPageVision = createOpenRouterPdfPageVisionV1({
			apiKey: process.env.PRIVATE_OPENROUTER_API_KEY!,
			provider: OPENROUTER_PRIVATE_PROVIDER,
			// Ask OpenRouter to report what the call cost, and keep the number.
			fetch: (async (url: string, init: RequestInit) => {
				const body = { ...JSON.parse(String(init.body)), usage: { include: true } };
				const response = await fetch(url, { ...init, body: JSON.stringify(body) });
				const payload = await response
					.clone()
					.json()
					.catch(() => ({}));
				usages.push(payload?.usage ?? null);
				cost += Number(payload?.usage?.cost ?? 0);
				return response;
			}) as never
		});
	}

	try {
		for (const sample of FILES) {
			const bytes = readFileSync(`${SAMPLES}/${sample.file}`);
			const id = crypto.randomUUID();
			const storagePath = `projects/${workspaceId}/assets/${id}/original.pdf`;
			const { error: uploadError } = await db.storage
				.from('onto-assets')
				.upload(storagePath, bytes, { contentType: 'application/pdf' });
			if (uploadError) throw new Error(`upload: ${uploadError.message}`);
			const { data: asset, error: insertError } = await db
				.from('onto_assets')
				.insert({
					id,
					project_id: workspaceId,
					kind: 'pdf',
					storage_bucket: 'onto-assets',
					storage_path: storagePath,
					original_filename: `${PREFIX}${sample.name}`,
					content_type: 'application/pdf',
					file_size_bytes: bytes.length,
					ocr_status: 'pending',
					created_by: actor.id
				})
				.select(
					'id, project_id, storage_bucket, storage_path, original_filename, ocr_version, extraction_metadata'
				)
				.single();
			if (insertError) throw new Error(`insert: ${insertError.message}`);

			const t0 = performance.now();
			const result = await processPdfAsset({ db, asset });
			console.log(
				`\n== ${sample.name}: read in ${((performance.now() - t0) / 1000).toFixed(1)} s`,
				result
			);

			const opened = await getOntoAsset(context, { asset_id: id });
			const a = opened.asset as any;
			console.log('  open:', opened.message.slice(0, 90));
			console.log('  summary:', String(a.summary).slice(0, 160));
			console.log(
				'  outline entries:',
				a.outline?.length,
				'| pages listed:',
				a.pages?.length,
				'| first:',
				JSON.stringify(a.pages?.[0]).slice(0, 150)
			);

			if (sample.file === 'report.pdf') {
				const inside = await searchOntoAssets(context, {
					asset_id: id,
					query: 'emergency savings'
				});
				console.log(
					'  search inside "emergency savings":',
					JSON.stringify((inside.assets[0] as any).matching_pages?.slice(0, 3)).slice(
						0,
						400
					)
				);
				const found = await searchOntoAssets(context, {
					query: 'retirement',
					project_id: workspaceId
				});
				console.log(
					'  project search "retirement":',
					found.assets.map(
						(x: any) =>
							`${x.file_name} p${(x.matching_pages ?? []).map((m: any) => m.page).join(',')}`
					)
				);
				// A word that only appears near the end, past the file's own 100,000-character text.
				const late = await searchOntoAssets(context, { query: 'KnowledgePanel' });
				console.log(
					'  search by a late-page word "KnowledgePanel":',
					late.assets.map(
						(x: any) =>
							`${x.file_name} p${(x.matching_pages ?? []).map((m: any) => m.page).join(',')}`
					),
					'| total',
					late.total
				);
				const none = await searchOntoAssets(context, { query: 'zzqxnotaword' });
				console.log('  search for a word in no file:', none.assets.length);
				const t1 = performance.now();
				// Never with the vision reader: the paid run is exactly the three pages below.
				const range = await readOntoAssetPages(
					{ ...context, pdfPageVision: undefined },
					{ asset_id: id, start_page: 12, end_page: 40 }
				);
				console.log(
					`  read 12-40 (no pictures paid unless --paid): ${range.message} | ${(performance.now() - t1).toFixed(0)} ms | chars ${range.pages.reduce((n: number, p: any) => n + p.text.length, 0)}`
				);
			}

			if (PAID) {
				const t2 = performance.now();
				const one = await readOntoAssetPages(context, {
					asset_id: id,
					start_page: sample.picturePage
				});
				const page = one.pages[0] as any;
				console.log(
					`  PAID read of page ${sample.picturePage} (${sample.expect}) in ${((performance.now() - t2) / 1000).toFixed(1)} s:`
				);
				console.log('  picture:', JSON.stringify(page.picture, null, 1).slice(0, 2200));
				const again = await readOntoAssetPages(context, {
					asset_id: id,
					start_page: sample.picturePage
				});
				console.log(
					'  second open status:',
					(again.pages[0] as any).picture?.status,
					'| vision calls so far:',
					usages.length
				);
			}
		}
	} finally {
		console.log('\ncleaned up assets:', await cleanup());
		const { count } = await db
			.from('onto_assets')
			.select('id', { count: 'exact', head: true })
			.eq('project_id', workspaceId)
			.like('original_filename', `${PREFIX}%`);
		console.log('leftover fixture assets:', count);
		if (PAID)
			console.log(
				`vision calls: ${usages.length} | total cost USD: ${cost.toFixed(5)} | usage:`,
				JSON.stringify(usages)
			);
	}
}

main().catch((error) => {
	console.error('FAILED', error);
	process.exit(1);
});

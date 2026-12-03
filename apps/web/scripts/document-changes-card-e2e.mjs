// apps/web/scripts/document-changes-card-e2e.mjs
//
// The "changes to several documents" chat card, saved and undone for real: a running web
// server, the database it points at, and the test accounts signed in as themselves. Free: no
// model calls. The drafts on the card are written by this script, so it checks everything
// that happens after drafting (the click, the person's own permissions, Undo), which is the
// part that touches people's documents.
//
//   node apps/web/scripts/document-changes-card-e2e.mjs [--base http://localhost:5173] [--keep]
//
// It checks: the card's text is served only to its owner; every ticked draft is saved on its
// own document; a document someone edited after the draft was made is left alone; an
// unticked document is left alone; a new document lands in its folder; a second click saves
// nothing twice; Undo puts back what it saved (an archived document goes back into its
// folder) and keeps a document that was edited since; and a teammate who can only read the
// project gets refused with nothing changed. Everything it makes is deleted at the end
// unless --keep.

import { randomUUID } from 'node:crypto';
import {
	buildProposalCardEnvelopeV1,
	documentChangeBodyHash,
	documentChangesDigest
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import {
	createAdmin,
	dropQueuedJobs,
	readWebEnv,
	signInTestAccount
} from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://localhost:5173';
const keep = args.includes('--keep');
const admin = createAdmin(env);

let failures = 0;
function check(label, ok, detail) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ` (${JSON.stringify(detail).slice(0, 600)})`}`
	);
	if (!ok) failures++;
}

const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });
const mate = await signInTestAccount({ which: 'second', base, env, admin });
console.log('accounts ready');

const PREFIX = 'PDOCCHG · ';
const TOOL = 'propose_document_changes';
const GOAL = 'Keep only the questions the research has not answered.';
const sessions = [];

async function sweep() {
	const { data: old } = await admin
		.from('chat_sessions')
		.select('id')
		.in('user_id', [owner.userId, mate.userId])
		.like('title', `${PREFIX}%`);
	const ids = [...(old ?? []).map((row) => row.id), ...sessions];
	if (ids.length) {
		await admin.from('chat_tool_executions').delete().in('session_id', ids);
		await admin.from('chat_turn_effects').delete().in('session_id', ids);
		await admin.from('chat_turn_runs').delete().in('session_id', ids);
		await admin.from('chat_sessions').delete().in('id', ids);
	}
	await admin
		.from('onto_projects')
		.delete()
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
}
await sweep();

const stamp = new Date().toISOString().slice(0, 16);
const { data: project, error: projectError } = await admin
	.from('onto_projects')
	.insert({
		name: `${PREFIX}Question sheets ${stamp}`,
		type_key: 'project.base',
		created_by: owner.actorId
	})
	.select('id, name')
	.single();
if (projectError) throw new Error(`project: ${projectError.message}`);
await admin.from('onto_project_members').upsert(
	[
		{ project_id: project.id, actor_id: owner.actorId, role_key: 'owner', access: 'admin' },
		{ project_id: project.id, actor_id: mate.actorId, role_key: 'viewer', access: 'read' }
	],
	{ onConflict: 'project_id,actor_id' }
);

async function makeDoc(title, content, parentId) {
	const created = await owner.call('POST', '/api/onto/documents/create', {
		project_id: project.id,
		title,
		content,
		...(parentId ? { parent_id: parentId } : {})
	});
	const id = created.data?.document?.id;
	if (!id) throw new Error(`create "${title}": ${created.status} ${created.error}`);
	return id;
}
const stored = async (id) => {
	const { data } = await admin
		.from('onto_documents')
		.select('id, title, content, updated_at, archived_at, state_key, deleted_at')
		.eq('id', id)
		.single();
	return data;
};

const BODY = (name) => `# ${name}\n\n1. Where did you grow up?\n2. What is your award called?`;
const AFTER = (name) => `# ${name}\n\n1. What is your award called?`;
const folder = await makeDoc('Question sheets', '');
const sam = await makeDoc('Sam sheet', BODY('Sam'), folder);
const jo = await makeDoc('Jo sheet', BODY('Jo'), folder);
const lee = await makeDoc('Lee sheet', BODY('Lee'), folder);
const pat = await makeDoc('Pat sheet', BODY('Pat'), folder);
const max = await makeDoc('Max sheet', BODY('Max'), folder);
await dropQueuedJobs(admin, owner.userId, startedAt);
console.log('project and six documents ready');

async function makeCard(user, rowsFor) {
	const sessionId = randomUUID();
	const turnId = randomUUID();
	const cardId = randomUUID();
	sessions.push(sessionId);
	const session = await admin.from('chat_sessions').insert({
		id: sessionId,
		user_id: user.userId,
		context_type: 'project',
		title: `${PREFIX}card`
	});
	if (session.error) throw new Error(`session: ${session.error.message}`);
	const turn = await admin.from('chat_turn_runs').insert({
		id: turnId,
		session_id: sessionId,
		user_id: user.userId,
		context_type: 'project',
		request_message: 'fixture',
		stream_run_id: randomUUID(),
		status: 'completed',
		// Worker turns always carry a generation; the click's ledger row requires one.
		execution_generation: 1,
		project_id: project.id
	});
	if (turn.error) throw new Error(`turn: ${turn.error.message}`);
	const { rows, changes, details } = await rowsFor();
	const payload = {
		version: 1,
		project: { id: project.id, name: project.name },
		goal: GOAL,
		rows,
		failed: [],
		note: null
	};
	const envelope = buildProposalCardEnvelopeV1({
		kind: 'document_changes',
		cardId,
		sessionId,
		proposedAt: new Date(),
		payload,
		message: 'Needs your choice.'
	});
	const row = await admin.from('chat_tool_executions').insert({
		id: cardId,
		session_id: sessionId,
		turn_run_id: turnId,
		tool_name: TOOL,
		success: true,
		arguments: { project_id: project.id, goal: GOAL, changes },
		// The text rides beside the card on the stored row, the way the worker stores it.
		result: JSON.parse(JSON.stringify({ ...envelope, card_details: details }))
	});
	if (row.error) throw new Error(`card: ${row.error.message}`);
	return { cardId, sessionId, payload, digest: documentChangesDigest(payload) };
}

/** A rewrite row and its text, from the document as it is stored right now. */
const rewriteRow = async (id, name, extra = {}) => {
	const doc = await stored(id);
	return {
		row: {
			key: id,
			action: 'rewrite',
			document_id: id,
			title: doc.title,
			new_title: null,
			parent_id: null,
			base_updated_at: doc.updated_at,
			before_hash: documentChangeBodyHash(doc.content),
			after_hash: documentChangeBodyHash(AFTER(name)),
			summary: '2 questions down to 1',
			unsure: [],
			sources: [],
			...extra
		},
		detail: {
			before: doc.content,
			after: AFTER(name),
			kept: ['Award name'],
			removed: ['1 question the research answers'],
			unsure: []
		}
	};
};
const KIM_BODY = '# Kim\n\n1. Exact service dates?';

try {
	const card = await makeCard(owner, async () => {
		const leeDoc = await stored(lee);
		const [samR, joR, patR, maxR] = [
			await rewriteRow(sam, 'Sam'),
			await rewriteRow(jo, 'Jo', { new_title: 'Jo Park sheet' }),
			await rewriteRow(pat, 'Pat'),
			await rewriteRow(max, 'Max')
		];
		return {
			rows: [
				samR.row,
				joR.row,
				{
					key: 'new-3',
					action: 'create',
					document_id: null,
					title: 'Kim sheet',
					new_title: null,
					parent_id: folder,
					base_updated_at: null,
					before_hash: null,
					after_hash: documentChangeBodyHash(KIM_BODY),
					summary: 'New sheet, 1 question',
					unsure: [],
					sources: []
				},
				{
					key: lee,
					action: 'archive',
					document_id: lee,
					title: leeDoc.title,
					new_title: null,
					parent_id: null,
					base_updated_at: leeDoc.updated_at,
					before_hash: documentChangeBodyHash(leeDoc.content),
					after_hash: null,
					summary: 'Moved to the archive. It can be brought back.',
					unsure: [],
					sources: []
				},
				patR.row,
				maxR.row
			],
			details: {
				[sam]: samR.detail,
				[jo]: joR.detail,
				'new-3': { before: null, after: KIM_BODY, kept: [], removed: [], unsure: [] },
				[pat]: patR.detail,
				[max]: maxR.detail
			},
			changes: [
				{ action: 'rewrite', document_id: sam },
				{ action: 'rewrite', document_id: jo, title: 'Jo Park sheet' },
				{ action: 'create', title: 'Kim sheet', parent_id: folder },
				{ action: 'archive', document_id: lee },
				{ action: 'rewrite', document_id: pat },
				{ action: 'rewrite', document_id: max }
			]
		};
	});

	// 0. The card's text is fetched by card id, by its owner only.
	const detailsUrl = (target) =>
		`/api/chat/proposal-cards/${target.cardId}/details?session_id=${target.sessionId}`;
	const mine = await owner.call('GET', detailsUrl(card));
	check(
		'the owner can open the before and after of a document',
		mine.status === 200 &&
			mine.data?.details?.[sam]?.after === AFTER('Sam') &&
			mine.data?.details?.[sam]?.before === BODY('Sam'),
		mine
	);
	const theirs = await mate.call('GET', detailsUrl(card));
	check('nobody else can', theirs.status === 404, theirs);

	// Someone edits Pat's sheet after the drafts were made.
	const patEdited = `${BODY('Pat')}\n3. A question Pat added himself?`;
	await admin.from('onto_documents').update({ content: patEdited }).eq('id', pat);

	const click = (who, target, body) =>
		who.call('POST', `/api/chat/proposal-cards/${target.cardId}`, {
			session_id: target.sessionId,
			...body
		});

	// 1. Wrong digest and a row that is not on the card are refused before anything is saved.
	const stale = await click(owner, card, { choice: 'apply', seen_digest: 'a'.repeat(64) });
	check('a click that did not see this card is refused', stale.status === 409, stale);
	const stranger = await click(owner, card, {
		choice: 'apply',
		seen_digest: card.digest,
		skip_keys: [randomUUID()]
	});
	check(
		'a click naming a document that is not on the card is refused',
		stranger.status === 400,
		stranger
	);
	check('nothing was saved by either', (await stored(sam)).content === BODY('Sam'));

	// 2. The real click: everything ticked except Max.
	const applied = await click(owner, card, {
		choice: 'apply',
		seen_digest: card.digest,
		skip_keys: [max]
	});
	const receipt = applied.data?.resolution?.receipt;
	const status = Object.fromEntries((receipt?.rows ?? []).map((row) => [row.key, row.status]));
	check(
		'the click went through',
		applied.status === 200 && applied.data?.resolution?.outcome === 'applied',
		applied
	);
	check(
		'each row reports what happened to it',
		status[sam] === 'saved' &&
			status[jo] === 'saved' &&
			status['new-3'] === 'saved' &&
			status[lee] === 'saved' &&
			status[pat] === 'changed' &&
			status[max] === 'skipped',
		status
	);
	check(
		'the summary is plain',
		/^Saved 4 documents\. 1 document was left alone/.test(
			applied.data?.description?.text ?? ''
		),
		applied.data?.description
	);

	const samNow = await stored(sam);
	const joNow = await stored(jo);
	const leeNow = await stored(lee);
	check('Sam sheet has the draft', samNow.content === AFTER('Sam'), samNow.content);
	check(
		'Jo sheet has the draft and the corrected title',
		joNow.content === AFTER('Jo') && joNow.title === 'Jo Park sheet',
		joNow
	);
	check(
		'Lee sheet is archived',
		Boolean(leeNow.archived_at) || leeNow.state_key === 'archived',
		leeNow
	);
	check(
		'Pat sheet, edited after the draft, was left alone',
		(await stored(pat)).content === patEdited
	);
	check('Max sheet, unticked, was left alone', (await stored(max)).content === BODY('Max'));

	const kimId = receipt?.rows?.find((row) => row.key === 'new-3')?.document_id;
	const kim = kimId ? await stored(kimId) : null;
	check(
		'Kim sheet was created with the draft',
		kim?.content === KIM_BODY && kim?.title === 'Kim sheet',
		kim
	);
	const { data: tree } = await admin
		.from('onto_projects')
		.select('doc_structure')
		.eq('id', project.id)
		.single();
	const findNode = (nodes, id) => {
		for (const node of nodes ?? []) {
			if (node.id === id) return node;
			const inner = findNode(node.children, id);
			if (inner) return inner;
		}
		return null;
	};
	const folderNode = findNode(tree?.doc_structure?.root, folder);
	check(
		'Kim sheet sits inside the folder',
		Boolean(folderNode?.children?.some((node) => node.id === kimId)),
		folderNode
	);

	// 3. A second click changes nothing.
	const again = await click(owner, card, {
		choice: 'apply',
		seen_digest: card.digest,
		skip_keys: [max]
	});
	const { count: kims } = await admin
		.from('onto_documents')
		.select('id', { count: 'exact', head: true })
		.eq('project_id', project.id)
		.eq('title', 'Kim sheet');
	check(
		'a second click saves nothing twice',
		again.status === 200 && again.data?.already_resolved === true && kims === 1,
		{ again, kims }
	);

	// 4. Undo, after someone answered a question on Jo's sheet.
	const joEdited = `${AFTER('Jo')}\n\nAnswer: the Navy Cross.`;
	await admin.from('onto_documents').update({ content: joEdited }).eq('id', jo);
	const undone = await owner.call('POST', `/api/chat/proposal-cards/${card.cardId}/undo`, {
		session_id: card.sessionId
	});
	const undoStatus = Object.fromEntries(
		(undone.data?.undo?.receipt?.rows ?? []).map((row) => [row.key, row.status])
	);
	check(
		'Undo went through',
		undone.status === 200 && undone.data?.undo?.outcome === 'undone',
		undone
	);
	check(
		'Undo reports each document',
		undoStatus[sam] === 'restored' &&
			undoStatus[jo] === 'kept' &&
			undoStatus['new-3'] === 'restored' &&
			undoStatus[lee] === 'restored',
		undoStatus
	);
	check('Sam sheet is back as it was', (await stored(sam)).content === BODY('Sam'));
	check('Jo sheet, edited since, kept the edit', (await stored(jo)).content === joEdited);
	const leeBack = await stored(lee);
	check(
		'Lee sheet is out of the archive',
		!leeBack.archived_at && leeBack.state_key !== 'archived',
		leeBack
	);
	const { data: treeAfter } = await admin
		.from('onto_projects')
		.select('doc_structure')
		.eq('id', project.id)
		.single();
	const folderAfter = findNode(treeAfter?.doc_structure?.root, folder);
	check(
		'and back in its folder, in the place it had',
		folderAfter?.children?.findIndex((node) => node.id === lee) === 2,
		folderAfter?.children?.map((node) => node.title)
	);
	const kimBack = kimId ? await stored(kimId) : null;
	check(
		'Kim sheet, which the card created, is archived',
		Boolean(kimBack?.archived_at) || kimBack?.state_key === 'archived',
		kimBack
	);

	// 5. A teammate who can only read the project.
	const readOnly = await makeCard(mate, async () => {
		const [maxR, samR] = [await rewriteRow(max, 'Max'), await rewriteRow(sam, 'Sam')];
		return {
			rows: [maxR.row, samR.row],
			details: { [max]: maxR.detail, [sam]: samR.detail },
			changes: [
				{ action: 'rewrite', document_id: max },
				{ action: 'rewrite', document_id: sam }
			]
		};
	});
	const refused = await click(mate, readOnly, { choice: 'apply', seen_digest: readOnly.digest });
	check('a read-only teammate is refused', refused.status === 403, refused);
	check(
		'and nothing changed',
		(await stored(max)).content === BODY('Max') && (await stored(sam)).content === BODY('Sam')
	);
	const elses = await click(mate, card, { choice: 'apply', seen_digest: card.digest });
	check("someone else's card cannot be clicked", elses.status === 404, elses);
} finally {
	await dropQueuedJobs(admin, owner.userId, startedAt);
	await dropQueuedJobs(admin, mate.userId, startedAt);
	if (!keep) await sweep();
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);

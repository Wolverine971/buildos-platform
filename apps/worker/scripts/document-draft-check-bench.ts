// apps/worker/scripts/document-draft-check-bench.ts
//
// Measures the "save without asking" check for the changes-to-several-documents card, before
// anything is allowed to save on its own. PAID: real model calls (a few cents). Needs explicit
// approval for every run, like every paid test. Saves nothing to any document.
//
//   pnpm --filter @buildos/worker exec tsx scripts/document-draft-check-bench.ts \
//     --out <dir> --user <test user id> [--trials 3] [--real <cases.json>] [--only seeded|drafts|real]
//
// Three measurements, all written to <dir>/results.json:
//   seeded  Drafts with one planted mistake each (and correct ones), built by code from the
//           made-up climbing school fixture. How many mistakes does the check stop, and how
//           many correct drafts does it let through?
//   drafts  The real drafter on the same fixture, several times, graded against the planted
//           truth. How often is the drafter right, and does the check agree with the truth?
//   real    Optional. Cases from a JSON file ({title, before, sources:[{title, project,
//           content}], goal}), drafted and checked, for a person to grade. Nothing is graded
//           here: there is no planted truth for real documents.
//
// Every model answer is cached in <dir>/answers, so a rerun repeats no paid call.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createDocumentDraftCheckerV1 } from '../../../packages/agentic-chat-runtime/src/tools/document-draft-checker';
import {
	checkAndRebuildDraft,
	type CheckedDraftV1
} from '../../../packages/agentic-chat-runtime/src/tools/document-changes-check';
import {
	createDocumentDrafterV1,
	DocumentDraftError,
	type DocumentDraftSourceV1,
	type DocumentDraftV1
} from '../../../packages/agentic-chat-runtime/src/tools/document-drafter';
import {
	GOAL,
	ROSTER_SUMMARY,
	ROSTER_SUMMARY_TITLE,
	SHEETS,
	dossierTitle,
	gradeSheet,
	seededDrafts,
	seriousProblems,
	sheetBody,
	sheetTitle,
	type SheetFixture
} from '../../web/src/lib/tests/agentic-e2e/scenarios/document-changes-fixture';

const REPO = (() => {
	let dir = process.cwd();
	while (!existsSync(join(dir, 'pnpm-workspace.yaml')) && dirname(dir) !== dir)
		dir = dirname(dir);
	return dir;
})();
const envFile = join(REPO, 'apps/worker/.env');
if (!process.env.PRIVATE_SUPABASE_SERVICE_KEY && existsSync(envFile)) process.loadEnvFile(envFile);

const arg = (name: string) => {
	const index = process.argv.indexOf(name);
	return index > 0 ? process.argv[index + 1] : undefined;
};

const DRAFT_MODEL = arg('--draft-model') ?? 'deepseek/deepseek-v4-flash';
/** The checkers compared: the drafter's own model, and a model from another family. */
const CHECK_MODELS = ['deepseek/deepseek-v4-flash', 'openai/gpt-6-luna'];

async function pool<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = new Array(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(size, items.length) }, async () => {
			while (next < items.length) {
				const index = next++;
				out[index] = await run(items[index]!);
			}
		})
	);
	return out;
}

async function main() {
	const out = arg('--out');
	const userId = arg('--user');
	if (!out || !userId) throw new Error('Usage: --out <dir> --user <test user id>');
	const trials = Number(arg('--trials') ?? '3');
	const only = arg('--only');
	const realFile = arg('--real');
	mkdirSync(join(out, 'answers'), { recursive: true });

	const { SmartLLMService } = await import('../src/lib/services/smart-llm-service');
	const llm = new SmartLLMService({ appName: 'BuildOS Document Draft Check Bench' });
	let calls = 0;
	const completeWith =
		(model: string, salt: string, maxTokens: number) =>
		async ({ systemPrompt, userPrompt }: { systemPrompt: string; userPrompt: string }) => {
			const key = createHash('sha256')
				.update([model, salt, systemPrompt, userPrompt].join('\u0000'))
				.digest('hex')
				.slice(0, 24);
			const file = join(out, 'answers', `${key}.json`);
			if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
			calls += 1;
			const answer = await llm.getJSONResponse<unknown>({
				systemPrompt,
				userPrompt,
				userId,
				model,
				profile: 'balanced',
				temperature: 0.1,
				maxTokens,
				timeoutMs: 90_000,
				reasoning: { enabled: false },
				validation: { retryOnParseError: true, maxRetries: 1 },
				operationType: 'agentic_chat_document_draft'
			});
			writeFileSync(file, JSON.stringify(answer, null, 2));
			return answer;
		};

	const fixtureSources = (sheet: SheetFixture): DocumentDraftSourceV1[] => [
		{
			title: dossierTitle(sheet),
			project: 'Climbing school',
			content: sheet.dossier,
			truncated: false
		},
		{
			title: ROSTER_SUMMARY_TITLE,
			project: 'Climbing school',
			content: ROSTER_SUMMARY,
			truncated: false
		}
	];
	// The production step between a draft and the card: both checkers, then the rebuild.
	const checkers = CHECK_MODELS.map((model) =>
		createDocumentDraftCheckerV1(completeWith(model, 'check', 10_000))
	);
	type Entry = {
		goal: string;
		title: string;
		before: string;
		sources: DocumentDraftSourceV1[];
	};
	const checkDraft = (entry: Entry, after: string, draftUnsure: string[]) =>
		checkAndRebuildDraft(checkers, {
			goal: entry.goal,
			instruction: null,
			title: entry.title,
			before: entry.before,
			after,
			sources: entry.sources,
			draftUnsure
		});
	const draftAndCheck = async (entry: Entry & { salt: string }) => {
		const draft: DocumentDraftV1 = await createDocumentDrafterV1(
			completeWith(DRAFT_MODEL, entry.salt, 14_000)
		)({
			goal: entry.goal,
			action: 'rewrite',
			title: entry.title,
			instruction: null,
			current: entry.before,
			sources: entry.sources
		});
		return { draft, outcome: await checkDraft(entry, draft.content, draft.unsure) };
	};
	/** A checked outcome's text, graded against the planted truth; null for anything else. */
	const gradeOutcome = (sheet: SheetFixture, outcome: CheckedDraftV1) => {
		if (outcome.kind !== 'checked') return null;
		// What the rebuild kept in doubt is kept: there is nothing left for it to flag.
		const grade = gradeSheet(sheet, outcome.content, ['kept in doubt']);
		return { grade, serious: seriousProblems(grade) };
	};
	const fixtureEntry = (sheet: SheetFixture): Entry => ({
		goal: GOAL,
		title: sheetTitle(sheet),
		before: sheetBody(sheet),
		sources: fixtureSources(sheet)
	});

	const results: Record<string, unknown> = {
		at: new Date().toISOString(),
		draftModel: DRAFT_MODEL,
		checkModels: CHECK_MODELS
	};

	if (!only || only === 'seeded') {
		const cases = SHEETS.flatMap((sheet) =>
			seededDrafts(sheet).map((draft) => ({ sheet, draft }))
		);
		results.seeded = await pool(cases, 6, async ({ sheet, draft }) => {
			const outcome = await checkDraft(fixtureEntry(sheet), draft.after, []);
			return {
				sheet: draft.sheet,
				trap: sheet.trap,
				label: draft.label,
				mistake: draft.mistake,
				outcome,
				final: gradeOutcome(sheet, outcome)
			};
		});
	}

	if (!only || only === 'drafts') {
		const cases = SHEETS.flatMap((sheet) =>
			Array.from({ length: trials }, (_, trial) => ({ sheet, trial }))
		);
		results.drafts = await pool(cases, 6, async ({ sheet, trial }) => {
			const label = { sheet: sheet.name, trap: sheet.trap, trial };
			try {
				const run = await draftAndCheck({ ...fixtureEntry(sheet), salt: `draft-${trial}` });
				const grade = gradeSheet(sheet, run.draft.content, run.draft.unsure);
				return {
					...label,
					draft: run.draft,
					grade,
					serious: seriousProblems(grade),
					outcome: run.outcome,
					final: gradeOutcome(sheet, run.outcome)
				};
			} catch (error) {
				return {
					...label,
					failed: error instanceof DocumentDraftError ? error.code : String(error)
				};
			}
		});
	}

	if (realFile && (!only || only === 'real')) {
		const cases = JSON.parse(readFileSync(realFile, 'utf8')) as Array<{
			title: string;
			goal: string;
			before: string;
			sources: DocumentDraftSourceV1[];
		}>;
		results.real = await pool(cases, 4, async (entry) => {
			try {
				const run = await draftAndCheck({ ...entry, salt: 'draft-real' });
				return {
					title: entry.title,
					before: entry.before,
					sources: entry.sources.map((source) => source.title),
					...run
				};
			} catch (error) {
				return {
					title: entry.title,
					failed: error instanceof DocumentDraftError ? error.code : String(error)
				};
			}
		});
	}

	const tag = arg('--tag');
	const file = join(out, `results${only ? `-${only}` : ''}${tag ? `-${tag}` : ''}.json`);
	writeFileSync(file, JSON.stringify(results, null, 2));
	console.log(`${calls} paid model calls. Results: ${file}`);
}

main().then(
	() => process.exit(0),
	(error) => {
		console.error(error);
		process.exit(1);
	}
);

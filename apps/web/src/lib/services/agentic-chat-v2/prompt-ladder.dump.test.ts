// apps/web/src/lib/services/agentic-chat-v2/prompt-ladder.dump.test.ts
//
// The prompt ladder: what the AI receives at each chat level (Workspace, one project, one
// task, one doc, the daily brief, calendar, one person), built from real loaded context for
// the "BuildOS Test" account. Free: no model call. It adds a sample project and contact,
// builds each level's system prompt, writes them as JSON, and deletes the samples.
// Skipped unless asked for:
//   PROMPT_LADDER_OUT=/abs/path/ladder.json pnpm --filter @buildos/web exec vitest run \
//     src/lib/services/agentic-chat-v2/prompt-ladder.dump.test.ts
// The brief level needs a brief on the account (the brief worker makes one daily).
import { describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { buildLitePromptEnvelope } from '$lib/services/agentic-chat-lite/prompt';
import { loadFastChatPromptContext } from './context-loader';
import { loadKnowledgeFocusForTurn } from './knowledge-focus.server';
import {
	getGatewayDirectToolNamesForProfile,
	resolveGatewaySurfaceProfileForContextType
} from '@buildos/agentic-chat-runtime/catalog';
import type { ChatContextType, ProjectFocus } from '@buildos/shared-types';

const OUT = process.env.PROMPT_LADDER_OUT;

describe.runIf(Boolean(OUT))('prompt ladder dump', () => {
	it('dumps', { timeout: 120_000 }, async () => {
		const { createAdmin, readWebEnv, TEST_ACCOUNTS } = await import(
			'../../../../scripts/lib/test-accounts.mjs' as string
		);
		const env = readWebEnv();
		const admin = createAdmin(env);
		const { data: user } = await admin
			.from('users')
			.select('id')
			.eq('email', env[TEST_ACCOUNTS.main.emailKey])
			.single();
		const USER: string = user.id;
		const { data: actor } = await admin
			.from('onto_actors')
			.select('id')
			.eq('user_id', USER)
			.single();
		const now = Date.now();
		const day = (n: number) => new Date(now + n * 86_400_000).toISOString();
		const { data: project } = await admin
			.from('onto_projects')
			.insert({
				name: 'Ladder sample: Spring Launch',
				type_key: 'project.base',
				created_by: actor.id,
				description: 'Launch the beta to 100 users by mid January.'
			})
			.select('id, name')
			.single();
		await admin.from('onto_project_members').upsert(
			[
				{
					project_id: project.id,
					actor_id: actor.id,
					role_key: 'owner',
					access: 'admin'
				}
			],
			{ onConflict: 'project_id,actor_id' }
		);
		const { data: tasks } = await admin
			.from('onto_tasks')
			.insert([
				{
					project_id: project.id,
					created_by: actor.id,
					title: 'Send beta invites',
					due_at: day(-1),
					priority: 1
				},
				{
					project_id: project.id,
					created_by: actor.id,
					title: 'Write the launch post',
					due_at: day(3)
				},
				{ project_id: project.id, created_by: actor.id, title: 'Record the demo video' }
			])
			.select('id, title');
		const { data: doc } = await admin
			.from('onto_documents')
			.insert({
				project_id: project.id,
				title: 'Launch plan',
				type_key: 'document.default',
				created_by: actor.id,
				content: '# Launch plan\n\nWeek 1: invites. Week 2: post and video.'
			})
			.select('id, title')
			.single();
		await admin.from('onto_goals').insert({
			project_id: project.id,
			name: '100 beta users',
			created_by: actor.id,
			target_date: day(40)
		});
		const { data: person } = await admin
			.from('knowledge_entities')
			.insert({
				kind: 'person',
				name: 'Ladder sample: Sam Lee',
				summary: 'Founder at Acme',
				scope: 'private',
				owner_user_id: USER,
				created_via: 'manual'
			})
			.select('id')
			.single();
		const { data: brief } = await admin
			.from('ontology_daily_briefs')
			.select('id')
			.eq('user_id', USER)
			.order('brief_date', { ascending: false })
			.limit(1)
			.maybeSingle();

		const focus = (
			focusType: ProjectFocus['focusType'],
			id: string,
			name: string
		): ProjectFocus => ({
			focusType,
			focusEntityId: id,
			focusEntityName: name,
			projectId: project.id,
			projectName: project.name
		});
		const levels: Array<{
			key: string;
			label: string;
			contextType: ChatContextType;
			entityId?: string;
			projectFocus?: ProjectFocus;
			person?: string;
		}> = [
			{ key: 'workspace', label: 'Workspace', contextType: 'global' },
			{
				key: 'project',
				label: 'One project',
				contextType: 'project',
				entityId: project.id,
				projectFocus: focus('project-wide', project.id, project.name)
			},
			{
				key: 'task',
				label: 'One task',
				contextType: 'project',
				entityId: project.id,
				projectFocus: focus('task', tasks![0].id, tasks![0].title)
			},
			{
				key: 'document',
				label: 'One document',
				contextType: 'project',
				entityId: project.id,
				projectFocus: focus('document', doc!.id, doc!.title)
			},
			...(brief
				? [
						{
							key: 'brief',
							label: 'Daily brief',
							contextType: 'daily_brief' as const,
							entityId: brief.id
						}
					]
				: []),
			{ key: 'calendar', label: 'Calendar', contextType: 'calendar' },
			{
				key: 'person',
				label: 'One person (Knowledge)',
				contextType: 'global',
				person: person!.id
			}
		];
		const out: unknown[] = [];
		try {
			for (const level of levels) {
				const ctx = await loadFastChatPromptContext({
					supabase: admin,
					userId: USER,
					contextType: level.contextType,
					entityId: level.entityId,
					projectFocus: level.projectFocus,
					includeWorkspace: true
				} as never);
				const envelope = buildLitePromptEnvelope({
					...(ctx as object),
					contextType: level.contextType,
					now: new Date(now).toISOString()
				} as never);
				const sections = envelope.sections.map((s) => ({
					id: s.id,
					title: s.title,
					chars: s.chars,
					tokens: s.estimatedTokens,
					content: s.content
				}));
				if (level.person) {
					const k = await loadKnowledgeFocusForTurn({
						userClient: admin,
						userId: USER,
						entityId: level.person
					});
					const sec = k?.section as Record<string, unknown> | undefined;
					if (sec)
						sections.push({
							id: String(sec.id ?? 'knowledge_focus'),
							title: `${String(sec.title ?? 'Knowledge focus')} (after the user's message)`,
							chars: Number(sec.chars ?? String(sec.content ?? '').length),
							tokens: Number(sec.estimatedTokens ?? 0),
							content: String(sec.content ?? '')
						});
				}
				const profile = resolveGatewaySurfaceProfileForContextType(level.contextType);
				out.push({
					...level,
					profile,
					tools: getGatewayDirectToolNamesForProfile(profile),
					sections
				});
			}
		} finally {
			await admin.from('knowledge_entities').delete().eq('id', person!.id);
			await admin.from('onto_projects').delete().eq('id', project.id);
		}
		writeFileSync(OUT!, JSON.stringify(out, null, 1));
	});
});

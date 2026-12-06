// apps/web/src/lib/server/email-art/email-art.ts
//
// Pictures for the invited-friend welcome emails, drawn from code (never by an image model) and
// served as PNG, because email apps strip SVG and most CSS:
//  - "agents": the AI apps people can connect, all flowing into the BuildOS Brainbolt.
//  - "invite": one invite as a picture. The person who invited them and the AI apps they
//    actually have connected feed the shared project on solid lines; the invited person sits
//    on the other side with dashed lines from "your AI", not connected yet.
// Both end on the line "Work with whatever AI you want, wherever you want."
//
// Names and signed addresses live in email-art-links.ts, so the email builder can make the
// addresses without loading the renderer.

import satori from 'satori';
import brainBoltPng from '../../../../static/brain-bolt.png?inline';
import { loadFonts, svgToPng } from '$lib/server/image-render';
import { AGENT_LABEL, type ArtAgent, type InviteArt } from './email-art-links';
import {
	CLAUDE_PATH,
	GEMINI_PATH,
	OPENAI_PATH
} from '$lib/components/agent-setup/connect/brand-icons';

export const ART_WIDTH = 1120;

const INK = '#17171c';
const MUTED_INK = '#65656f';
const PAPER = '#fbfaf8';
const CARD = '#f2f0ec';
const BORDER = '#d6d2cb';
const ACCENT = '#c8601a';
const ACCENT_SOFT = '#f3b48a';

// ---------------------------------------------------------------------------
// Drawing helpers
// ---------------------------------------------------------------------------

type Node = {
	type: string;
	props: Record<string, unknown> & { children?: Node | string | (Node | string | null)[] };
};

function h(
	type: string,
	style: Record<string, unknown>,
	children?: Node | string | (Node | string | null)[] | null,
	extra: Record<string, unknown> = {}
): Node {
	return { type, props: { style, ...extra, ...(children == null ? {} : { children }) } };
}

function svgUri(svg: string): string {
	return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function clip(text: string | null | undefined, max: number): string {
	const clean = (text ?? '').replace(/\s+/g, ' ').trim();
	if (clean.length <= max) return clean;
	const cut = clean.slice(0, max - 1);
	const space = cut.lastIndexOf(' ');
	return `${(space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Full name when it fits, otherwise the first name. */
function shortName(name: string): string {
	const clean = name.replace(/\s+/g, ' ').trim();
	return clean.length <= 14 ? clean : clip(clean.split(' ')[0], 14);
}

const PLUG_PATHS =
	'<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>';
const CLAW_PATHS =
	'<path d="M5 15c0-5 3-9 7-9"/><path d="M9 17c0-4 2-7 5-8"/><path d="M13 19c0-3 1-5 3-6"/><path d="M4 20h16"/>';

/** An app's tile as it looks in the Connect pages (same colors as AppIcon). */
function agentTile(agent: ArtAgent): string {
	const size = 96;
	const tiles: Record<ArtAgent, { bg: string; fg: string; ring?: boolean; mark: string }> = {
		chatgpt: { bg: '#0d0d0d', fg: '#ffffff', mark: `<path fill="currentColor" d="${OPENAI_PATH}"/>` },
		codex: { bg: '#ffffff', fg: '#0d0d0d', ring: true, mark: `<path fill="currentColor" d="${OPENAI_PATH}"/>` },
		claude: { bg: '#f4ede4', fg: '#d97757', mark: `<path fill="currentColor" d="${CLAUDE_PATH}"/>` },
		'claude-code': { bg: '#d97757', fg: '#ffffff', mark: `<path fill="currentColor" d="${CLAUDE_PATH}"/>` },
		gemini: {
			bg: '#ffffff',
			fg: '#1c7df2',
			ring: true,
			mark: `<defs><linearGradient id="g" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#1c7df2"/><stop offset=".55" stop-color="#9168f0"/><stop offset="1" stop-color="#e86f9a"/></linearGradient></defs><path fill="url(#g)" d="${GEMINI_PATH}"/>`
		},
		openclaw: {
			bg: '#e8e5df',
			fg: INK,
			mark: `<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${CLAW_PATHS}</g>`
		},
		mcp: {
			bg: '#e8e5df',
			fg: INK,
			mark: `<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${PLUG_PATHS}</g>`
		}
	};
	const t = tiles[agent];
	const terminal = agent === 'claude-code' || agent === 'codex';
	return svgUri(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
			`<rect x="2" y="2" width="${size - 4}" height="${size - 4}" rx="24" fill="${t.bg}"${t.ring ? ' stroke="#d9d9d9" stroke-width="2"' : ''}/>` +
			`<g transform="translate(${size * 0.22} ${size * 0.22}) scale(${(size * 0.56) / 24})" color="${t.fg}">${t.mark}</g>` +
			(terminal
				? `<rect x="${size - 38}" y="${size - 34}" width="34" height="30" rx="8" fill="#17171a" stroke="${PAPER}" stroke-width="3"/><path d="M ${size - 31} ${size - 25} l 6 5 l -6 5 M ${size - 22} ${size - 14} h 9" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`
				: '') +
			`</svg>`
	);
}

function tagline(top: number): Node {
	return h(
		'div',
		{
			position: 'absolute',
			left: 0,
			top,
			width: ART_WIDTH,
			height: 150,
			background: INK,
			display: 'flex',
			flexDirection: 'column',
			alignItems: 'center',
			justifyContent: 'center',
			gap: 8
		},
		[
			h('div', { color: PAPER, fontSize: 36, fontWeight: 700 }, 'Work with whatever AI you want, wherever you want.'),
			h('div', { color: ACCENT_SOFT, fontSize: 30 }, 'Just stay connected to BuildOS.')
		]
	);
}

function lines(paths: { d: string; dashed?: boolean }[], height: number): Node {
	const body = paths
		.map(
			(p) =>
				`<path d="${p.d}" fill="none" stroke="${ACCENT}" stroke-width="5" stroke-linecap="round"${p.dashed ? ' stroke-dasharray="14 12" opacity="0.75"' : ''}/>`
		)
		.join('');
	return h('img', { position: 'absolute', left: 0, top: 0, width: ART_WIDTH, height }, null, {
		src: svgUri(
			`<svg xmlns="http://www.w3.org/2000/svg" width="${ART_WIDTH}" height="${height}">${body}</svg>`
		),
		width: ART_WIDTH,
		height
	});
}

function curve(x1: number, y1: number, x2: number, y2: number): string {
	const mx = (x1 + x2) / 2;
	return `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
}

const CHIP_W = 320;
const LEFT_X = 24;
const RIGHT_X = ART_WIDTH - 24 - CHIP_W;

function chip(agent: ArtAgent, left: number, top: number, faded = false): Node {
	return h(
		'div',
		{
			position: 'absolute',
			left,
			top,
			width: CHIP_W,
			height: 76,
			boxSizing: 'border-box',
			display: 'flex',
			alignItems: 'center',
			gap: 16,
			padding: '0 12px',
			borderRadius: 18,
			background: CARD,
			border: `2px solid ${BORDER}`,
			opacity: faded ? 0.5 : 1
		},
		[
			h('img', { width: 56, height: 56 }, null, { src: agentTile(agent), width: 56, height: 56 }),
			h('div', { fontSize: 28, fontWeight: 700, color: INK }, AGENT_LABEL[agent])
		]
	);
}

function avatar(name: string, solid: boolean): Node {
	const initial = (name.trim()[0] ?? '?').toUpperCase();
	return h(
		'div',
		{
			width: 72,
			height: 72,
			borderRadius: 36,
			display: 'flex',
			alignItems: 'center',
			justifyContent: 'center',
			fontSize: 34,
			fontWeight: 700,
			background: solid ? INK : PAPER,
			color: solid ? PAPER : ACCENT,
			border: solid ? 'none' : `4px solid ${ACCENT}`
		},
		initial
	);
}

function person(left: number, name: string, note: string, solid: boolean): Node {
	return h(
		'div',
		{ position: 'absolute', left, top: 36, width: CHIP_W, display: 'flex', alignItems: 'center', gap: 16 },
		[
			avatar(name, solid),
			h('div', { display: 'flex', flexDirection: 'column' }, [
				h('div', { fontSize: 32, fontWeight: 700, color: INK }, shortName(name)),
				h('div', { fontSize: 24, color: solid ? MUTED_INK : ACCENT, fontWeight: solid ? 400 : 700 }, note)
			])
		]
	);
}

async function render(tree: Node, height: number): Promise<Buffer> {
	const svg = await satori(tree as never, { width: ART_WIDTH, height, fonts: loadFonts() });
	return svgToPng(svg, ART_WIDTH);
}

// ---------------------------------------------------------------------------
// The two pictures
// ---------------------------------------------------------------------------

const AGENTS_ROW: ArtAgent[] = ['chatgpt', 'claude', 'claude-code', 'codex', 'gemini', 'mcp'];
export const AGENTS_ART_HEIGHT = 650;

/** Day 1: "If you use any of these, you can connect them to BuildOS." */
export function renderAgentsArt(): Promise<Buffer> {
	const col = ART_WIDTH / AGENTS_ROW.length;
	const hubX = ART_WIDTH / 2;
	const tiles = AGENTS_ROW.map((agent, i) =>
		h(
			'div',
			{
				position: 'absolute',
				left: i * col,
				top: 36,
				width: col,
				display: 'flex',
				flexDirection: 'column',
				alignItems: 'center',
				gap: 12
			},
			[
				h('img', { width: 96, height: 96 }, null, { src: agentTile(agent), width: 96, height: 96 }),
				h('div', { fontSize: 26, fontWeight: 700, color: INK }, AGENT_LABEL[agent])
			]
		)
	);
	const paths = AGENTS_ROW.map((_, i) => ({
		d: `M ${i * col + col / 2} 190 C ${i * col + col / 2} 250, ${hubX} 240, ${hubX} 300`
	}));
	return render(
		h(
			'div',
			{ position: 'relative', width: ART_WIDTH, height: AGENTS_ART_HEIGHT, background: PAPER, display: 'flex', fontFamily: 'Inter' },
			[
				lines(paths, AGENTS_ART_HEIGHT),
				...tiles,
				h(
					'div',
					{ position: 'absolute', left: hubX - 80, top: 296, width: 160, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 },
					[
						h('img', { width: 120, height: 120 }, null, { src: brainBoltPng, width: 120, height: 120 }),
						h('div', { fontSize: 32, fontWeight: 700, color: INK }, 'BuildOS')
					]
				),
				tagline(AGENTS_ART_HEIGHT - 150)
			]
		),
		AGENTS_ART_HEIGHT
	);
}


export const INVITE_ART_HEIGHT = 650;

/** Day 0: the invite as a picture. */
export function renderInviteArt(art: InviteArt): Promise<Buffer> {
	const agents = art.agents.slice(0, 3);
	const yours: ArtAgent[] = ['chatgpt', 'claude', 'codex'];
	const chipTop = (i: number) => 150 + i * 92;
	const project = { left: 400, top: 150, width: 320, height: 260 };
	const into = { x: project.left, y: project.top + project.height / 2 };
	const outOf = { x: project.left + project.width, y: into.y };
	const solid = agents.length
		? agents.map((_, i) => ({ d: curve(LEFT_X + CHIP_W, chipTop(i) + 38, into.x, into.y) }))
		: // No apps connected yet: the line leaves from under their picture.
			[{ d: `M ${LEFT_X + 36} 112 C ${LEFT_X + 36} ${into.y}, ${LEFT_X + 140} ${into.y}, ${into.x} ${into.y}` }];
	const dashed = yours.map((_, i) => ({
		d: curve(RIGHT_X, chipTop(i) + 38, outOf.x, outOf.y),
		dashed: true
	}));
	return render(
		h(
			'div',
			{ position: 'relative', width: ART_WIDTH, height: INVITE_ART_HEIGHT, background: PAPER, display: 'flex', fontFamily: 'Inter' },
			[
				lines([...solid, ...dashed], INVITE_ART_HEIGHT),
				person(LEFT_X, art.inviter, 'invited you', true),
				...agents.map((agent, i) => chip(agent, LEFT_X, chipTop(i))),
				h(
					'div',
					{
						position: 'absolute',
						...project,
						display: 'flex',
						flexDirection: 'column',
						alignItems: 'center',
						justifyContent: 'center',
						gap: 8,
						padding: 16,
						borderRadius: 28,
						background: '#ffffff',
						border: `3px solid ${ACCENT}`
					},
					[
						h('img', { width: 104, height: 104 }, null, { src: brainBoltPng, width: 104, height: 104 }),
						h('div', { fontSize: 30, fontWeight: 700, color: INK, textAlign: 'center', lineHeight: 1.15 }, clip(art.project, 34)),
						h('div', { fontSize: 24, color: MUTED_INK }, 'Shared on BuildOS')
					]
				),
				person(RIGHT_X, art.invitee, 'you’re invited', false),
				...yours.map((agent, i) => chip(agent, RIGHT_X, chipTop(i), true)),
				h(
					'div',
					{ position: 'absolute', left: RIGHT_X, top: chipTop(3) + 4, width: CHIP_W, display: 'flex', justifyContent: 'center', fontSize: 26, fontWeight: 700, color: ACCENT },
					'Connect yours'
				),
				tagline(INVITE_ART_HEIGHT - 150)
			]
		),
		INVITE_ART_HEIGHT
	);
}


export const TEAM_ART_HEIGHT = 690;

function smallAvatar(initial: string, solid: boolean): Node {
	return h(
		'div',
		{
			width: 60,
			height: 60,
			borderRadius: 30,
			display: 'flex',
			alignItems: 'center',
			justifyContent: 'center',
			fontSize: 28,
			fontWeight: 700,
			background: solid ? INK : PAPER,
			color: solid ? PAPER : ACCENT,
			border: solid ? 'none' : `4px solid ${ACCENT}`
		},
		initial
	);
}

function tileImg(agent: ArtAgent, size = 60): Node {
	return h('img', { width: size, height: size }, null, {
		src: agentTile(agent),
		width: size,
		height: size
	});
}

/** "Working on this with someone?": invite your friends, your agents, their agents. */
export function renderTeamArt(): Promise<Buffer> {
	const cardW = 340;
	const gap = (ART_WIDTH - 3 * cardW) / 4;
	const cardTop = 28;
	const cardH = 250;
	const steps: { title: string; body: Node[] }[] = [
		{ title: 'friends', body: [smallAvatar('Y', true), smallAvatar('S', false), smallAvatar('M', false)] },
		{ title: 'agents', body: [tileImg('chatgpt'), tileImg('claude-code')] },
		{ title: 'friends’ agents', body: [tileImg('claude'), tileImg('codex'), tileImg('gemini')] }
	];
	const project = { left: ART_WIDTH / 2 - 240, top: 346, width: 480, height: 140 };
	return render(
		h(
			'div',
			{ position: 'relative', width: ART_WIDTH, height: TEAM_ART_HEIGHT, background: PAPER, display: 'flex', fontFamily: 'Inter' },
			[
				lines(
					steps.map((_, i) => {
						const x = gap + i * (cardW + gap) + cardW / 2;
						const y = cardTop + cardH;
						const tx = ART_WIDTH / 2;
						return { d: `M ${x} ${y} C ${x} ${y + 60}, ${tx} ${project.top - 60}, ${tx} ${project.top}` };
					}),
					TEAM_ART_HEIGHT
				),
				...steps.map((step, i) =>
					h(
						'div',
						{
							position: 'absolute',
							left: gap + i * (cardW + gap),
							top: cardTop,
							width: cardW,
							height: cardH,
							boxSizing: 'border-box',
							display: 'flex',
							flexDirection: 'column',
							alignItems: 'center',
							gap: 18,
							padding: '22px 16px',
							borderRadius: 24,
							background: CARD,
							border: `2px solid ${BORDER}`
						},
						[
							h(
								'div',
								{
									width: 48,
									height: 48,
									flexShrink: 0,
									borderRadius: 24,
									display: 'flex',
									alignItems: 'center',
									justifyContent: 'center',
									background: ACCENT,
									color: '#ffffff',
									fontSize: 26,
									fontWeight: 700
								},
								String(i + 1)
							),
							h('div', { display: 'flex', flexDirection: 'column', alignItems: 'center' }, [
								h('div', { fontSize: 22, color: MUTED_INK }, 'Invite your'),
								h('div', { fontSize: 30, fontWeight: 700, color: INK }, step.title)
							]),
							h('div', { display: 'flex', gap: 12 }, step.body)
						]
					)
				),
				h(
					'div',
					{
						position: 'absolute',
						...project,
						boxSizing: 'border-box',
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'center',
						gap: 18,
						borderRadius: 28,
						background: '#ffffff',
						border: `3px solid ${ACCENT}`
					},
					[
						h('img', { width: 92, height: 92 }, null, { src: brainBoltPng, width: 92, height: 92 }),
						h('div', { display: 'flex', flexDirection: 'column' }, [
							h('div', { fontSize: 30, fontWeight: 700, color: INK }, 'One shared project'),
							h('div', { fontSize: 24, color: MUTED_INK }, 'Everyone on the same page')
						])
					]
				),
				tagline(TEAM_ART_HEIGHT - 150)
			]
		),
		TEAM_ART_HEIGHT
	);
}

#!/usr/bin/env node
// scripts/context-audit/context-audit.mjs
// context-audit: measures what silently eats agent context in this repo — always-loaded
// instruction files + memory index (tokens ≈ chars/4), the skill/agent listing budget,
// dead file references in live docs, memory-index health, and (--usage) what actually gets used.
// Run it after every model release: delete what the new model no longer needs, then measure
// again (Boris Cherny's "delete and measure"). Output: tmp/context-audit/report.{md,html}.

// Usage:
//   pnpm context:audit                 # seconds; no transcript scan
//   pnpm context:audit -- --usage      # also stream ~/.claude/projects/<slug>/**/*.jsonl
//   pnpm context:audit -- --usage --days 14
//
// Measure only. Everything here is structural (frontmatter, links, paths, file sizes,
// literal status markers); nothing classifies what natural-language text means.

import {
	createReadStream,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
	createResolver,
	isBlockingDeadPaths,
	listRepoFiles,
	liveDocs,
	scanDeadPaths
} from '../docs/doc-paths.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const HOME = homedir();
const args = process.argv.slice(2);
const USAGE = args.includes('--usage');
const DAYS =
	Number(args[args.indexOf('--days') + 1]) > 0 ? Number(args[args.indexOf('--days') + 1]) : 30;
const OUT_DIR = join(ROOT, 'tmp/context-audit');
const SLUG = ROOT.replace(/\//g, '-');
const PROJECT_DIR = join(HOME, '.claude/projects', SLUG);
const MEMORY_DIR = join(PROJECT_DIR, 'memory');
const LISTING_BUDGET = 30_000; // the skill listing is truncated past roughly this many chars
const INDEX_LINE_MAX = 150;
const STALE_DAYS = 7;
const t0 = Date.now();

// ---- helpers ----------------------------------------------------------------
const tok = (chars) => Math.round(chars / 4);
const read = (p) => {
	try {
		return readFileSync(p, 'utf8');
	} catch {
		return null;
	}
};
const tilde = (p) => (p.startsWith(HOME) ? '~' + p.slice(HOME.length) : p);
const show = (p) => (p.startsWith(ROOT + '/') ? relative(ROOT, p) : tilde(p));
const ls = (d) => {
	try {
		return readdirSync(d, { withFileTypes: true });
	} catch {
		return [];
	}
};
const fmt = (n) => n.toLocaleString('en-US');

// Never quote anything that looks like a credential.
const SECRET_RE =
	/(sk-[A-Za-z0-9_-]{16,}|sk_(live|test)_|rk_live_|ghp_[A-Za-z0-9]{20,}|github_pat_|gho_[A-Za-z0-9]{20,}|xox[abprs]-|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY|(api[_-]?key|secret|token|password|passwd|service[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9_\-./+]{12,})/i;
const safe = (s) => (SECRET_RE.test(String(s)) ? '[skipped: looks like a secret]' : String(s));

function parseFrontmatter(text) {
	const m = text?.match(/^---\r?\n([\s\S]*?)\r?\n---/);
	if (!m) return {};
	const out = {};
	const lines = m[1].split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const kv = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
		if (!kv) continue;
		let [, k, v] = kv;
		if (v === '' || /^[>|][+-]?$/.test(v)) {
			const buf = [];
			while (
				i + 1 < lines.length &&
				(/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')
			)
				buf.push(lines[++i].trim());
			v = buf.join(v.startsWith('|') ? '\n' : ' ').trim();
		} else if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
		out[k] = v;
	}
	return out;
}

// ---- 1. always-loaded tokens -------------------------------------------------
// `@path` imports in CLAUDE.md files, outside code fences and spans; resolved
// relative to the importing file, recursively (cycle-safe, depth 5).
function importsOf(file) {
	const text = read(file);
	if (!text) return [];
	const out = [];
	let fence = false;
	for (const raw of text.split('\n')) {
		if (/^\s*(```|~~~)/.test(raw)) fence = !fence;
		if (fence) continue;
		const line = raw.replace(/`[^`]*`/g, '');
		for (const m of line.matchAll(/(?:^|\s)@((?:~\/|\.{1,2}\/|\/)?[A-Za-z0-9_.\-/]+)/g)) {
			const ref = m[1].replace(/[.,;:)]+$/, '');
			const p = ref.startsWith('~/')
				? join(HOME, ref.slice(2))
				: ref.startsWith('/')
					? ref
					: resolve(dirname(file), ref);
			if (existsSync(p) && statSync(p).isFile()) out.push(p);
		}
	}
	return out;
}
function withImports(file, label, scope, seen = new Set(), depth = 0, via = null) {
	if (seen.has(file) || depth > 5) return [];
	seen.add(file);
	const text = read(file);
	if (text == null) return [];
	const rows = [
		{
			label: via ? `${label} → @${show(file)}` : label,
			path: show(file),
			chars: text.length,
			scope
		}
	];
	for (const imp of importsOf(file))
		rows.push(...withImports(imp, label, scope, seen, depth + 1, file));
	return rows;
}

const repoFiles = listRepoFiles(ROOT);
const alwaysRows = [];
const seenInstr = new Set();
alwaysRows.push(
	...withImports(join(HOME, '.claude/CLAUDE.md'), '~/.claude/CLAUDE.md', 'always', seenInstr)
);
alwaysRows.push(...withImports(join(ROOT, 'CLAUDE.md'), 'repo CLAUDE.md', 'always', seenInstr));
const memoryIndexPath = join(MEMORY_DIR, 'MEMORY.md');
const memoryIndexText = read(memoryIndexPath) ?? '';
alwaysRows.push({
	label: 'auto-memory index (MEMORY.md)',
	path: tilde(memoryIndexPath),
	chars: memoryIndexText.length,
	scope: 'always'
});
const nestedClaude = repoFiles.filter(
	(f) => /(^|\/)CLAUDE\.md$/.test(f) && f !== 'CLAUDE.md' && !f.startsWith('docs/archive/')
);
for (const f of nestedClaude)
	alwaysRows.push(
		...withImports(
			join(ROOT, f),
			`nested ${f}`,
			`when working in ${dirname(f)}/`,
			new Set(seenInstr)
		)
	);
const alwaysChars = alwaysRows.filter((r) => r.scope === 'always').reduce((n, r) => n + r.chars, 0);

// ---- 2. skill / agent / command listing --------------------------------------
const entries = [];
function addEntry(kind, source, name, file) {
	const fm = parseFrontmatter(read(file));
	const description = [fm.description, fm.when_to_use].filter(Boolean).join(' ');
	entries.push({
		kind,
		source,
		name: fm.name && kind === 'skill' && !name.includes(':') ? fm.name : name,
		file: show(file),
		description,
		chars: description.length,
		modelInvocable: String(fm['disable-model-invocation']).trim() !== 'true'
	});
}
function skillsIn(dir, source, prefix = '', maxDepth = 1) {
	const walk = (d, depth) => {
		for (const e of ls(d)) {
			const p = join(d, e.name);
			const isDir =
				e.isDirectory() ||
				(e.isSymbolicLink() && existsSync(p) && statSync(p).isDirectory());
			if (!isDir) continue;
			if (existsSync(join(p, 'SKILL.md')))
				addEntry('skill', source, prefix + e.name, join(p, 'SKILL.md'));
			else if (depth < maxDepth) walk(p, depth + 1);
		}
	};
	walk(dir, 1);
}
function mdIn(dir, kind, source, prefix = '') {
	const walk = (d, ns) => {
		for (const e of ls(d)) {
			const p = join(d, e.name);
			if (e.isDirectory()) walk(p, ns + e.name + ':');
			else if (e.name.endsWith('.md') && e.name !== 'README.md')
				addEntry(kind, source, prefix + ns + e.name.slice(0, -3), p);
		}
	};
	walk(dir, '');
}
skillsIn(join(ROOT, '.claude/skills'), 'project');
mdIn(join(ROOT, '.claude/agents'), 'agent', 'project');
mdIn(join(ROOT, '.claude/commands'), 'command', 'project');
skillsIn(join(HOME, '.claude/skills'), 'user', '', 3);
mdIn(join(HOME, '.claude/agents'), 'agent', 'user');
mdIn(join(HOME, '.claude/commands'), 'command', 'user');

// Enabled plugins: user settings, then project settings (project wins).
const enabled = {};
for (const p of [
	join(HOME, '.claude/settings.json'),
	join(ROOT, '.claude/settings.json'),
	join(ROOT, '.claude/settings.local.json')
]) {
	try {
		Object.assign(enabled, JSON.parse(read(p) ?? '{}').enabledPlugins ?? {});
	} catch {
		/* unreadable settings: skip */
	}
}
let installed = {};
try {
	installed =
		JSON.parse(read(join(HOME, '.claude/plugins/installed_plugins.json')) ?? '{}').plugins ??
		{};
} catch {
	/* best effort */
}
const pluginRows = [];
for (const [key, on] of Object.entries(enabled)) {
	if (!on) continue;
	const [name, market] = key.split('@');
	const recs = installed[key] ?? [];
	const rec =
		recs.find((r) => r.scope === 'project' && r.projectPath === ROOT) ??
		recs.find((r) => r.scope === 'user') ??
		recs[0];
	let dir = rec?.installPath;
	if (!dir || !existsSync(dir)) {
		const base = join(HOME, '.claude/plugins/cache', market ?? '', name);
		const versions = ls(base)
			.filter((e) => e.isDirectory())
			.map((e) => e.name)
			.sort();
		dir = versions.length ? join(base, versions.at(-1)) : null;
	}
	if (!dir || !existsSync(dir)) {
		pluginRows.push({ key, dir: null });
		continue;
	}
	const before = entries.length;
	skillsIn(join(dir, 'skills'), `plugin ${name}`, `${name}:`);
	mdIn(join(dir, 'commands'), 'command', `plugin ${name}`, `${name}:`);
	mdIn(join(dir, 'agents'), 'agent', `plugin ${name}`, `${name}:`);
	pluginRows.push({ key, dir: tilde(dir), count: entries.length - before });
}

const listed = entries.filter((e) => e.modelInvocable);
const skillListing = listed.filter((e) => e.kind !== 'agent');
const agentListing = listed.filter((e) => e.kind === 'agent');
const sumChars = (xs) => xs.reduce((n, e) => n + e.chars, 0);
const listingChars = sumChars(skillListing);
const agentChars = sumChars(agentListing);
const bare = (n) => n.split(':').at(-1);
const byBare = new Map();
for (const e of entries.filter((x) => x.kind === 'skill' || x.kind === 'command')) {
	const k = bare(e.name);
	if (!byBare.has(k)) byBare.set(k, []);
	byBare.get(k).push(e);
}
const duplicates = [...byBare.entries()]
	.filter(([, xs]) => new Set(xs.map((x) => x.source)).size > 1)
	.map(([k, xs]) => ({ name: k, where: xs.map((x) => `${x.source} (${x.name})`) }));

// ---- 3. dead references in live docs ----------------------------------------
const docScan = scanDeadPaths({
	root: ROOT,
	files: liveDocs(repoFiles).filter(
		(f) => !/<!--\s*doc-health:\s*ignore-paths/.test(read(join(ROOT, f)) ?? '')
	),
	resolver: createResolver(ROOT, repoFiles),
	readText: (f) => read(join(ROOT, f))
});
const deadDocs = docScan.filter((d) => d.dead.length).sort((a, b) => b.dead.length - a.dead.length);
const deadTotal = deadDocs.reduce((n, d) => n + d.dead.length, 0);
const deadBlocking = deadDocs.filter(isBlockingDeadPaths);
const folderOf = (f) =>
	f
		.split('/')
		.slice(0, /^(apps|packages)\//.test(f) ? 3 : 2)
		.join('/');
const deadByFolder = {};
for (const d of deadDocs) {
	const k = folderOf(d.file);
	deadByFolder[k] ??= { docs: 0, refs: 0 };
	deadByFolder[k].docs++;
	deadByFolder[k].refs += d.dead.length;
}

// ---- 4. memory health --------------------------------------------------------
const memFiles = ls(MEMORY_DIR)
	.filter((e) => e.isFile() && e.name.endsWith('.md') && e.name !== 'MEMORY.md')
	.map((e) => e.name);
const indexLines = memoryIndexText.split('\n');
const longLines = indexLines
	.map((l, i) => ({ line: i + 1, len: l.length, text: l }))
	.filter((l) => l.len > INDEX_LINE_MAX)
	.sort((a, b) => b.len - a.len);
const linked = new Set();
for (const m of memoryIndexText.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
	if (/^(https?:|mailto:)/.test(m[1])) continue;
	linked.add(decodeURIComponent(m[1]).replace(/^\.\//, ''));
}
const orphans = memFiles.filter((f) => !linked.has(f));
const missingLinks = [...linked].filter((l) => !existsSync(join(MEMORY_DIR, l)));
const STATUS_MARKER = /UNCOMMITTED|awaiting|needs (?:a )?(?:web\+worker |web |worker )?deploy/i; // literal status markers, not meaning
const staleCut = Date.now() - STALE_DAYS * 86_400_000;
const staleStatus = memFiles
	.map((f) => {
		const p = join(MEMORY_DIR, f);
		const text = read(p) ?? '';
		const m = text.match(STATUS_MARKER);
		return { file: f, mtime: statSync(p).mtimeMs, marker: m?.[0] };
	})
	.filter((x) => x.marker && x.mtime < staleCut)
	.sort((a, b) => a.mtime - b.mtime);
const indexMarkerLines = indexLines.filter((l) => STATUS_MARKER.test(l)).length;

// ---- 5. usage (optional) ------------------------------------------------------
let usage = null;
if (USAGE) usage = await scanUsage();

async function scanUsage() {
	const cutoffMs = Date.now() - DAYS * 86_400_000;
	const cutoffIso = new Date(cutoffMs).toISOString();
	const files = [];
	for (const e of ls(PROJECT_DIR)) {
		const p = join(PROJECT_DIR, e.name);
		if (e.isFile() && e.name.endsWith('.jsonl')) files.push(p);
		else if (e.isDirectory() && e.name !== 'memory')
			for (const s of ls(join(p, 'subagents')))
				if (s.name.endsWith('.jsonl')) files.push(join(p, 'subagents', s.name));
	}
	const recent = files.filter((p) => statSync(p).mtimeMs >= cutoffMs); // older files cannot hold in-window events
	const skills = new Map();
	const agents = new Map();
	const slash = new Map();
	const memReads = new Map();
	const docReads = new Map();
	const seen = new Set();
	const bump = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
	let bytes = 0;
	let lines = 0;
	let outsideDocReads = 0; // scratchpad briefs etc.; counted, not listed
	for (const p of recent) {
		bytes += statSync(p).size;
		const rl = createInterface({
			input: createReadStream(p, { encoding: 'utf8' }),
			crlfDelay: Infinity
		});
		for await (const line of rl) {
			lines++;
			const isTool = line.includes('"tool_use"') && line.includes('"type":"assistant"');
			const isCmd =
				!isTool && line.includes('<command-name>') && line.includes('"type":"user"');
			if (!isTool && !isCmd) continue;
			let d;
			try {
				d = JSON.parse(line);
			} catch {
				continue;
			}
			const ts = d.timestamp ?? '';
			if (ts < cutoffIso) continue;
			const content = d.message?.content;
			if (isTool && Array.isArray(content)) {
				for (const b of content) {
					if (b?.type !== 'tool_use' || seen.has(b.id)) continue;
					seen.add(b.id);
					const inp = b.input ?? {};
					if (b.name === 'Skill') bump(skills, String(inp.skill ?? inp.command ?? '?'));
					else if ((b.name === 'Agent' || b.name === 'Task') && inp.subagent_type)
						bump(agents, String(inp.subagent_type));
					else if (b.name === 'Read' && typeof inp.file_path === 'string') {
						const fp = inp.file_path;
						if (fp.startsWith(MEMORY_DIR + '/')) bump(memReads, basename(fp));
						else if (fp.endsWith('.md') && fp.startsWith(ROOT + '/'))
							bump(docReads, show(fp));
						else if (fp.endsWith('.md')) outsideDocReads++;
					}
				}
			} else if (isCmd) {
				const text =
					typeof content === 'string'
						? content
						: Array.isArray(content)
							? content.map((b) => b?.text ?? '').join(' ')
							: '';
				const m = text.match(/<command-name>\/?([^<\s]+)<\/command-name>/);
				if (!m) continue;
				const k = `cmd|${ts}|${m[1]}`;
				if (seen.has(k)) continue; // resumed sessions copy history
				seen.add(k);
				bump(slash, m[1]);
			}
		}
	}
	const used = new Set([...skills.keys(), ...slash.keys()].flatMap((k) => [k, bare(k)]));
	const zeroSkills = entries
		.filter((e) => e.kind !== 'agent' && !used.has(e.name) && !used.has(bare(e.name)))
		.map((e) => ({ name: e.name, source: e.source, chars: e.chars }));
	const usedAgents = new Set([...agents.keys()].flatMap((k) => [k, bare(k)]));
	const zeroAgents = entries
		.filter(
			(e) => e.kind === 'agent' && !usedAgents.has(e.name) && !usedAgents.has(bare(e.name))
		)
		.map((e) => ({ name: e.name, source: e.source, chars: e.chars }));
	const zeroMemory = memFiles.filter((f) => !memReads.has(f));
	const top = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]);
	return {
		days: DAYS,
		files: recent.length,
		totalFiles: files.length,
		mb: Math.round(bytes / 1e6),
		lines,
		skills: top(skills),
		agents: top(agents),
		slash: top(slash),
		memReads: top(memReads),
		docReads: top(docReads),
		outsideDocReads,
		zeroSkills,
		zeroAgents,
		zeroMemory
	};
}

// ---- 6. trend ------------------------------------------------------------------
const headline = {
	alwaysLoadedTokens: tok(alwaysChars),
	memoryIndexChars: memoryIndexText.length,
	listingChars,
	listingEntries: skillListing.length,
	agentListingChars: agentChars,
	duplicateSkills: duplicates.length,
	deadRefs: deadTotal,
	docsWithDeadRefs: deadDocs.length,
	docsOverStrictBar: deadBlocking.length,
	memoryLongLines: longLines.length,
	memoryOrphans: orphans.length,
	memoryMissingLinks: missingLinks.length,
	memoryStaleStatus: staleStatus.length,
	...(usage
		? { zeroUseSkills: usage.zeroSkills.length, zeroReadMemoryFiles: usage.zeroMemory.length }
		: {})
};
mkdirSync(OUT_DIR, { recursive: true });
const histPath = join(OUT_DIR, 'history.json');
let history = [];
try {
	history = JSON.parse(read(histPath) ?? '[]');
} catch {
	history = [];
}
const prev = history.at(-1)?.headline ?? null;
history.push({ at: new Date().toISOString(), usage: Boolean(usage), headline });
writeFileSync(histPath, JSON.stringify(history.slice(-100), null, 2));
const delta = (k) => {
	if (!prev || prev[k] == null || headline[k] == null) return '';
	const d = headline[k] - prev[k];
	return d === 0 ? '±0' : d > 0 ? `+${fmt(d)}` : `−${fmt(-d)}`;
};

// ---- render ----------------------------------------------------------------------
const HEADLINE_LABELS = {
	alwaysLoadedTokens: 'Always-loaded tokens (instructions + memory index)',
	memoryIndexChars: 'Memory index chars',
	listingChars: `Skill + command listing chars (budget ~${fmt(LISTING_BUDGET)})`,
	listingEntries: 'Model-invocable skills + commands',
	agentListingChars: 'Agent listing chars',
	duplicateSkills: 'Skill names in 2+ sources',
	deadRefs: 'Dead path references in live docs',
	docsWithDeadRefs: 'Live docs with a dead reference',
	docsOverStrictBar: 'Docs over the strict bar (≥3 dead or ≥50%)',
	memoryLongLines: `Memory index lines > ${INDEX_LINE_MAX} chars`,
	memoryOrphans: 'Memory files not linked from the index',
	memoryMissingLinks: 'Index links to missing files',
	memoryStaleStatus: `Memory files with a status marker, > ${STALE_DAYS} days old`,
	zeroUseSkills: `Skills/commands unused in ${DAYS} days`,
	zeroReadMemoryFiles: `Memory files not read in ${DAYS} days`
};
const sortedListing = [...skillListing].sort((a, b) => b.chars - a.chars);
const age = (ms) => `${Math.floor((Date.now() - ms) / 86_400_000)}d`;

const md = [];
md.push(`# Context audit — ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, '');
md.push(
	`Repo: \`${tilde(ROOT)}\` · ${usage ? `usage over ${DAYS} days` : 'no usage scan (pass --usage)'} · ${((Date.now() - t0) / 1000).toFixed(1)}s`,
	''
);
md.push('## Headline', '', '| Metric | Now | Δ vs last run |', '|---|---:|---:|');
for (const [k, v] of Object.entries(headline))
	md.push(`| ${HEADLINE_LABELS[k] ?? k} | ${fmt(v)} | ${delta(k)} |`);
md.push(
	'',
	'## 1. Always-loaded tokens (chars / 4)',
	'',
	'| Source | Loads | Chars | ≈Tokens |',
	'|---|---|---:|---:|'
);
for (const r of alwaysRows)
	md.push(`| ${r.label} | ${r.scope} | ${fmt(r.chars)} | ${fmt(tok(r.chars))} |`);
md.push(`| **Always-on total** | | **${fmt(alwaysChars)}** | **${fmt(tok(alwaysChars))}** |`, '');
md.push(
	`Skill + command listing adds ≈${fmt(tok(listingChars))} tokens and the agent listing ≈${fmt(tok(agentChars))} on every turn.`,
	''
);
md.push('## 2. Skill / agent / command listing', '');
md.push(
	`${skillListing.length} model-invocable skills + commands, **${fmt(listingChars)} description chars**` +
		(listingChars > LISTING_BUDGET
			? ` — **OVER the ~${fmt(LISTING_BUDGET)} budget; descriptions past it get dropped.**`
			: ` (under ~${fmt(LISTING_BUDGET)}).`),
	`Agents: ${agentListing.length}, ${fmt(agentChars)} chars. Excluded (disable-model-invocation): ${entries.length - listed.length}.`,
	''
);
const bySource = {};
for (const e of listed) {
	bySource[e.source] ??= { n: 0, chars: 0 };
	bySource[e.source].n++;
	bySource[e.source].chars += e.chars;
}
md.push('| Source | Entries | Chars |', '|---|---:|---:|');
for (const [s, v] of Object.entries(bySource).sort((a, b) => b[1].chars - a[1].chars))
	md.push(`| ${s} | ${v.n} | ${fmt(v.chars)} |`);
md.push(
	'',
	'Enabled plugins: ' +
		(pluginRows.map((p) => `${p.key}${p.dir ? ` (${p.count})` : ' (not found)'}`).join(', ') ||
			'none'),
	''
);
md.push('Largest descriptions:', '', '| Name | Kind | Source | Chars |', '|---|---|---|---:|');
for (const e of sortedListing.slice(0, 15))
	md.push(`| ${e.name} | ${e.kind} | ${e.source} | ${fmt(e.chars)} |`);
md.push('', `Duplicates (same name in two sources): ${duplicates.length ? '' : 'none'}`);
for (const d of duplicates) md.push(`- **${d.name}**: ${d.where.join(' · ')}`);
md.push('', '## 3. Dead references in live docs', '');
md.push(
	`${fmt(deadTotal)} dead path references across ${deadDocs.length} live docs (docs/archive excluded); ${deadBlocking.length} docs over the strict bar.`,
	''
);
md.push('| Doc | Dead / cited | Sample |', '|---|---:|---|');
for (const d of deadDocs.slice(0, 20))
	md.push(
		`| ${d.file} | ${d.dead.length}/${d.total} | ${d.dead
			.slice(0, 2)
			.map((x) => '`' + safe(x.ref) + '`')
			.join(', ')} |`
	);
md.push('', 'By folder:', '', '| Folder | Docs | Dead refs |', '|---|---:|---:|');
for (const [f, v] of Object.entries(deadByFolder).sort((a, b) => b[1].refs - a[1].refs))
	md.push(`| ${f} | ${v.docs} | ${v.refs} |`);
md.push('', '## 4. Memory health', '');
md.push(
	`Index: ${fmt(memoryIndexText.length)} chars, ${indexLines.length} lines, ${indexMarkerLines} lines carrying a status marker. ${memFiles.length} topic files.`,
	''
);
md.push(`### Index lines over ${INDEX_LINE_MAX} chars (${longLines.length})`, '');
for (const l of longLines.slice(0, 25))
	md.push(`- L${l.line} (${l.len}): ${safe(l.text.slice(0, 110))}…`);
md.push(
	'',
	`### Files not linked from the index (${orphans.length})`,
	'',
	...orphans.map((f) => `- ${f}`)
);
md.push(
	'',
	`### Index links to missing files (${missingLinks.length})`,
	'',
	...missingLinks.map((f) => `- ${f}`)
);
md.push(
	'',
	`### Status marker older than ${STALE_DAYS} days (${staleStatus.length}) — heuristic, review by hand`,
	''
);
md.push(
	'A literal UNCOMMITTED / awaiting / needs-deploy marker in a file not touched for a week. It may still be true; check git before deleting.',
	''
);
for (const s of staleStatus)
	md.push(`- ${s.file} — "${s.marker}", last touched ${age(s.mtime)} ago`);
if (usage) {
	md.push('', `## 5. Usage — last ${DAYS} days`, '');
	md.push(
		`Scanned ${usage.files} of ${usage.totalFiles} transcripts (${fmt(usage.mb)} MB, ${fmt(usage.lines)} lines).`,
		''
	);
	md.push(
		'| Skill (Skill tool) | Calls |',
		'|---|---:|',
		...usage.skills.slice(0, 25).map(([k, v]) => `| ${k} | ${v} |`),
		''
	);
	md.push(
		'| Slash command | Uses |',
		'|---|---:|',
		...usage.slash.slice(0, 20).map(([k, v]) => `| ${k} | ${v} |`),
		''
	);
	md.push(
		'| Subagent type | Spawns |',
		'|---|---:|',
		...usage.agents.slice(0, 20).map(([k, v]) => `| ${k} | ${v} |`),
		''
	);
	md.push(
		'| Memory file | Reads |',
		'|---|---:|',
		...usage.memReads.slice(0, 20).map(([k, v]) => `| ${k} | ${v} |`),
		''
	);
	md.push(
		`Repo docs only; ${usage.outsideDocReads} reads of .md files outside the repo (scratchpads, briefs) not listed.`,
		''
	);
	md.push(
		'| Doc (*.md) | Reads |',
		'|---|---:|',
		...usage.docReads.slice(0, 20).map(([k, v]) => `| ${k} | ${v} |`),
		''
	);
	md.push(`### Skills/commands with zero use (${usage.zeroSkills.length})`, '');
	md.push(
		usage.zeroSkills.map((z) => `${z.name} (${z.source}, ${z.chars} chars)`).join(' · ') ||
			'none',
		''
	);
	md.push(
		`### Agents with zero spawns (${usage.zeroAgents.length})`,
		'',
		usage.zeroAgents.map((z) => `${z.name} (${z.source})`).join(' · ') || 'none',
		''
	);
	md.push(
		`### Memory files never read (${usage.zeroMemory.length})`,
		'',
		usage.zeroMemory.join(' · ') || 'none',
		''
	);
}
md.push(
	'',
	'## 6. Trend',
	'',
	`Snapshot saved to \`tmp/context-audit/history.json\` (${history.length} run${history.length === 1 ? '' : 's'}). Δ column above compares with the previous run${prev ? ` (${history.at(-2).at})` : ' (none yet)'}.`,
	''
);
writeFileSync(join(OUT_DIR, 'report.md'), md.join('\n'));

// ---- html ----------------------------------------------------------------------
const esc = (s) =>
	safe(s).replace(
		/[&<>"]/g,
		(c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
	);
const bar = (v, max, cls = '') =>
	`<div class="bar"><span class="${cls}" style="width:${max ? Math.max(0.5, Math.min(100, (v / max) * 100)).toFixed(1) : 0}%"></span></div>`;
const table = (head, rows) =>
	`<div class="tw"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const tiles = Object.entries(headline)
	.map(([k, v]) => {
		const d = delta(k);
		const warn =
			(k === 'listingChars' && v > LISTING_BUDGET) ||
			(/dead|Orphans|Missing|Stale|LongLines|zero|duplicate|OverStrict/i.test(k) && v > 0);
		return `<div class="tile${warn ? ' warn' : ''}"><div class="num">${fmt(v)}</div><div class="lbl">${esc(HEADLINE_LABELS[k] ?? k)}</div>${d ? `<div class="delta">${d} vs last</div>` : ''}</div>`;
	})
	.join('');
const maxAlways = Math.max(...alwaysRows.map((r) => r.chars), 1);
const maxDesc = Math.max(...sortedListing.map((e) => e.chars), 1);
const maxDead = Math.max(...deadDocs.map((d) => d.dead.length), 1);
const maxFolder = Math.max(...Object.values(deadByFolder).map((v) => v.refs), 1);
const budgetPct = Math.min(100, (listingChars / LISTING_BUDGET) * 100);
const h = [];
h.push(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Context Audit</title><style>
:root{--bg:#fafaf7;--fg:#1d1d1b;--mut:#6b6b66;--line:#e3e2dc;--card:#fff;--acc:#2f6f5e;--warn:#b5482f;--bar:#e9e8e2}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ecebe6;--mut:#9c9b95;--line:#2c2c2a;--card:#1c1c1a;--acc:#6cc0a6;--warn:#f08a6c;--bar:#2a2a28}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:1080px;margin:0 auto;padding:24px 16px 64px}h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:36px 0 10px;padding-top:12px;border-top:1px solid var(--line)}h3{font-size:15px;margin:20px 0 6px}
.mut{color:var(--mut)}.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px;margin:16px 0}
.tile{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px}.tile .num{font-size:24px;font-weight:650;font-variant-numeric:tabular-nums}.tile .lbl{font-size:12.5px;color:var(--mut)}.tile .delta{font-size:12px;margin-top:4px}
.tile.warn .num{color:var(--warn)}.tw{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13.5px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{font-weight:600;color:var(--mut)}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}.bar{background:var(--bar);border-radius:3px;height:10px;min-width:80px}.bar span{display:block;height:100%;background:var(--acc);border-radius:3px}.bar span.w{background:var(--warn)}
code{font:12.5px ui-monospace,Menlo,monospace;word-break:break-all}.budget{position:relative;height:18px;background:var(--bar);border-radius:4px;margin:8px 0}.budget span{position:absolute;inset:0 auto 0 0;background:var(--acc);border-radius:4px}.budget span.w{background:var(--warn)}
.chips{display:flex;flex-wrap:wrap;gap:6px}.chip{border:1px solid var(--line);border-radius:999px;padding:2px 9px;font-size:12.5px;background:var(--card)}
</style></head><body><main>`);
h.push(
	`<h1>Context audit</h1><div class="mut">${esc(tilde(ROOT))} · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · ${usage ? `usage over ${DAYS} days` : 'no usage scan (run with --usage)'}</div>`
);
h.push(`<div class="tiles">${tiles}</div>`);
h.push(
	`<h2>1. Always-loaded tokens</h2><p class="mut">Characters ÷ 4. "always" rows load on every session; nested files load when working in that folder.</p>`
);
h.push(
	table(
		['Source', 'Loads', '<span class="n">≈Tokens</span>', ''],
		alwaysRows.map((r) => [
			esc(r.label),
			esc(r.scope),
			`<span class="n">${fmt(tok(r.chars))}</span>`,
			bar(r.chars, maxAlways, r.label.includes('memory') ? 'w' : '')
		])
	)
);
h.push(
	`<p><b>Always-on total ≈ ${fmt(tok(alwaysChars))} tokens</b>, plus ≈${fmt(tok(listingChars))} for the skill listing and ≈${fmt(tok(agentChars))} for the agent listing.</p>`
);
h.push(
	`<h2>2. Skill / agent / command listing</h2><p>${skillListing.length} model-invocable skills + commands use <b>${fmt(listingChars)}</b> of ~${fmt(LISTING_BUDGET)} chars${listingChars > LISTING_BUDGET ? ' — <b style="color:var(--warn)">over budget, later descriptions are dropped</b>' : ''}.</p>`
);
h.push(
	`<div class="budget"><span class="${listingChars > LISTING_BUDGET ? 'w' : ''}" style="width:${budgetPct.toFixed(1)}%"></span></div>`
);
h.push(
	table(
		['Source', 'Entries', 'Chars', ''],
		Object.entries(bySource)
			.sort((a, b) => b[1].chars - a[1].chars)
			.map(([s, v]) => [esc(s), v.n, fmt(v.chars), bar(v.chars, listingChars)])
	)
);
h.push(`<h3>Largest descriptions</h3>`);
h.push(
	table(
		['Name', 'Kind', 'Source', 'Chars', ''],
		sortedListing
			.slice(0, 15)
			.map((e) => [esc(e.name), e.kind, esc(e.source), fmt(e.chars), bar(e.chars, maxDesc)])
	)
);
h.push(
	`<h3>Duplicates (${duplicates.length})</h3>${
		duplicates.length
			? table(
					['Name', 'Where'],
					duplicates.map((d) => [esc(d.name), esc(d.where.join(' · '))])
				)
			: '<p class="mut">none</p>'
	}`
);
h.push(
	`<p class="mut">Enabled plugins: ${esc(pluginRows.map((p) => `${p.key}${p.dir ? ` (${p.count})` : ' (not found)'}`).join(', ') || 'none')}. Agents: ${agentListing.length} (${fmt(agentChars)} chars).</p>`
);
h.push(
	`<h2>3. Dead references in live docs</h2><p><b>${fmt(deadTotal)}</b> dead path references across ${deadDocs.length} live docs; ${deadBlocking.length} over the strict bar (≥3 dead, or ≥50% dead with ≥2).</p>`
);
h.push(
	table(
		['Doc', 'Dead/cited', '', 'Sample'],
		deadDocs.slice(0, 20).map((d) => [
			`<code>${esc(d.file)}</code>`,
			`${d.dead.length}/${d.total}`,
			bar(d.dead.length, maxDead, 'w'),
			d.dead
				.slice(0, 2)
				.map((x) => `<code>${esc(x.ref)}</code>`)
				.join('<br>')
		])
	)
);
h.push(`<h3>By folder</h3>`);
h.push(
	table(
		['Folder', 'Docs', 'Dead refs', ''],
		Object.entries(deadByFolder)
			.sort((a, b) => b[1].refs - a[1].refs)
			.map(([f, v]) => [
				`<code>${esc(f)}</code>`,
				v.docs,
				v.refs,
				bar(v.refs, maxFolder, 'w')
			])
	)
);
h.push(
	`<h2>4. Memory health</h2><p>Index ${fmt(memoryIndexText.length)} chars (≈${fmt(tok(memoryIndexText.length))} tokens), ${indexLines.length} lines, ${indexMarkerLines} with a status marker. ${memFiles.length} topic files.</p>`
);
h.push(`<h3>Index lines over ${INDEX_LINE_MAX} chars (${longLines.length})</h3>`);
h.push(
	longLines.length
		? table(
				['Line', 'Chars', '', 'Start'],
				longLines
					.slice(0, 25)
					.map((l) => [
						l.line,
						l.len,
						bar(l.len, longLines[0].len, 'w'),
						esc(l.text.slice(0, 100)) + '…'
					])
			)
		: '<p class="mut">none</p>'
);
h.push(
	`<h3>Not linked from the index (${orphans.length})</h3><div class="chips">${orphans.map((f) => `<span class="chip">${esc(f)}</span>`).join('') || '<span class="mut">none</span>'}</div>`
);
h.push(
	`<h3>Index links to missing files (${missingLinks.length})</h3><div class="chips">${missingLinks.map((f) => `<span class="chip">${esc(f)}</span>`).join('') || '<span class="mut">none</span>'}</div>`
);
h.push(
	`<h3>Status marker older than ${STALE_DAYS} days (${staleStatus.length}) <span class="mut">— heuristic</span></h3><p class="mut">Literal UNCOMMITTED / awaiting / needs-deploy text in a file untouched for a week. May still be true; check git first.</p>`
);
h.push(
	staleStatus.length
		? table(
				['File', 'Marker', 'Untouched'],
				staleStatus.map((s) => [esc(s.file), esc(s.marker), age(s.mtime)])
			)
		: '<p class="mut">none</p>'
);
if (usage) {
	const maxOf = (xs) => Math.max(...xs.map(([, v]) => v), 1);
	const usageTable = (title, rows, label) =>
		`<h3>${title}</h3>` +
		(rows.length
			? table(
					[label, 'Count', ''],
					rows.slice(0, 20).map(([k, v]) => [esc(k), v, bar(v, maxOf(rows))])
				)
			: '<p class="mut">none</p>');
	h.push(
		`<h2>5. Usage — last ${DAYS} days</h2><p class="mut">${usage.files} of ${usage.totalFiles} transcripts, ${fmt(usage.mb)} MB, ${fmt(usage.lines)} lines.</p>`
	);
	h.push(usageTable('Skill tool calls', usage.skills, 'Skill'));
	h.push(usageTable('Slash commands', usage.slash, 'Command'));
	h.push(usageTable('Subagent spawns', usage.agents, 'Type'));
	h.push(usageTable('Memory file reads', usage.memReads, 'File'));
	h.push(usageTable('Repo doc reads (*.md)', usage.docReads, 'Doc'));
	h.push(
		`<p class="mut">${usage.outsideDocReads} reads of .md files outside the repo (scratchpads, briefs) are not listed.</p>`
	);
	h.push(
		`<h3>Skills/commands with zero use (${usage.zeroSkills.length})</h3><div class="chips">${usage.zeroSkills.map((z) => `<span class="chip" title="${esc(z.source)}">${esc(z.name)} · ${z.chars}</span>`).join('') || '<span class="mut">none</span>'}</div>`
	);
	h.push(
		`<h3>Agents with zero spawns (${usage.zeroAgents.length})</h3><div class="chips">${usage.zeroAgents.map((z) => `<span class="chip">${esc(z.name)}</span>`).join('') || '<span class="mut">none</span>'}</div>`
	);
	h.push(
		`<h3>Memory files never read (${usage.zeroMemory.length})</h3><div class="chips">${usage.zeroMemory.map((f) => `<span class="chip">${esc(f)}</span>`).join('') || '<span class="mut">none</span>'}</div>`
	);
}
const trendKeys = ['alwaysLoadedTokens', 'listingChars', 'deadRefs', 'memoryIndexChars'];
h.push(
	`<h2>6. Trend</h2><p class="mut">${history.length} run(s) in tmp/context-audit/history.json.</p>`
);
h.push(
	table(
		['Run', ...trendKeys.map((k) => esc(HEADLINE_LABELS[k]))],
		history
			.slice(-10)
			.reverse()
			.map((r) => [
				r.at.slice(0, 16).replace('T', ' '),
				...trendKeys.map((k) => fmt(r.headline[k] ?? 0))
			])
	)
);
h.push(
	`<p class="mut">Run after every model release: delete what the new model no longer needs, then measure again.</p></main></body></html>`
);
writeFileSync(join(OUT_DIR, 'report.html'), h.join('\n'));

// ---- console ----------------------------------------------------------------------
console.log(
	`context-audit (${((Date.now() - t0) / 1000).toFixed(1)}s)${usage ? ` — usage over ${DAYS} days` : ''}`
);
for (const [k, v] of Object.entries(headline))
	console.log(`  ${(HEADLINE_LABELS[k] ?? k).padEnd(62)} ${fmt(v).padStart(8)}  ${delta(k)}`);
console.log(`\n  ${show(join(OUT_DIR, 'report.md'))}\n  ${show(join(OUT_DIR, 'report.html'))}`);

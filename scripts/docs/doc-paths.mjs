// scripts/docs/doc-paths.mjs
// Shared "does this doc cite files that exist?" logic, used by
// scripts/docs/check-doc-health.mjs and scripts/context-audit/context-audit.mjs.
//
// Structural only: it extracts repo-path-shaped strings and checks them against
// the working tree. It never interprets what the surrounding prose means.

import { execSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

// docs/archive holds superseded docs kept for history (hidden from ripgrep by
// the root `.ignore`). It is out of scope for every health check.
export const ARCHIVE = /^docs\/archive\//;

// Docs excluded from health checks. Marketing is a deliberate write-only lane;
// generated files are owned by their generators.
export const EXCLUDE = [
	ARCHIVE,
	/^docs\/marketing\//,
	/^docs\/research-library\//,
	/^apps\/web\/src\/content\//, // published blog/doc content, renders to users
	/^\.vercel\//,
	/\.svelte-kit\//,
	/^packages\/shared-types\/src\/functions\//, // hand-maintained SQL snapshots; see function-defs.md header
	/node_modules/
];

// The working tree, not the index: tracked files that still exist plus new
// files git would add. A doc moved or deleted but not yet committed is checked
// (or skipped) as it is on disk, so the gate matches what the commit will hold.
export function listRepoFiles(root) {
	return execSync('git ls-files --cached --others --exclude-standard', {
		cwd: root,
		maxBuffer: 1 << 28
	})
		.toString()
		.split('\n')
		.filter((f) => f && !f.includes('node_modules/') && existsSync(join(root, f)));
}

export function liveDocs(repoFiles) {
	return repoFiles.filter((f) => f.endsWith('.md') && !EXCLUDE.some((re) => re.test(f)));
}

// ---- extraction -------------------------------------------------------------
// A path starts at a known top-level folder (or the SvelteKit `$lib` alias) and
// ends in a file extension. Segment characters include `[`, `]` and `+` so
// SvelteKit routes (`[id]`, `+page.svelte`, `+server.ts`) are seen, and a
// `(group)` segment is allowed when a `/` follows it.
const SEG = String.raw`(?:[A-Za-z0-9._\-\[\]+@]|\([A-Za-z0-9_-]+\)(?=\/)|\/)`;
const PREFIX = String.raw`(?:apps|packages|supabase|scripts|docs|src|static|\.claude|\.github|\.agents|\$lib)\/`;
export const PATH_RE = new RegExp(
	String.raw`(?:^|[\s\x60"'(\[])(${PREFIX}${SEG}+\.[A-Za-z0-9]{1,6})(?![A-Za-z0-9])`,
	'gm'
);

// Strings shaped like paths that are templates, not citations.
function isPlaceholder(ref) {
	if (ref.replace(/\[\.\.\./g, '[').includes('...')) return true; // `[...slug]` is a real route
	if (/YYYY|XXX|NNNN|\/x\.[a-z]+$/.test(ref)) return true;
	return false;
}

// Returns Map<ref, firstLineNumber> for every distinct path the doc cites.
export function extractPathRefs(text) {
	// Unescape markdown-escaped route characters (`\[id\]`, `\+page`) in place;
	// one-for-one removal keeps line numbers intact.
	const src = text.replace(/\\([\[\]+])/g, '$1');
	const lineStarts = [0];
	for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
	const lineOf = (idx) => {
		let lo = 0;
		let hi = lineStarts.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (lineStarts[mid] <= idx) lo = mid;
			else hi = mid - 1;
		}
		return lo + 1;
	};
	const refs = new Map();
	PATH_RE.lastIndex = 0;
	let m;
	while ((m = PATH_RE.exec(src))) {
		let ref = m[1].replace(/[.,;:)\]]+$/, '');
		if (ref.includes('%')) {
			try {
				ref = decodeURIComponent(ref);
			} catch {
				/* keep raw */
			}
		}
		if (isPlaceholder(ref)) continue;
		if (!refs.has(ref)) refs.set(ref, lineOf(m.index + m[0].indexOf(m[1])));
	}
	return refs;
}

// ---- resolution -------------------------------------------------------------
const BASES = ['', 'apps/web/', 'apps/worker/', 'apps/mobile/', 'packages/'];
const ROUTE_GROUP = /\/\([^/]+\)(?=\/)/g;

export function createResolver(root, repoFiles) {
	// SvelteKit route groups do not change the URL, and docs often cite a route
	// without its group (`src/routes/projects/[id]/+page.svelte` for
	// `src/routes/(app)/projects/[id]/+page.svelte`). Index every route file and
	// folder by its group-free path so either spelling resolves.
	const routeKeys = new Set();
	for (const f of repoFiles) {
		if (!f.includes('/routes/')) continue;
		const key = f.replace(ROUTE_GROUP, '');
		routeKeys.add(key);
	}
	// Existence = what git would ship (tracked + addable files and their folders), not the
	// local disk: a gitignored file (a .env, local-only personal docs) exists on a laptop but
	// not in CI, and the gate must give the same answer in both places.
	const shipped = new Set();
	for (const f of repoFiles) {
		shipped.add(f);
		let i = f.lastIndexOf('/');
		while (i > 0) {
			shipped.add(f.slice(0, i));
			i = f.lastIndexOf('/', i - 1);
		}
	}
	const cache = new Map();
	// A path .gitignore covers on purpose (build output, .env, local-only files) is local by
	// design, not dead. One batched `git check-ignore --stdin` over every candidate the live
	// docs cite (first time it's needed); a single call per path only for anything missed.
	const candidatesFor = (ref, docDir) =>
		ref.startsWith('$lib/')
			? ['apps/web/src/lib/' + ref.slice(5)]
			: BASES.map((b) => b + ref).concat([normalize(join(docDir, ref))]);
	const askable = (n) => !n.startsWith('..') && !n.startsWith('/') && n.includes('/');
	const ignored = new Set();
	const asked = new Set();
	const prefetch = () => {
		for (const f of liveDocs(repoFiles)) {
			let text;
			try {
				text = readFileSync(join(root, f), 'utf8');
			} catch {
				continue;
			}
			for (const [ref] of extractPathRefs(text))
				for (const c of candidatesFor(ref, dirname(f)))
					for (const x of [c, c + '.ts', c + '.js', c + '.svelte.ts']) {
						const n = normalize(x).replace(/\/+$/, '');
						if (!shipped.has(n) && askable(n)) asked.add(n);
					}
		}
		const r = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
			cwd: root,
			input: [...asked].join('\n'),
			maxBuffer: 1 << 28
		});
		for (const line of String(r.stdout || '').split('\n')) if (line) ignored.add(line);
	};
	let prefetched = false;
	const intentionallyIgnored = (n) => {
		if (!prefetched) {
			prefetched = true;
			prefetch();
		}
		if (ignored.has(n)) return true;
		if (asked.has(n)) return false;
		asked.add(n);
		const hit =
			spawnSync('git', ['check-ignore', '-q', '--no-index', n], { cwd: root }).status === 0;
		if (hit) ignored.add(n);
		return hit;
	};
	const exists = (c) => {
		const n = normalize(c).replace(/\/+$/, '');
		if (shipped.has(n)) return true;
		if (askable(n) && intentionallyIgnored(n)) return true;
		return c.includes('/routes/') && routeKeys.has(normalize(c).replace(ROUTE_GROUP, ''));
	};
	return function resolves(ref, docDir) {
		const key = `${ref}|${docDir}`;
		if (cache.has(key)) return cache.get(key);
		const cands = candidatesFor(ref, docDir);
		// Import specifiers drop the extension (`$lib/stores/toast.store` for
		// `toast.store.ts`), so try the common ones before calling a ref dead.
		const ok =
			cands.some(exists) ||
			cands.some((c) => ['.ts', '.js', '.svelte.ts'].some((ext) => exists(c + ext)));
		cache.set(key, ok);
		return ok;
	};
}

// ---- scan -------------------------------------------------------------------
// Returns [{ file, total, dead: [{ ref, line }] }] for docs that cite any path.
export function scanDeadPaths({ root, files, resolver, readText }) {
	const out = [];
	for (const file of files) {
		const text = readText(file);
		if (text == null) continue;
		const refs = extractPathRefs(text);
		if (!refs.size) continue;
		const docDir = dirname(file);
		const dead = [];
		for (const [ref, line] of refs) if (!resolver(ref, docDir)) dead.push({ ref, line });
		out.push({ file, total: refs.size, dead });
	}
	return out;
}

// ---- strict thresholds ------------------------------------------------------
// A live doc blocks `--strict` when it has 3+ dead references, or when at least
// half of what it cites is dead and that is more than a single reference (one
// dead path out of one is reported, but is too often a planned file or an
// example to fail a build on).
export const STRICT_MIN_DEAD = 3;
export const STRICT_RATIO = 0.5;
export const STRICT_RATIO_MIN_DEAD = 2;
export function isBlockingDeadPaths({ total, dead }) {
	const n = dead.length;
	if (n >= STRICT_MIN_DEAD) return true;
	return n >= STRICT_RATIO_MIN_DEAD && n / total >= STRICT_RATIO;
}

// A doc marked historical, which now belongs in docs/archive/ instead.
export const STAMPED_RE =
	/<!--\s*doc-status:\s*(point-in-time|archived|stale-runbook)|\*\*Point-in-time document\.\*\*/;

// apps/web/vite.config.ts
import { fileURLToPath, URL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSourceProvenance } from '../../packages/agentic-chat-runtime/src/provenance.mts';
import { defineConfig, type Plugin } from 'vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { visualizer } from 'rollup-plugin-visualizer';
import viteCompression from 'vite-plugin-compression';
import { createAgenticChatRuntimeSourceAliases } from '../../packages/agentic-chat-runtime/source-entrypoints.mts';

export const agenticChatRuntimeSourceAliases = createAgenticChatRuntimeSourceAliases(
	new URL('../../packages/agentic-chat-runtime/', import.meta.url)
);

const workspacePackagesDir = fileURLToPath(new URL('../../packages/', import.meta.url));

// Workspace packages such as @buildos/shared-types resolve to their built dist. Watch those
// builds so a package rebuild reloads the running dev server; ignoring them left the browser
// on a stale copy that lacked newly added exports and 500'd every page importing them.
function isIgnoredDistPath(file: string): boolean {
	const inDist = file.includes('/dist/') || file.endsWith('/dist');
	return inDist && !file.startsWith(workspacePackagesDir);
}

// SvelteKit stamps each build twice in its client runtime chunk: the version (the build time)
// and a page variable named after it (`globalThis.__sveltekit_<hash>`). About 120 other chunks
// import that chunk, so every deploy renamed them even when their code was unchanged, and
// returning visitors downloaded them again (measured 2026-12-09: 34% of all client code re-sent
// between two builds a day apart, against 10% really changed). This keeps both out of the code:
//   - the browser reads the version from the page: hooks.server.ts writes it onto
//     <html data-build-version>. The new-deploy check (version.json against this value) still
//     works because pages are never cached.
//   - the page variable gets one fixed name, on the server (which writes it into each page) and
//     in the browser (which reads it). Its build-specific name only matters when two SvelteKit
//     apps share one page, which never happens here.
// Each rewrite fails the build if SvelteKit's source changed under it.
const STABLE_PAGE_GLOBAL = '__sveltekit_buildos';
function stableKitChunks(): Plugin {
	const kitFile = (path: string) =>
		new RegExp(`/@sveltejs/kit/src/runtime/${path.replace(/[.]/g, '\\.')}$`);
	const rewrites = [
		{
			environment: 'client',
			file: kitFile('app/env/internal.js'),
			from: /export const version = [^;\n]+;/,
			to: "export const version = typeof document === 'undefined' ? '' : (document.documentElement.dataset.buildVersion ?? '');"
		},
		{
			environment: 'client',
			file: kitFile('client/client.js'),
			from: /__SVELTEKIT_PAYLOAD__|globalThis\.__sveltekit_(?!dev\b)[a-z0-9]+/g,
			to: `globalThis.${STABLE_PAGE_GLOBAL}`
		},
		{
			environment: 'client',
			file: kitFile('app/paths/internal/client.js'),
			from: /__SVELTEKIT_PAYLOAD__|globalThis\.__sveltekit_(?!dev\b)[a-z0-9]+/g,
			to: `globalThis.${STABLE_PAGE_GLOBAL}`
		},
		{
			environment: 'server',
			file: kitFile('server/utils.js'),
			from: /`__sveltekit_\$\{options\.version_hash\}`/,
			to: `'${STABLE_PAGE_GLOBAL}'`
		}
	];
	const done = new Set<number>();
	return {
		name: 'buildos-stable-kit-chunks',
		apply: 'build',
		enforce: 'pre',
		transform(code, id) {
			const environment = this.environment.config.consumer;
			let next = code;
			rewrites.forEach((rewrite, index) => {
				if (rewrite.environment !== environment || !rewrite.file.test(id)) return;
				const rewritten = next.replace(rewrite.from, rewrite.to);
				if (rewritten === next)
					this.error(`SvelteKit changed ${id}: update stableKitChunks in vite.config.ts`);
				next = rewritten;
				done.add(index);
			});
			return next === code ? undefined : { code: next, map: null };
		},
		generateBundle(_options, bundle) {
			// The server writes the fixed name into pages, so browser code reading any other
			// (say a new SvelteKit module, or $env/dynamic/public) would find nothing.
			if (this.environment.config.consumer !== 'client') return;
			for (const chunk of Object.values(bundle)) {
				const stray =
					chunk.type === 'chunk' &&
					chunk.code.match(/__sveltekit_(?!dev\b|buildos\b)[a-z0-9]{4,}\b/)?.[0];
				if (stray)
					this.error(
						`${chunk.fileName} reads ${stray}, but pages define ${STABLE_PAGE_GLOBAL}: extend stableKitChunks in vite.config.ts`
					);
			}
		},
		buildEnd() {
			const environment = this.environment.config.consumer;
			const missed = rewrites.filter(
				(rewrite, index) => rewrite.environment === environment && !done.has(index)
			);
			if (missed.length)
				this.error(
					`stableKitChunks never saw ${missed.map((r) => r.file.source).join(', ')}: update vite.config.ts`
				);
		}
	};
}

export default defineConfig(({ mode }) => {
	const isDev = mode === 'development';
	const isProd = mode === 'production';
	// Vercel handles transport compression at the edge. Emitting compressed SSR artifacts makes
	// the adapter trace transient .gz/.br files and can fail packaging after a successful bundle.
	const isVercel = Boolean(process.env.VERCEL);
	const isAnalyze = process.env.ANALYZE === 'true';
	// Each dev server needs its own dependency cache. Multiple local/Codex
	// servers can run from this directory at once, and sharing node_modules/.vite
	// lets one server replace another server's pre-bundled Svelte runtime.
	const cacheDir = isDev ? join(tmpdir(), 'buildos-vite-cache', String(process.pid)) : undefined;
	// Keep dep pre-bundles stable in local dev unless explicitly forced.
	const forceOptimizeDeps = process.env.VITE_FORCE_OPTIMIZE_DEPS === 'true';
	const hmrPortEnv = process.env.VITE_HMR_PORT?.trim();
	const parsedHmrPort = hmrPortEnv ? Number.parseInt(hmrPortEnv, 10) : 24678;
	const hmrPort =
		hmrPortEnv?.toLowerCase() === 'auto' || !Number.isFinite(parsedHmrPort)
			? undefined
			: parsedHmrPort;

	// Extra dev-server hostnames (comma-separated). Use when tunneling through
	// ngrok/cloudflared with a specific subdomain that isn't covered by the
	// wildcard entries below (ngrok-free.app, ngrok.io).
	const extraAllowedHosts = (process.env.VITE_DEV_ALLOWED_HOSTS ?? '')
		.split(',')
		.map((h) => h.trim())
		.filter(Boolean);

	// CodeMirror extensions rely on instanceof checks across packages; keep the
	// lazy-loaded editor on one resolved dependency graph in dev.
	const codemirrorPackages = [
		'@codemirror/autocomplete',
		'@codemirror/commands',
		'@codemirror/lang-css',
		'@codemirror/lang-html',
		'@codemirror/lang-javascript',
		'@codemirror/lang-markdown',
		'@codemirror/language',
		'@codemirror/lint',
		'@codemirror/search',
		'@codemirror/state',
		'@codemirror/view'
	];

	return {
		cacheDir,
		// The share card inlines resvg's WebAssembly (`?inline`); a native rasterizer can't load on Vercel.
		assetsInclude: ['**/*.wasm'],

		plugins: [
			{
				name: 'agentic-gate-provenance',
				configureServer(server) {
					let provenance: ReturnType<typeof readSourceProvenance> | null = null;
					try {
						provenance = readSourceProvenance();
					} catch {
						/* source archives have no Git metadata */
					}
					server.middlewares.use('/__agentic/provenance', (_req, res) => {
						res.setHeader('Content-Type', 'application/json');
						res.end(JSON.stringify({ provenance }));
					});
				}
			},
			stableKitChunks(),
			sveltekit(),
			// Gzip compression for production (fallback for older browsers)
			isProd &&
				!isVercel &&
				viteCompression({
					verbose: true,
					disable: false,
					threshold: 1024, // Compress files larger than 1KB
					algorithm: 'gzip',
					ext: '.gz',
					deleteOriginFile: false
				}),
			// Brotli compression for production (better compression, ~15-25% smaller than gzip)
			isProd &&
				!isVercel &&
				viteCompression({
					verbose: true,
					disable: false,
					threshold: 1024, // Compress files larger than 1KB
					algorithm: 'brotliCompress',
					ext: '.br',
					deleteOriginFile: false
				}),
			// Bundle analyzer
			isAnalyze &&
				visualizer({
					open: true,
					gzipSize: true,
					brotliSize: true,
					filename: 'build/bundle-analysis.html'
				})
		].filter(Boolean),

		// Development server optimizations
		server: {
			fs: { strict: true },
			hmr: {
				...(hmrPort && hmrPort > 0 ? { port: hmrPort } : {}),
				overlay: true
			},
			watch: {
				ignored: [
					'**/node_modules/**',
					'**/.git/**',
					isIgnoredDistPath,
					'**/.svelte-kit/**',
					'**/coverage/**',
					'**/scripts/**',
					'**/*.log'
				]
			},

			allowedHosts: [
				'localhost',
				'.ngrok-free.app', // All ngrok-free.app subdomains
				'.ngrok.io', // Paid ngrok
				...extraAllowedHosts // VITE_DEV_ALLOWED_HOSTS (comma-separated)
			]
		},

		preview: { port: 4173 },

		resolve: {
			alias: [
				...(isDev ? agenticChatRuntimeSourceAliases : []),
				{
					find: /^lucide-svelte$/,
					replacement: fileURLToPath(
						new URL('./src/lib/icons/lucide.ts', import.meta.url)
					)
				}
			],
			dedupe: codemirrorPackages
		},

		// Enhanced dependency optimization
		optimizeDeps: {
			include: [
				...codemirrorPackages,
				'date-fns',
				'marked',
				'sanitize-html',
				'dompurify',
				'mode-watcher',
				'tailwind-merge',
				'rrule'
			],
			exclude: [
				'@xenova/transformers',
				'@babel/parser',
				'@babel/traverse',
				'@babel/types',
				'sharp' // Binary dependency
			],
			// Don't force re-optimization - causes "Outdated Optimize Dep" errors
			force: forceOptimizeDeps
		},

		// Environment variable handling
		define: {
			__APP_VERSION__: JSON.stringify(process.env.npm_package_version),
			__BUILD_TIME__: JSON.stringify(new Date().toISOString()),
			__DEV__: isDev,
			__PROD__: isProd
		},

		// Production build optimizations
		build: {
			// Modern browser target
			target: 'es2020',
			cssTarget: 'chrome80',

			// Oxc is Vite 8's default minifier (30-90x faster than terser for
			// ~0.5-2% worse compression). esbuild is now an optional dependency.
			minify: isProd ? 'oxc' : false,

			// Source maps only in dev
			sourcemap: isDev,

			// Chunk size warnings
			chunkSizeWarningLimit: 1000,

			// Report compressed sizes
			reportCompressedSize: isProd,

			// CSS code splitting
			cssCodeSplit: true

			// No vendor chunk groups. A group takes its members' dependencies with it, so the old
			// Tiptap group (the admin email editor) also held a key table CodeMirror needs, and
			// every first document open downloaded about 100 KB (gzipped) of Tiptap. The other
			// groups named server-only packages and never matched in the browser.
			// If chunk options return: use `rollupOptions`, not `rolldownOptions`. SvelteKit sets
			// `build.rollupOptions` itself, and Vite 8 only aliases the two after merging, so a
			// `rolldownOptions` here would silently drop Kit's server input and asset names.
		},

		// Worker options
		worker: {
			format: 'es',
			plugins: () => []
		},

		// SSR options
		ssr: {
			// SvelteKit decides the rest. In production builds these two are bundled into the
			// server on purpose: left external, Node loads every one of date-fns's ~300 ES
			// modules on the first request that touches a date (measured 2026-11-28 on Node 22:
			// ~380 ms and ~80 MB per cold start, vs ~10 ms and ~10 MB once bundled and
			// tree-shaken). Dev keeps them external, as it always has: there is no cold start
			// to save there.
			noExternal: isDev ? [] : ['date-fns', 'date-fns-tz']
		}
	};
});

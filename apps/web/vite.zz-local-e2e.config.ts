// Temporary (local API e2e only, deleted after): the app config without browser dependency
// pre-bundling, which fails on the @codemirror/lint 6.9.8 / view 6.39.12 pair in the lockfile.
import base from './vite.config';
export default (env: Parameters<typeof base>[0]) => {
	const config = base(env);
	return { ...config, optimizeDeps: { noDiscovery: true, include: [] } };
};

// scripts/run-gen.ts
import { spawnSync } from 'node:child_process';

function run(script: string, args: string[] = []) {
	const result = spawnSync('pnpm', ['run', script, ...args], {
		stdio: 'inherit',
		shell: process.platform === 'win32'
	});
	if (result.error) console.error(result.error.message);
	if (result.status !== 0) process.exit(result.status ?? 1);
}

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const command = args[0] && !args[0].startsWith('-') ? args.shift() : 'all';

switch (command) {
	case 'all':
	case 'all:full':
		run(
			'gen:types',
			args.filter((arg) => arg === '--allow-stale')
		);
		run('gen:schema');
		run('gen:web');
		run('gen:mobile-theme');
		run(command === 'all' ? 'label-paths:changed' : 'label-paths');
		run(command === 'all' ? 'format:changed' : 'format');
		// Turbo builds shared-types for its dependents after their inputs are formatted.
		run(
			'typecheck',
			args.filter((arg) => arg !== '--allow-stale')
		);
		break;
	case 'types':
	case 'schema':
	case 'web':
	case 'mobile-theme':
		run(`gen:${command}`, args);
		break;
	default:
		console.error(
			`Unknown gen command: ${command}. Use all, all:full, types, schema, web or mobile-theme.`
		);
		process.exit(1);
}

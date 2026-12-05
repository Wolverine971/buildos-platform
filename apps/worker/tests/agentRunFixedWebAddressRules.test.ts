// apps/worker/tests/agentRunFixedWebAddressRules.test.ts
// The rules a run gets about the web pages it may open.
import { expect, it } from 'vitest';
import { buildFixedWebAddressRules } from '../src/workers/agent-run/agentRunPrompt';

it('lists each address on its own line, so an address with a comma stays one address', () => {
	const rules = buildFixedWebAddressRules({
		approved: ['https://example.com/report?ids=1,2', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
		refused: ['https://other.example/x,y']
	});
	const lines = rules.split('\n').map((line) => line.trim());
	expect(lines).toContain('https://example.com/report?ids=1,2');
	expect(lines).toContain('https://en.wikipedia.org/wiki/Foo_(bar)');
	expect(lines).toContain('https://other.example/x,y');
	expect(rules).not.toContain('—');
});

it('says nothing when the run has no addresses', () => {
	expect(buildFixedWebAddressRules({ approved: [], refused: [] })).toBe('');
});

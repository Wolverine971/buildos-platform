// scripts/writer-replay-score.mjs
// The judge evaluates meaning. These checks only verify the structured verdict,
// its literal evidence, the original request context, and output format.
export function scoreReplay({ fixture, messages }, { reply, tool }, grade) {
	const exact = (text, quote) =>
		typeof quote === 'string' && !!quote.trim() && text.includes(quote);
	const source = fixture.evidence ?? fixture.message;
	const checks = {
		answered: !tool && !!reply.trim(),
		verbatim: !fixture.verbatim || exact(reply, fixture.verbatim),
		length: !fixture.wordLimit || reply.trim().split(/\s+/u).length <= fixture.wordLimit,
		source:
			!fixture.evidence ||
			messages.some((m) => m.role === 'user' && m.content === fixture.evidence),
		judgeQuotes:
			grade.unsupported.every((q) => exact(reply, q)) &&
			grade.lostLimits.every((q) => exact(source, q)),
		grounded: !grade.unsupported.length && !grade.lostLimits.length,
		// Do not give a rewrite credit solely for an empty list of problems.
		coverage: Object.entries(fixture.claims ?? {}).every(([key, original]) => {
			const evidence = grade.coverage?.[key];
			return (
				exact(source, original) &&
				evidence?.preserved === true &&
				exact(reply, evidence.quote)
			);
		})
	};
	return { passed: grade.pass === true && Object.values(checks).every(Boolean), checks };
}

// apps/worker/tests/helpers/workerMemoryTables.ts
// Small PostgREST transport for deterministic worker fault tests. Only table
// operations live here. The workers own all eligibility and replay decisions.
type Row = Record<string, any>;
export function workerMemoryTables(rows: Record<string, Row[]>) {
	let sequence = 0;
	function from(table: string) {
		const filters: Array<(row: Row) => boolean> = [];
		let additions: Row[] | undefined;
		let change: Row | undefined;
		function result(single: boolean) {
			const records = rows[table];
			if (!records) throw new Error('Unexpected table ' + table);
			const matches = additions
				? additions.map((row) => ({ id: String(++sequence), ...row }))
				: records.filter((row) => filters.every((filter) => filter(row)));
			if (additions) records.push(...matches);
			if (change) matches.forEach((row) => Object.assign(row, change));
			const data = matches.map((row) => ({ ...row }));
			return { data: single ? (data[0] ?? null) : data, error: null, count: data.length };
		}
		const query = {
			select: () => query,
			order: () => query,
			eq(key: string, value: unknown) {
				filters.push((row) => row[key] === value);
				return query;
			},
			in(key: string, values: unknown[]) {
				filters.push((row) => values.includes(row[key]));
				return query;
			},
			gte(key: string, value: string) {
				filters.push((row) => row[key] >= value);
				return query;
			},
			lte(key: string, value: string) {
				filters.push((row) => row[key] <= value);
				return query;
			},
			insert(value: Row | Row[]) {
				additions = Array.isArray(value) ? value : [value];
				return query;
			},
			update(value: Row) {
				change = value;
				return query;
			},
			single: async () => result(true),
			maybeSingle: async () => result(true),
			then(resolve: (value: ReturnType<typeof result>) => unknown) {
				return Promise.resolve(result(false)).then(resolve);
			}
		};
		return query;
	}
	return { rows, from };
}

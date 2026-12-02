// apps/web/src/lib/types/error-log-sort.ts
export const errorSortColumns = [
	{ key: 'date', label: 'Date', field: 'created_at' },
	{ key: 'severity', label: 'Severity', field: 'severity_rank' },
	{ key: 'type', label: 'Type', field: 'error_type' },
	{ key: 'message', label: 'Message', field: 'error_message' },
	{ key: 'user', label: 'User', field: 'user_sort' },
	{ key: 'project', label: 'Project', field: 'project_sort' },
	{ key: 'status', label: 'Status', field: 'is_resolved' }
] as const;

export type ErrorSortKey = (typeof errorSortColumns)[number]['key'];
export type ErrorLogSort = { key: ErrorSortKey; direction: 'asc' | 'desc' };

export function initialErrorSort(key: ErrorSortKey = 'date'): ErrorLogSort {
	return { key, direction: key === 'date' || key === 'severity' ? 'desc' : 'asc' };
}

export function parseErrorSort(params: URLSearchParams): ErrorLogSort {
	const column = errorSortColumns.find(({ key }) => key === params.get('sort'));
	if (!column) return initialErrorSort();
	const direction = params.get('direction');
	return direction === 'asc' || direction === 'desc'
		? { key: column.key, direction }
		: initialErrorSort(column.key);
}

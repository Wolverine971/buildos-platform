// apps/worker/src/lib/utils/readAll.ts
//
// The database API returns at most 1,000 rows per request and says nothing when it
// cuts a result short. A scheduler that reads "everyone" in one request therefore
// silently stops scheduling for whoever falls past row 1,000. These two helpers are
// the only safe ways to read a list that grows with the number of users.

/** Rows per request when reading a whole list page by page. */
export const READ_PAGE_SIZE = 500;
/** IDs per request when filtering by a long ID list (keeps the request URL short). */
export const READ_ID_CHUNK = 150;

type ReadResult<T> = { data: T[] | null; error: unknown };

/**
 * Reads every row of a query, one page at a time. `page(from, to)` must apply a
 * stable order and `.range(from, to)`. Stops at the first error and returns it.
 */
export async function readAllPages<T>(
	page: (from: number, to: number) => PromiseLike<ReadResult<T>>,
	pageSize: number = READ_PAGE_SIZE
): Promise<{ data: T[]; error: unknown }> {
	const rows: T[] = [];
	for (let from = 0; ; from += pageSize) {
		const { data, error } = await page(from, from + pageSize - 1);
		if (error) return { data: rows, error };
		const batch = data ?? [];
		rows.push(...batch);
		if (batch.length < pageSize) return { data: rows, error: null };
	}
}

/**
 * Runs one query per chunk of `ids` and joins the rows. Each chunk is itself read
 * page by page, so one busy chunk cannot be cut short either. `query(ids, from, to)`
 * must apply a stable order and `.range(from, to)`.
 */
export async function readByIdChunks<T>(
	ids: readonly string[],
	query: (ids: string[], from: number, to: number) => PromiseLike<ReadResult<T>>,
	chunkSize: number = READ_ID_CHUNK
): Promise<{ data: T[]; error: unknown }> {
	const rows: T[] = [];
	for (let start = 0; start < ids.length; start += chunkSize) {
		const chunk = ids.slice(start, start + chunkSize);
		const { data, error } = await readAllPages<T>((from, to) => query(chunk, from, to));
		rows.push(...data);
		if (error) return { data: rows, error };
	}
	return { data: rows, error: null };
}

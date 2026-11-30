// apps/web/src/lib/components/knowledge/zip-entries.ts
//
// Read a few files out of a large ZIP without loading the whole thing. An Instagram export is
// hundreds of megabytes of photos around a few megabytes of JSON; reading it into memory to
// unzip two files would stall a phone. This reads the ZIP's table of contents from the end of
// the file, then only the byte ranges of the entries asked for (File.slice). Stored and
// deflated entries are supported, and ZIP64 offsets, which exports over 4 GB use.

export interface ZipEntry {
	name: string;
	method: number;
	compressedSize: number;
	size: number;
	localHeaderOffset: number;
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

async function bytesAt(file: Blob, start: number, end: number): Promise<DataView> {
	return new DataView(await file.slice(start, end).arrayBuffer());
}

function u64(view: DataView, at: number): number {
	return Number(view.getBigUint64(at, true));
}

/** The ZIP's table of contents: every entry's name, size and where its data starts. */
export async function listZipEntries(file: Blob): Promise<ZipEntry[]> {
	// The end record sits in the last 22 bytes plus an optional comment of up to 64 KB.
	const tailStart = Math.max(0, file.size - 65_557);
	const tail = await bytesAt(file, tailStart, file.size);
	let eocd = -1;
	for (let i = tail.byteLength - 22; i >= 0; i--)
		if (tail.getUint32(i, true) === EOCD) {
			eocd = i;
			break;
		}
	if (eocd < 0) throw new Error('Not a ZIP file');
	let count = tail.getUint16(eocd + 10, true);
	let dirSize = tail.getUint32(eocd + 12, true);
	let dirOffset = tail.getUint32(eocd + 16, true);
	if (dirOffset === 0xffffffff || count === 0xffff || dirSize === 0xffffffff) {
		const locatorAt = eocd - 20;
		if (locatorAt < 0 || tail.getUint32(locatorAt, true) !== ZIP64_LOCATOR)
			throw new Error('Unreadable ZIP64 file');
		const recordOffset = u64(tail, locatorAt + 8);
		const record = await bytesAt(file, recordOffset, recordOffset + 56);
		if (record.getUint32(0, true) !== ZIP64_EOCD) throw new Error('Unreadable ZIP64 file');
		count = u64(record, 32);
		dirSize = u64(record, 40);
		dirOffset = u64(record, 48);
	}

	const dir = await bytesAt(file, dirOffset, dirOffset + dirSize);
	const decoder = new TextDecoder();
	const entries: ZipEntry[] = [];
	let at = 0;
	for (let i = 0; i < count && at + 46 <= dir.byteLength; i++) {
		if (dir.getUint32(at, true) !== CENTRAL) throw new Error('Damaged ZIP file');
		const method = dir.getUint16(at + 10, true);
		let compressedSize = dir.getUint32(at + 20, true);
		let size = dir.getUint32(at + 24, true);
		const nameLength = dir.getUint16(at + 28, true);
		const extraLength = dir.getUint16(at + 30, true);
		const commentLength = dir.getUint16(at + 32, true);
		let localHeaderOffset = dir.getUint32(at + 42, true);
		const name = decoder.decode(
			new Uint8Array(dir.buffer, dir.byteOffset + at + 46, nameLength)
		);
		// ZIP64 extra field: the 64-bit values, in this order, for each 32-bit field maxed out.
		let extra = at + 46 + nameLength;
		const extraEnd = extra + extraLength;
		while (extra + 4 <= extraEnd) {
			const id = dir.getUint16(extra, true);
			const length = dir.getUint16(extra + 2, true);
			if (id === 0x0001) {
				let p = extra + 4;
				if (size === 0xffffffff) {
					size = u64(dir, p);
					p += 8;
				}
				if (compressedSize === 0xffffffff) {
					compressedSize = u64(dir, p);
					p += 8;
				}
				if (localHeaderOffset === 0xffffffff) localHeaderOffset = u64(dir, p);
			}
			extra += 4 + length;
		}
		entries.push({ name, method, compressedSize, size, localHeaderOffset });
		at += 46 + nameLength + extraLength + commentLength;
	}
	return entries;
}

/** One entry's bytes, read from its own byte range. */
export async function readZipEntry(file: Blob, entry: ZipEntry): Promise<Uint8Array> {
	const header = await bytesAt(file, entry.localHeaderOffset, entry.localHeaderOffset + 30);
	if (header.getUint32(0, true) !== LOCAL) throw new Error('Damaged ZIP file');
	const start =
		entry.localHeaderOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
	const data = new Uint8Array(
		await file.slice(start, start + entry.compressedSize).arrayBuffer()
	);
	if (entry.method === 0) return data;
	if (entry.method === 8) {
		const { inflateSync } = await import('fflate');
		return inflateSync(data, { out: new Uint8Array(entry.size) });
	}
	throw new Error(`Unsupported ZIP compression (${entry.method})`);
}

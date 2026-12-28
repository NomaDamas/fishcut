import { createHash, randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	fsyncSync,
	linkSync,
	lstatSync,
	openSync,
	readdirSync,
	readSync,
	realpathSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { acquirePidLock, releasePidLock } from "../pid-lock.ts";

export const MAX_PRODUCTION_FILE_BYTES = 256 * 1024;
export const PRODUCTION_FILE_PAGE_CHARS = 12_000;
const NOTE_NAMES = new Set([
	"brief.md",
	"facts.md",
	"fewshot_prompt.md",
	"hook-cta.md",
	"plan.md",
	"script.txt",
	"script_draft.md",
	"script_draft.txt",
	"scene_plan.md",
	"visual_check.md",
]);
const DRAFT_NAME = /^draft_[1-9][0-9]{0,8}\.md$/;
const REVIEW_NAME = /^review_[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.md$/;

export class ProductionFileError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

interface ProductionFileInfo {
	name: string;
	sha256: string;
	bytes: number;
}

export interface ProductionFile extends ProductionFileInfo {
	text: string;
}

function noteName(name: string): boolean {
	return (
		NOTE_NAMES.has(name) || DRAFT_NAME.test(name) || REVIEW_NAME.test(name)
	);
}

export function validateProductionFileName(name: string): void {
	if (!noteName(name))
		throw new ProductionFileError(
			"production_file_name",
			"choose a supported project production note filename",
		);
}

function projectRoot(root: string): void {
	if (
		!isAbsolute(root) ||
		!lstatSync(root, { throwIfNoEntry: false })?.isDirectory() ||
		realpathSync(root) !== root
	)
		throw new ProductionFileError(
			"production_file_project",
			"the opened project folder has moved or is no longer a physical directory",
		);
}

function tooLarge(): ProductionFileError {
	return new ProductionFileError(
		"production_file_too_large",
		`a production note may hold at most ${MAX_PRODUCTION_FILE_BYTES} bytes`,
	);
}

function plainText(value: Uint8Array): string {
	if (value.byteLength > MAX_PRODUCTION_FILE_BYTES) throw tooLarge();
	const invalid = () =>
		new ProductionFileError(
			"production_file_text",
			"a production note must be plain UTF-8 text",
		);
	try {
		const text = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(value);
		// biome-ignore lint/suspicious/noControlCharactersInRegex: permit tabs and line endings, refuse other controls in notes
		if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(text))
			throw invalid();
		return text;
	} catch {
		throw invalid();
	}
}

export async function readProductionFileInput(
	stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of stream) {
		size += chunk.byteLength;
		if (size > MAX_PRODUCTION_FILE_BYTES) throw tooLarge();
		parts.push(chunk);
	}
	return Buffer.concat(parts, size);
}

function describe(name: string, data: Uint8Array): ProductionFileInfo {
	return {
		name,
		sha256: createHash("sha256").update(data).digest("hex"),
		bytes: data.byteLength,
	};
}

function readNote(root: string, name: string): ProductionFile | undefined {
	const path = join(root, name);
	const unsafe = () =>
		new ProductionFileError(
			"production_file_unsafe",
			"the production note must be a private regular file in the opened project",
		);
	const info = lstatSync(path, { throwIfNoEntry: false });
	if (!info) return undefined;
	if (!info.isFile() || info.nlink !== 1) throw unsafe();
	let fd: number;
	try {
		fd = openSync(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return undefined;
		if (code === "ELOOP") throw unsafe();
		throw error;
	}
	try {
		const opened = fstatSync(fd);
		if (!opened.isFile() || opened.nlink !== 1) throw unsafe();
		if (opened.size > MAX_PRODUCTION_FILE_BYTES) throw tooLarge();
		const data = Buffer.allocUnsafe(MAX_PRODUCTION_FILE_BYTES + 1);
		let bytes = 0;
		while (bytes < data.length) {
			const count = readSync(fd, data, bytes, data.length - bytes, null);
			if (count === 0) break;
			bytes += count;
		}
		const contents = data.subarray(0, bytes);
		const text = plainText(contents);
		return { ...describe(name, contents), text };
	} finally {
		closeSync(fd);
	}
}

export function listProductionFiles(root: string): ProductionFileInfo[] {
	projectRoot(root);
	const notes: ProductionFileInfo[] = [];
	for (const name of readdirSync(root).filter(noteName).sort()) {
		try {
			const file = readNote(root, name);
			if (file) notes.push({ name, sha256: file.sha256, bytes: file.bytes });
		} catch (error) {
			if (!(error instanceof ProductionFileError)) throw error;
		}
	}
	return notes;
}

export function readProductionFile(root: string, name: string): ProductionFile {
	validateProductionFileName(name);
	projectRoot(root);
	return requireNote(readNote(root, name));
}

export function readProductionFilePage(
	root: string,
	name: string,
	offset: number,
) {
	if (!Number.isSafeInteger(offset) || offset < 0)
		throw new ProductionFileError(
			"production_file_offset",
			"--offset must be a non-negative integer",
		);
	const file = readProductionFile(root, name);
	const characters = Array.from(file.text);
	const end = Math.min(offset + PRODUCTION_FILE_PAGE_CHARS, characters.length);
	return {
		...file,
		text: characters.slice(offset, end).join(""),
		next_offset: end < characters.length ? end : null,
	};
}

export function writeProductionFile(
	root: string,
	name: string,
	data: Uint8Array,
	expectedSha?: string,
): ProductionFileInfo {
	return changeProductionFile(root, name, expectedSha, () => data);
}

export function appendProductionFile(
	root: string,
	name: string,
	data: Uint8Array,
	expectedSha: string,
): ProductionFileInfo {
	const suffix = plainText(data);
	return changeProductionFile(root, name, expectedSha, (previous) =>
		new TextEncoder().encode(requireNote(previous).text + suffix),
	);
}

export function editProductionFile(
	root: string,
	name: string,
	data: Uint8Array,
	expectedSha: string,
): ProductionFileInfo {
	// JSON escapes can represent an isolated surrogate that a UTF-8 encoder would otherwise replace.
	const loneSurrogate = /[\uD800-\uDFFF]/u;
	const invalid = () =>
		new ProductionFileError(
			"production_file_edit",
			'edit requires a JSON object with non-empty "old" and string "new"',
		);
	let value: unknown;
	try {
		value = JSON.parse(plainText(data));
	} catch (error) {
		if (error instanceof ProductionFileError) throw error;
		throw invalid();
	}
	if (
		value === null ||
		typeof value !== "object" ||
		Object.keys(value).length !== 2 ||
		!("old" in value) ||
		typeof value.old !== "string" ||
		value.old.length === 0 ||
		loneSurrogate.test(value.old) ||
		!("new" in value) ||
		typeof value.new !== "string" ||
		loneSurrogate.test(value.new)
	)
		throw invalid();
	const { old, new: replacement } = value;
	return changeProductionFile(root, name, expectedSha, (previous) => {
		const text = requireNote(previous).text;
		const offset = text.indexOf(old);
		if (offset < 0 || text.indexOf(old, offset + 1) >= 0)
			throw new ProductionFileError(
				"production_file_match",
				'edit requires exactly one match for "old" in the current note',
			);
		return new TextEncoder().encode(
			text.slice(0, offset) + replacement + text.slice(offset + old.length),
		);
	});
}

function requireNote(file: ProductionFile | undefined): ProductionFile {
	if (!file)
		throw new ProductionFileError(
			"production_file_missing",
			"this project production note does not exist",
		);
	return file;
}

function changeProductionFile(
	root: string,
	name: string,
	expectedSha: string | undefined,
	contents: (previous: ProductionFile | undefined) => Uint8Array,
): ProductionFileInfo {
	validateProductionFileName(name);
	if (expectedSha !== undefined && !/^[0-9a-f]{64}$/.test(expectedSha))
		throw new ProductionFileError(
			"production_file_sha",
			"--expected-sha must be the SHA-256 shown by production-file read",
		);
	projectRoot(root);
	const lock = join(root, ".fishcut-production-files.lock");
	if (acquirePidLock(lock, false) !== undefined)
		throw new ProductionFileError(
			"production_file_busy",
			"another production note write is in progress",
		);
	const target = join(root, name);
	const conflict = () =>
		new ProductionFileError(
			"production_file_conflict",
			"the production note already exists or changed; read it again before writing",
		);
	try {
		const previous = readNote(root, name);
		if (previous?.sha256 !== expectedSha) throw conflict();
		const data = contents(previous);
		plainText(data);
		const temp = join(root, `.fishcut-production-file-${randomUUID()}.tmp`);
		const fd = openSync(temp, "wx", 0o600);
		try {
			try {
				writeFileSync(fd, data);
				fsyncSync(fd);
			} finally {
				closeSync(fd);
			}
			projectRoot(root);
			if (expectedSha === undefined) {
				try {
					linkSync(temp, target);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "EEXIST")
						throw conflict();
					throw error;
				}
			} else {
				// Other CLI writes share the lock. Check again for edits from outside this command before replacing.
				if (readNote(root, name)?.sha256 !== expectedSha) throw conflict();
				renameSync(temp, target);
			}
		} finally {
			if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
		}
		return describe(name, data);
	} finally {
		releasePidLock(lock);
	}
}

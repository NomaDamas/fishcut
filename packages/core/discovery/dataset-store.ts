// The files of reference datasets (glossary 레퍼런스 데이터셋, #2215): installing a folder into
// `<data>/reference-datasets/<id>/`, listing what is installed, reading the rows and removing a dataset. The shape and the
// checks are in `dataset.ts`; this file only touches the disk.
//
// Install checks everything and writes only what it kept: the installed `rows.jsonl` is the rows after `parseDatasetRow`
// (a bad link is gone, an unknown role is gone), not a copy of the source's bytes. It is written into a folder beside the
// final one and renamed into place, so a failed install leaves nothing and an installed dataset is never half a dataset.
// Reading checks every line again, so a file edited by hand cannot put an unchecked link or id on the page.
import { createHash, randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { systemCause, withCause } from "../protocol/failure.ts";
import {
	buildDatasetIndex,
	DATASET_ID,
	DATASET_LIMITS,
	DatasetError,
	type DatasetIndex,
	type DatasetManifest,
	type DatasetRow,
	type DatasetRowRefusal,
	type DatasetSummary,
	datasetHeader,
	parseDatasetManifest,
	parseDatasetRow,
} from "./dataset.ts";
import {
	DISCOVERY_THUMBNAIL_FILE,
	type DiscoveryThumbnailExtension,
} from "./index.ts";

export const DATASETS_FOLDER = "reference-datasets";
export const DATASET_MANIFEST_FILE = "manifest.json";
export const DATASET_ROWS_FILE = "rows.jsonl";
const INSTALL_FILE = "install.json";
const PICTURES_FOLDER = "pictures";
const PICTURES_INDEX = "pictures.json";
const TEMP_MAX_AGE_MS = 60 * 60 * 1000;
/** How many lines are read before the event loop gets a turn (the daemon also serves the editor). */
const SLICE = 2_000;
const tick = () => new Promise<void>((done) => setImmediate(done));

export type DatasetRefusal =
	| DatasetRowRefusal
	| "bad_json"
	| "line_too_long"
	| "duplicate_id";
/** What an install did with the lines it read. */
export interface InstallReport {
	/** Lines read (blank lines are not counted). */
	read: number;
	kept: number;
	/** Lines that were not kept, by why. */
	refused: Partial<Record<DatasetRefusal, number>>;
	/** The first few refused lines, to find them in the source. */
	samples: { line: number; reason: DatasetRefusal }[];
	links_dropped: number;
	roles_dropped: number;
	devices_dropped: number;
	/** The `count` the manifest claimed. A difference from `kept` is not an error but is worth a look. */
	claimed: number;
}
const SAMPLES = 10;

const datasetsRoot = (dataDir: string) => join(dataDir, DATASETS_FOLDER);
const folderOf = (dataDir: string, id: string) =>
	join(datasetsRoot(dataDir), id);

function bad(
	code: ConstructorParameters<typeof DatasetError>[0],
	message: string,
): never {
	throw new DatasetError(code, message);
}
/** A path that is not there, or one that is and cannot be looked at. */
const absent = (error: unknown): string => {
	const why = systemCause(error);
	return why === "ENOENT" || why === "ENOTDIR"
		? "is missing"
		: withCause("cannot be read", error);
};
function fileSize(path: string, label: string, max: number): number {
	let info: ReturnType<typeof statSync>;
	try {
		info = statSync(path);
	} catch (error) {
		return bad("bad_path", `${label} ${absent(error)}: ${path}`);
	}
	if (!info.isFile()) return bad("bad_path", `${label} is not a file: ${path}`);
	if (info.size > max)
		return bad(
			"too_large",
			`${label} is ${info.size} bytes; at most ${max} are read`,
		);
	return info.size;
}
function readJson(path: string, label: string, max: number): unknown {
	fileSize(path, label, max);
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		return bad("bad_manifest", withCause(`${label} cannot be read`, error));
	}
	try {
		return JSON.parse(text);
	} catch {
		return bad("bad_manifest", `${label} is not JSON`);
	}
}

/** The manifest of the dataset folder `folder`, checked. */
const readManifest = (folder: string) =>
	parseDatasetManifest(
		readJson(
			join(folder, DATASET_MANIFEST_FILE),
			DATASET_MANIFEST_FILE,
			DATASET_LIMITS.manifestFile,
		),
	);

/** Leftovers of an install or a removal that stopped half way (older than an hour) are deleted. */
function sweepLeftovers(root: string): void {
	let names: string[];
	try {
		names = readdirSync(root);
	} catch {
		return;
	}
	for (const name of names) {
		if (!/^\.(?:installing|removing)-/u.test(name)) continue;
		try {
			const path = join(root, name);
			if (Date.now() - statSync(path).mtimeMs > TEMP_MAX_AGE_MS)
				rmSync(path, { recursive: true, force: true });
		} catch {
			// gone already
		}
	}
}

/**
 * Installs the folder `sourceDir` (`manifest.json` and `rows.jsonl`) as `<data>/reference-datasets/<manifest id>/`. The id
 * is taken: an installed dataset with that id is refused (`exists`) unless `replace` is set. Lines that cannot be kept are
 * counted in the report and skipped; a dataset with no kept line is refused (`empty`) and nothing is written.
 */
export async function installDataset(
	dataDir: string,
	sourceDir: string,
	options: { replace?: boolean } = {},
): Promise<{ dataset: DatasetSummary; report: InstallReport }> {
	const source = resolve(sourceDir);
	let isFolder = false;
	try {
		isFolder = statSync(source).isDirectory();
	} catch (error) {
		bad("bad_path", `${source} ${absent(error)}`);
	}
	if (!isFolder) bad("bad_path", `${source} is not a folder`);
	const manifest = readManifest(source);
	const root = datasetsRoot(dataDir);
	const final = folderOf(dataDir, manifest.id);
	if (existsSync(final) && !options.replace)
		bad(
			"exists",
			`a dataset ${manifest.id} is already installed; install again with replace to overwrite it`,
		);
	const rowsPath = join(source, DATASET_ROWS_FILE);
	fileSize(rowsPath, DATASET_ROWS_FILE, DATASET_LIMITS.rowsFile);
	const lines = readFileSync(rowsPath, "utf8").split("\n");

	const report: InstallReport = {
		read: 0,
		kept: 0,
		refused: {},
		samples: [],
		links_dropped: 0,
		roles_dropped: 0,
		devices_dropped: 0,
		claimed: manifest.count,
	};
	const refuse = (line: number, reason: DatasetRefusal) => {
		report.refused[reason] = (report.refused[reason] ?? 0) + 1;
		if (report.samples.length < SAMPLES) report.samples.push({ line, reason });
	};
	const seen = new Set<string>();
	const kept: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (i % SLICE === SLICE - 1) await tick();
		const line = (lines[i] as string).trim();
		if (!line) continue;
		report.read++;
		if (report.read > DATASET_LIMITS.rows)
			bad("too_large", `a dataset holds at most ${DATASET_LIMITS.rows} rows`);
		if (line.length > DATASET_LIMITS.line) {
			refuse(i + 1, "line_too_long");
			continue;
		}
		let raw: unknown;
		try {
			raw = JSON.parse(line);
		} catch {
			refuse(i + 1, "bad_json");
			continue;
		}
		const parsed = parseDatasetRow(raw);
		if (!parsed.ok) {
			refuse(i + 1, parsed.reason);
			continue;
		}
		const { row } = parsed.value;
		if (seen.has(row.id)) {
			refuse(i + 1, "duplicate_id");
			continue;
		}
		seen.add(row.id);
		if (parsed.value.link_dropped) report.links_dropped++;
		report.roles_dropped += parsed.value.roles_dropped;
		report.devices_dropped += parsed.value.devices_dropped;
		kept.push(JSON.stringify(row));
	}
	report.kept = kept.length;
	if (kept.length === 0)
		throw new DatasetError("empty", "no line of rows.jsonl could be kept", {
			report,
		});

	const installedAt = new Date().toISOString();
	const stored: DatasetManifest = { ...manifest, count: kept.length };
	mkdirSync(root, { recursive: true, mode: 0o700 });
	sweepLeftovers(root);
	const staging = join(root, `.installing-${randomBytes(4).toString("hex")}`);
	const old = join(root, `.removing-${randomBytes(4).toString("hex")}`);
	let movedOld = false;
	try {
		mkdirSync(staging, { mode: 0o700 });
		const write = (name: string, data: string) =>
			writeFileSync(join(staging, name), data, { mode: 0o600 });
		write(DATASET_MANIFEST_FILE, `${JSON.stringify(stored, null, 2)}\n`);
		write(DATASET_ROWS_FILE, `${kept.join("\n")}\n`);
		write(
			INSTALL_FILE,
			`${JSON.stringify({ installed_at: installedAt, report }, null, 2)}\n`,
		);
		if (existsSync(final)) {
			if (!options.replace)
				bad("exists", `a dataset ${manifest.id} is already installed`);
			renameSync(final, old);
			movedOld = true;
		}
		try {
			renameSync(staging, final);
		} catch (error) {
			if (movedOld) renameSync(old, final);
			movedOld = false;
			if (
				(error as NodeJS.ErrnoException).code === "ENOTEMPTY" ||
				(error as NodeJS.ErrnoException).code === "EEXIST"
			)
				bad("exists", `a dataset ${manifest.id} is already installed`);
			throw error;
		}
	} finally {
		rmSync(staging, { recursive: true, force: true });
		if (movedOld) rmSync(old, { recursive: true, force: true });
	}
	return {
		dataset: { ...datasetHeader(stored), installed_at: installedAt },
		report,
	};
}

/** The installed datasets, newest install first. Reads only the small files: never the rows. */
export function listDatasets(dataDir: string): DatasetSummary[] {
	const root = datasetsRoot(dataDir);
	let names: string[];
	try {
		names = readdirSync(root);
	} catch {
		return [];
	}
	const found: DatasetSummary[] = [];
	for (const name of names) {
		if (!DATASET_ID.test(name)) continue;
		try {
			const folder = join(root, name);
			const manifest = readManifest(folder);
			// the folder's name is the id: a folder copied under another name is not a dataset
			if (manifest.id !== name) continue;
			let installedAt = statSync(
				join(folder, DATASET_MANIFEST_FILE),
			).mtime.toISOString();
			try {
				const meta = JSON.parse(
					readFileSync(join(folder, INSTALL_FILE), "utf8"),
				) as { installed_at?: unknown };
				if (
					typeof meta.installed_at === "string" &&
					Number.isFinite(Date.parse(meta.installed_at))
				)
					installedAt = new Date(meta.installed_at).toISOString();
			} catch {
				// no install record: the manifest's time stands
			}
			found.push({ ...datasetHeader(manifest), installed_at: installedAt });
		} catch {
			// not a dataset (a half-copied folder, a file): left alone and not listed
		}
	}
	return found.sort(
		(a, b) =>
			b.installed_at.localeCompare(a.installed_at) || a.id.localeCompare(b.id),
	);
}

/** Reads one installed dataset into memory with its query index. Every line is checked again; one that fails is skipped. */
export async function readDataset(
	dataDir: string,
	id: string,
): Promise<DatasetIndex> {
	if (!DATASET_ID.test(id)) bad("not_found", `no dataset ${id}`);
	const folder = folderOf(dataDir, id);
	if (!existsSync(join(folder, DATASET_MANIFEST_FILE)))
		bad("not_found", `no dataset ${id}`);
	const manifest = readManifest(folder);
	if (manifest.id !== id) bad("not_found", `no dataset ${id}`);
	const rowsPath = join(folder, DATASET_ROWS_FILE);
	fileSize(rowsPath, DATASET_ROWS_FILE, DATASET_LIMITS.rowsFile);
	const lines = readFileSync(rowsPath, "utf8").split("\n");
	const rows: DatasetRow[] = [];
	const seen = new Set<string>();
	for (let i = 0; i < lines.length; i++) {
		if (i % SLICE === SLICE - 1) await tick();
		const line = lines[i] as string;
		if (!line.trim() || line.length > DATASET_LIMITS.line) continue;
		let raw: unknown;
		try {
			raw = JSON.parse(line);
		} catch {
			continue;
		}
		const parsed = parseDatasetRow(raw);
		if (!parsed.ok || seen.has(parsed.value.row.id)) continue;
		seen.add(parsed.value.row.id);
		rows.push(parsed.value.row);
		if (rows.length >= DATASET_LIMITS.rows) break;
	}
	return buildDatasetIndex(manifest, rows);
}

/** Deletes an installed dataset. The candidates saved from its rows are separate records and stay. */
export function removeDataset(dataDir: string, id: string): void {
	if (!DATASET_ID.test(id)) bad("not_found", `no dataset ${id}`);
	const folder = folderOf(dataDir, id);
	if (!existsSync(folder)) bad("not_found", `no dataset ${id}`);
	// renamed first: a reader never meets a folder that is half deleted
	const gone = join(
		datasetsRoot(dataDir),
		`.removing-${randomBytes(4).toString("hex")}`,
	);
	renameSync(folder, gone);
	rmSync(gone, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------------------------------------------------
// Row pictures (glossary 후보 썸네일, #2229)
//
// A TikTok or Instagram row's picture is a file the daemon fetched, kept inside the dataset's own folder:
// `pictures/<32 hex of the bytes' SHA-256>.<png|jpg|webp>` and `pictures.json`, which maps a row id to its file name.
// Row ids hold a `:`, so no row id is ever a file name. Removing the dataset removes the folder and with it every
// picture; `rows.jsonl` and `manifest.json` are never touched, and `listDatasets` and `readDataset` read only those two.

/** The row id -> picture file name of a dataset. A name that is not one the daemon would have written is dropped. */
export function readDatasetPictures(
	dataDir: string,
	id: string,
): Record<string, string> {
	if (!DATASET_ID.test(id)) return {};
	try {
		const raw = JSON.parse(
			readFileSync(join(folderOf(dataDir, id), PICTURES_INDEX), "utf8"),
		) as { rows?: Record<string, unknown> };
		const out: Record<string, string> = {};
		for (const [row, name] of Object.entries(raw.rows ?? {}))
			if (typeof name === "string" && DISCOVERY_THUMBNAIL_FILE.test(name))
				out[row] = name;
		return out;
	} catch {
		return {};
	}
}

/**
 * Keeps a fetched picture for a row. Returns false, writing nothing, when the dataset is not there any more or the row
 * already has a picture. Synchronous on purpose: the daemon's check of the row and this write are one turn.
 */
export function writeDatasetPicture(
	dataDir: string,
	id: string,
	rowId: string,
	bytes: Uint8Array,
	extension: DiscoveryThumbnailExtension,
): boolean {
	if (!DATASET_ID.test(id)) return false;
	const folder = folderOf(dataDir, id);
	if (!existsSync(join(folder, DATASET_MANIFEST_FILE))) return false;
	const known = readDatasetPictures(dataDir, id);
	if (known[rowId]) return false;
	const name = `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.${extension}`;
	const pictures = join(folder, PICTURES_FOLDER);
	mkdirSync(pictures, { recursive: true, mode: 0o700 });
	const file = join(pictures, name);
	if (!existsSync(file)) writeFileSync(file, bytes, { mode: 0o600 });
	const index = join(folder, PICTURES_INDEX);
	const temp = `${index}.${randomBytes(4).toString("hex")}.tmp`;
	writeFileSync(
		temp,
		JSON.stringify({ version: 1, rows: { ...known, [rowId]: name } }),
		{ mode: 0o600 },
	);
	renameSync(temp, index);
	return true;
}

/** The path of a stored row picture, or undefined for a name that is not one of ours or a file that is gone. */
export function datasetPictureFile(
	dataDir: string,
	id: string,
	name: string,
): string | undefined {
	if (!DATASET_ID.test(id) || !DISCOVERY_THUMBNAIL_FILE.test(name))
		return undefined;
	const path = join(folderOf(dataDir, id), PICTURES_FOLDER, name);
	try {
		return statSync(path).isFile() ? path : undefined;
	} catch {
		return undefined;
	}
}

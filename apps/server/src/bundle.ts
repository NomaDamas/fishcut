// Project bundle (glossary 프로젝트 묶음, #673) and language version (glossary 언어판, #682): the daemon's file side.
// What goes in a bundle and what a language version keeps is decided in @fishcut/core/project; this file reads and
// writes the folders.
//
//   exportBundle      the open project's document (as saved: serializeDocument) + every asset file it points at
//                     under root `project`, once per sha256, checked against that sha256, into one tar
//                     (the workspace result folder's <name>-r<revision>.fishcut-bundle unless `out` says where). A file that is
//                     not there or has other bytes is left out as `missing`, and the answer says so.
//   importBundle      a bundle into a NEW folder (`into`, new or empty, else <projects-dir>/<yymmdd>-<name>): the
//                     document's canonical JSON must hash to the manifest's hash and every file to its sha256;
//                     every path the manifest names must be that asset's path in the document, with no hidden part and no
//                     name of @fishcut/core/project's guarded-names.ts, and every file to write named as media its asset
//                     can hold (checkBundlePaths), or nothing is made (#2628, #2651);
//                     files go back to the asset paths; a library sound left out is taken from this machine's
//                     library only when its bytes have the same sha256. Anything else left out is listed by sha256
//                     in `missing` and the document still points at it: nothing is swapped silently.
//   createLanguageVersion
//                     the open project's language version in a new folder: copies (APFS clone) the files of the
//                     assets the new document keeps, writes it, opens it. The source is not touched.
// Every step that fails after the folder exists removes what this request made.
import {
	constants,
	copyFileSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readlinkSync,
	renameSync,
	rmdirSync,
	rmSync,
	type Stats,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
	hashDocument,
	parseDocument,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	canonicalJson,
	defined,
	isPortablePath,
	type Json,
} from "@fishcut/core/kernel";
import {
	BUNDLE_DOCUMENT,
	BUNDLE_EXTENSION,
	BUNDLE_MANIFEST,
	BUNDLE_SCHEMA,
	BUNDLE_VERSION,
	BundleError,
	type BundleFile,
	type BundleManifest,
	type BundleOmission,
	bundleFilePath,
	checkBundlePaths,
	deriveLanguageVersion,
	excludeRule,
	LanguageVersionError,
	type LanguageVersionReport,
	type LeftOutAsset,
	ownedName,
	planBundle,
	readManifest,
	referenceStemFiles,
} from "@fishcut/core/project";
import { ensureOutputDirectory } from "@fishcut/core/protocol/output-folder";
import { folderSlug } from "@fishcut/core/protocol/project-folder";
import {
	frameOfDocument,
	STYLES,
	styleOfDocument,
} from "@fishcut/core/templates";
import { cannotHardLink } from "@fishcut/core/workspace-assets";
import { apiError } from "./errors.ts";
import { defaultNames } from "./export/default-name.ts";
import { existingFile, publishFiles } from "./export/publish-files.ts";
import { inside } from "./files.ts";
import { type AssetWorkspace, shareWorkspaceFile } from "./import-file.ts";
import { findLibrarySound, libraryInstallHint } from "./library.ts";
import { projectOutputFolder } from "./output.ts";
import { DOCUMENT_FILE, LOCK_FILE, type Project } from "./project.ts";
import { type AnalysisMarker, readAnalysisMarker } from "./project-analysis.ts";
import type { ProjectRegistry } from "./projects.ts";
import { atomicWriteFile } from "./storage.ts";

const sha256Hex = (data: string | Uint8Array): string =>
	new Bun.CryptoHasher("sha256").update(data).digest("hex");
const corrupt = (message: string) => apiError(422, "bundle_corrupt", message);
const changedDuringImport = (dir: string) =>
	apiError(409, "destination_not_empty", `${dir} changed during import`);

export interface BundleExportResult {
	readonly path: string;
	readonly bytes: number;
	readonly revision: number;
	readonly document_hash: string;
	readonly files: number;
	readonly file_bytes: number;
	/** Assets whose file is not in the bundle: by a rule of bundle-rules.json, or `missing`. */
	readonly left_out: readonly BundleOmission[];
}

/**
 * The default bundle path of a project: next to its mp4 results. The revision restarts at 0 when the daemon reopens the
 * project, so each occupied name is checked against the manifest before it can be reused.
 */
type BundleEntries = Record<string, string | Uint8Array>;

/** Bun's tar headers carry creation times; compare the member bytes to reuse an unchanged
 * bundle across runs, including media that was missing when an earlier bundle was made. */
async function sameBundleEntries(
	files: Map<string, File>,
	entries: BundleEntries,
): Promise<boolean> {
	if (files.size !== Object.keys(entries).length) return false;
	for (const [name, value] of Object.entries(entries)) {
		const wanted =
			typeof value === "string"
				? Buffer.from(value)
				: Buffer.from(value.buffer, value.byteOffset, value.byteLength);
		const actual = files.get(name);
		if (
			!actual ||
			actual.size !== wanted.length ||
			!wanted.equals(Buffer.from(await actual.arrayBuffer()))
		)
			return false;
	}
	return true;
}

export async function defaultBundlePath(
	project: Project,
	hash: string,
	revision = project.revision,
	completed?: { staged: string; entries: BundleEntries; stem: string },
): Promise<string> {
	const dir = ensureOutputDirectory(projectOutputFolder(project.dir));
	const stem = completed?.stem ?? folderSlug(project.doc.name);
	for (const name of defaultNames(stem, revision, BUNDLE_EXTENSION, hash)) {
		const path = join(dir, name);
		for (;;) {
			const previous = existingFile(path);
			if (previous) {
				if (!previous.isFile()) break;
				try {
					const files = await new Bun.Archive(
						await Bun.file(path).arrayBuffer(),
					).files();
					const text = await files.get(BUNDLE_MANIFEST)?.text();
					if (
						!text ||
						(JSON.parse(text) as { document_hash?: string }).document_hash !==
							hash
					)
						break;
					if (completed && !(await sameBundleEntries(files, completed.entries)))
						break;
				} catch {
					break;
				}
			}
			if (
				!completed ||
				publishFiles([{ staged: completed.staged, target: path, previous }])
			)
				return path;
		}
	}
	throw new Error("no bundle name available");
}

function recordDigest(
	paths: Map<string, string>,
	path: string,
	digest: string,
): void {
	const previous = paths.get(path);
	if (previous !== undefined && previous !== digest)
		throw corrupt(`different file contents were observed for ${path}`);
	paths.set(path, digest);
}

function primaryDigests(
	files: readonly Pick<BundleFile, "sha256" | "assets">[],
): Map<string, string> {
	const paths = new Map<string, string>();
	for (const file of files)
		for (const asset of file.assets)
			recordDigest(paths, asset.path, file.sha256);
	return paths;
}

function missingStemFiles(
	stems: ReturnType<typeof referenceStemFiles>,
	accounted: ReadonlyMap<string, string>,
): BundleOmission[] {
	return stems
		.filter((s) => !accounted.has(s.path))
		.map((s) => ({
			asset_id: s.id,
			root: "project",
			path: s.path,
			reason: "missing-stem",
		}));
}

export async function exportBundle(
	project: Project,
	out?: string,
	analysis?: AnalysisMarker,
): Promise<BundleExportResult> {
	// one snapshot: an edit while the files are read must not pair a document with another revision's files
	const doc = project.doc;
	const revision = project.revision;
	const text = serializeDocument(doc);
	const documentHash = hashDocument(doc);
	const plan = planBundle(doc);
	const files: BundleFile[] = [];
	const entries: BundleEntries = {};
	const leftOut: LeftOutAsset[] = [...plan.left_out];
	let fileBytes = 0;
	for (const planned of plan.files) {
		let found: { bytes: Uint8Array } | undefined;
		for (const a of planned.assets) {
			const file = inside(project.dir, a.path);
			if (!file || !existsSync(file) || !statSync(file).isFile()) continue;
			const bytes = await Bun.file(file).bytes();
			if (sha256Hex(bytes) === planned.sha256) {
				found = { bytes };
				break;
			}
		}
		if (!found) {
			for (const a of planned.assets) {
				const asset = doc.assets.find((x) => x.id === a.id);
				leftOut.push({
					asset_id: a.id,
					...defined({ name: asset?.name }),
					root: "project",
					path: a.path,
					sha256: planned.sha256,
					...defined({ bytes: planned.bytes }),
					reason: "missing",
				});
			}
			continue;
		}
		entries[bundleFilePath(planned.sha256)] = found.bytes;
		fileBytes += found.bytes.byteLength;
		files.push({
			sha256: planned.sha256,
			bytes: found.bytes.byteLength,
			assets: planned.assets,
		});
	}
	// The document records separated stem paths, but not their digests. Measure the actual bytes.
	const digestByPath = primaryDigests(plan.files);
	for (const left of plan.left_out)
		if (left.root === "project")
			recordDigest(digestByPath, left.path, left.sha256);
	for (const stem of plan.stems) {
		const path = inside(project.dir, stem.path);
		if (!path || !statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
		const bytes = await Bun.file(path).bytes();
		const digest = sha256Hex(bytes);
		recordDigest(digestByPath, stem.path, digest);
		const index = files.findIndex((f) => f.sha256 === digest);
		const existing = files[index];
		if (existing) {
			if (
				!existing.assets.some((a) => a.id === stem.id && a.path === stem.path)
			)
				files[index] = { ...existing, assets: [...existing.assets, stem] };
		} else {
			entries[bundleFilePath(digest)] = bytes;
			files.push({ sha256: digest, bytes: bytes.byteLength, assets: [stem] });
			fileBytes += bytes.byteLength;
		}
	}
	const manifest: BundleManifest = {
		schema: BUNDLE_SCHEMA,
		version: BUNDLE_VERSION,
		document_id: doc.id,
		document_version: doc.version,
		name: doc.name,
		document_hash: documentHash,
		files,
		left_out: leftOut,
		...(analysis
			? {
					analysis: {
						url: analysis.url,
						video_id: analysis.video_id,
						skill: analysis.skill,
					},
				}
			: {}),
	};
	entries[BUNDLE_MANIFEST] = `${JSON.stringify(manifest, null, 2)}\n`;
	entries[BUNDLE_DOCUMENT] = text;
	const dir = out
		? dirname(out)
		: ensureOutputDirectory(projectOutputFolder(project.dir));
	mkdirSync(dir, { recursive: true });
	const tmp = join(dir, `.fishcut-${crypto.randomUUID()}.partial`);
	let path: string;
	try {
		await Bun.write(tmp, new Bun.Archive(entries));
		if (out !== undefined) {
			renameSync(tmp, out);
			path = out;
		} else {
			path = await defaultBundlePath(project, documentHash, revision, {
				stem: folderSlug(doc.name),
				staged: tmp,
				entries,
			});
		}
	} catch (error) {
		throw apiError(
			500,
			"bundle_write_failed",
			`cannot write ${out ?? dir}: ${(error as Error).message}`,
		);
	} finally {
		rmSync(tmp, { force: true });
	}
	return {
		path,
		bytes: statSync(path).size,
		revision,
		document_hash: documentHash,
		files: files.length,
		file_bytes: fileBytes,
		left_out: [...leftOut, ...missingStemFiles(plan.stems, digestByPath)],
	};
}

/** An asset whose file did not come back on import, by sha256. The document still points at its path. */
export interface MissingAsset extends BundleOmission {
	/** What to do: put the same bytes at `path` in the project, or replace the asset in the editor. */
	readonly relink: string;
}

export interface BundleImportResult {
	readonly document_hash: string;
	readonly files: number;
	readonly file_bytes: number;
	/** Library sounds taken from this machine's shared library (same sha256). */
	readonly restored: readonly {
		readonly asset_id: string;
		readonly library_id: string;
		readonly path: string;
	}[];
	readonly missing: readonly MissingAsset[];
}

type OwnedPath = { path: string; stat: Stats };
export interface Target {
	dir: string;
	root: OwnedPath;
	stage: OwnedPath;
	created: OwnedPath[];
}
const ownedPath = (path: string): OwnedPath => ({
	path,
	stat: lstatSync(path),
});
function stillOwned({ path, stat }: OwnedPath): boolean {
	try {
		const now = lstatSync(path, { throwIfNoEntry: false });
		return now?.ino === stat.ino && now.dev === stat.dev;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
		throw error;
	}
}

export function stagingDirectory(target: Target): string {
	if (!stillOwned(target.root) || !stillOwned(target.stage))
		throw changedDuringImport(target.dir);
	return target.stage.path;
}

/** The ownership check must come before mkdir. Work stays private while bundle files are read or shared. */
export function newTarget(
	projects: ProjectRegistry,
	given: string | undefined,
	name: string,
	projectsRootOverride?: string,
): Target {
	const dir =
		given === undefined
			? projects.newFolder(name, projectsRootOverride)
			: projects.writablePath(given);
	const created: OwnedPath[] = [];
	if (given === undefined) {
		created.push(ownedPath(dir));
	} else if (!existsSync(dir)) {
		const first = mkdirSync(dir, { recursive: true });
		if (first) {
			for (let path = dir; ; path = dirname(path)) {
				created.unshift(ownedPath(path));
				if (path === first) break;
			}
		}
	}
	try {
		if (!lstatSync(dir).isDirectory())
			throw apiError(409, "destination_not_empty", `${dir} is a file`);
		if (readdirSync(dir).length > 0) {
			if (existsSync(join(dir, DOCUMENT_FILE)))
				throw apiError(409, "project_exists", `${dir} is already a project`, {
					next: ["open", dir],
				});
			throw apiError(
				409,
				"destination_not_empty",
				`${dir} is not empty; give a new or empty folder`,
			);
		}
		const root = ownedPath(dir);
		const stage = ownedPath(mkdtempSync(join(dir, ".fishcut-import-")));
		return { dir, root, stage, created };
	} catch (error) {
		removeCreated(created);
		throw error;
	}
}

/** A user may add a file or replace an entry while the operation is in flight. Only unlink our original inodes. */
function removeCreated(entries: OwnedPath[]): void {
	for (const entry of entries.reverse()) {
		if (!stillOwned(entry)) continue;
		if (entry.stat.isDirectory()) {
			try {
				rmdirSync(entry.path);
			} catch (error) {
				if (
					!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(
						(error as NodeJS.ErrnoException).code ?? "",
					)
				)
					throw error;
			}
		} else rmSync(entry.path, { force: true });
	}
}

export function removeTarget(target: Target): void {
	if (!stillOwned(target.root)) return;
	if (stillOwned(target.stage))
		rmSync(target.stage.path, { recursive: true, force: true });
	removeCreated(target.created);
}

export function openTarget(
	projects: ProjectRegistry,
	target: Target,
	doc: VideoDocument,
	/** What must hold before the new project counts as made. */
	adopt?: (project: Project) => void,
): Project {
	projects.writablePath(target.dir);
	const stage = stagingDirectory(target);
	if (readdirSync(target.dir).some((name) => name !== basename(stage)))
		throw changedDuringImport(target.dir);
	const publish = (from: string, to: string) => {
		const entry = lstatSync(from);
		if (entry.isDirectory()) {
			mkdirSync(to);
			target.created.push(ownedPath(to));
			for (const name of readdirSync(from))
				publish(join(from, name), join(to, name));
		} else if (entry.isSymbolicLink()) {
			// made again, never `linkSync`: macOS follows a symbolic link there and would hard-link the file it points at
			symlinkSync(readlinkSync(from), to);
			target.created.push(ownedPath(to));
		} else {
			try {
				linkSync(from, to);
			} catch (error) {
				if (!cannotHardLink(error)) throw error;
				copyFileSync(
					from,
					to,
					constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL,
				);
			}
			target.created.push(ownedPath(to));
		}
	};
	for (const name of readdirSync(stage))
		publish(join(stage, name), join(target.dir, name));
	// The document appears after all media, as one exclusive file. A concurrently created project is never replaced.
	atomicWriteFile(join(stage, DOCUMENT_FILE), serializeDocument(doc));
	publish(join(stage, DOCUMENT_FILE), join(target.dir, DOCUMENT_FILE));
	const project = projects.open(target.dir).project;
	try {
		adopt?.(project);
	} catch (error) {
		projects.close(project.id);
		// `created` is kept, so the caller's `removeTarget` takes the written files away, and with them the folder
		// the open made for its lock
		const state = join(target.dir, dirname(LOCK_FILE));
		if (existsSync(state)) target.created.push(ownedPath(state));
		throw error;
	}
	target.created.length = 0;
	return project;
}

function writeAssetFile(dir: string, path: string, bytes: Uint8Array): string {
	const file = isPortablePath(path) ? inside(dir, path) : undefined;
	if (!file)
		throw apiError(
			422,
			"bundle_invalid",
			`asset path ${path} is not a portable path inside the project`,
		);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, bytes, { flag: "wx" });
	return file;
}

export async function importBundle(
	projects: ProjectRegistry,
	req: {
		readonly bundle: string | Uint8Array;
		readonly into?: string;
		readonly projectsRoot?: string;
		readonly assetWorkspace?: AssetWorkspace;
		/**
		 * Keeps the bundle's 분석 프로젝트 marker for the project just opened. When it throws, the import fails: the
		 * project is closed and what was written is removed.
		 */
		readonly keepMarker?: (project: Project, marker: AnalysisMarker) => void;
	},
): Promise<{ project: Project; result: BundleImportResult }> {
	let data: Uint8Array;
	if (typeof req.bundle === "string") {
		if (!existsSync(req.bundle) || !statSync(req.bundle).isFile())
			throw apiError(
				404,
				"bundle_not_found",
				`${req.bundle} is not a bundle file`,
			);
		data = await Bun.file(req.bundle).bytes();
	} else data = req.bundle;
	const invalid = (message: string, details?: Json) =>
		apiError(422, "bundle_invalid", message, defined({ details }));
	let entries: Map<string, File>;
	try {
		entries = await new Bun.Archive(data).files();
	} catch (error) {
		throw invalid(`not a project bundle: ${(error as Error).message}`);
	}
	const manifestFile = entries.get(BUNDLE_MANIFEST);
	const docFile = entries.get(BUNDLE_DOCUMENT);
	if (!manifestFile || !docFile)
		throw invalid(
			`not a project bundle: ${BUNDLE_MANIFEST} and ${BUNDLE_DOCUMENT} are required`,
		);
	let manifest: BundleManifest;
	try {
		manifest = readManifest(JSON.parse(await manifestFile.text()));
	} catch (error) {
		if (error instanceof BundleError)
			throw apiError(422, error.code, error.message);
		throw invalid(`manifest.json is not JSON: ${(error as Error).message}`);
	}
	// a marker that does not read would be an analysis project with the full tools
	const marker = readAnalysisMarker(manifest.analysis);
	if (manifest.analysis !== undefined && !marker)
		throw invalid("the bundle's analysis marker cannot be read");
	const text = await docFile.text();
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		throw invalid(`document.json is not JSON: ${(error as Error).message}`);
	}
	// the hash of the document exactly as it was bundled
	if (sha256Hex(canonicalJson(raw)) !== manifest.document_hash)
		throw corrupt(
			"document.json does not have the hash the manifest names; the bundle is damaged",
		);
	const parsed = parseDocument(text, { kinds: projects.runner.kinds });
	if (!parsed.ok)
		throw invalid(
			"document.json is not a valid document",
			parsed.errors as unknown as Json,
		);
	const doc = parsed.doc;
	try {
		checkBundlePaths(manifest, doc);
	} catch (error) {
		if (error instanceof BundleError)
			throw apiError(422, error.code, error.message);
		throw error;
	}
	const open = projects.list().find((p) => p.id === doc.id);
	if (open)
		throw apiError(
			409,
			"project_id_conflict",
			`this daemon already has the bundled project open at ${open.dir} (same document id ${doc.id}); a bundle keeps the id, so import it into another data folder or close that project first`,
		);
	// every file is read and checked before anything is written
	const bytesOf = new Map<string, Uint8Array>();
	for (const f of manifest.files) {
		const entry = entries.get(bundleFilePath(f.sha256));
		if (!entry)
			throw corrupt(`files/${f.sha256} is listed but not in the bundle`);
		const bytes = await entry.bytes();
		if (sha256Hex(bytes) !== f.sha256)
			throw corrupt(
				`files/${f.sha256} has other bytes than its sha256; the bundle is damaged`,
			);
		bytesOf.set(f.sha256, bytes);
	}
	const digestByPath = primaryDigests(manifest.files);
	const available = new Set(digestByPath.keys());
	// Older bundles may list the same project path as both a packed stem and a library omission.
	for (const left of manifest.left_out)
		if (left.root === "project")
			recordDigest(digestByPath, left.path, left.sha256);
	const target = newTarget(projects, req.into, doc.name, req.projectsRoot);
	try {
		const fileBytes = [...bytesOf.values()].reduce(
			(sum, bytes) => sum + bytes.byteLength,
			0,
		);
		for (const path of available) {
			const digest = digestByPath.get(path) as string;
			const bytes = bytesOf.get(digest) as Uint8Array;
			await shareWorkspaceFile(
				target.dir,
				writeAssetFile(stagingDirectory(target), path, bytes),
				req.assetWorkspace,
				digest,
			);
		}
		const restored: BundleImportResult["restored"][number][] = [];
		// Version 1 bundles made before stems were included also retain their paths in document.json.
		const missing: MissingAsset[] = missingStemFiles(
			referenceStemFiles(doc),
			digestByPath,
		).map((s) => ({
			...s,
			relink: `restore ${s.path} or separate the reference again`,
		}));
		for (const left of manifest.left_out) {
			if (left.root === "project" && available.has(left.path)) continue;
			if (left.library_id && left.root === "project") {
				const sound = findLibrarySound(left.library_id);
				const bytes = sound?.file
					? await Bun.file(sound.file).bytes()
					: undefined;
				if (bytes && sha256Hex(bytes) === left.sha256) {
					await shareWorkspaceFile(
						target.dir,
						writeAssetFile(stagingDirectory(target), left.path, bytes),
						req.assetWorkspace,
						left.sha256,
					);
					available.add(left.path);
					restored.push({
						asset_id: left.asset_id,
						library_id: left.library_id,
						path: left.path,
					});
					continue;
				}
			}
			const hint = excludeRule(left.reason)?.relink_hint;
			missing.push({
				...left,
				relink:
					left.root === "project"
						? `put the file with sha256 ${left.sha256} at ${left.path} in the project${left.library_id ? ` (library sound ${left.library_id}: ${libraryInstallHint().command})` : ""}${hint ? ` (${hint})` : ""}, or replace asset ${left.asset_id} in the editor`
						: `asset ${left.asset_id} lives under root "${left.root}"; replace it in the editor`,
			});
		}
		const { keepMarker } = req;
		const project = openTarget(
			projects,
			target,
			doc,
			marker && keepMarker ? (made) => keepMarker(made, marker) : undefined,
		);
		return {
			project,
			result: {
				document_hash: hashDocument(project.doc),
				files: manifest.files.length,
				file_bytes: fileBytes,
				restored,
				missing: missing.filter(
					(a) => a.root !== "project" || !available.has(a.path),
				),
			},
		};
	} finally {
		removeTarget(target);
	}
}

/**
 * The source language of a project: its document's; else the language its narration was spoken in (the speech job
 * records it in the asset's provenance); else the language of the one script style made for its frame.
 */
function sourceLanguage(doc: VideoDocument): string | undefined {
	if (doc.language) return doc.language;
	for (const a of doc.assets) {
		const spoken = a.provenance?.params?.language;
		if (typeof spoken === "string") return spoken;
	}
	const own = styleOfDocument(doc);
	if (own) return own.language;
	const frame = frameOfDocument(doc);
	const styles = frame ? STYLES.filter((s) => s.frame === frame.id) : [];
	return styles.length === 1 ? styles[0]?.language : undefined;
}

/** The new projects being made from an open one, by what was asked. */
const projectsBeingMade = new Set<string>();

/**
 * One project per request. A client that gave up waiting (the AI 작업실's CLI has a time limit, #2175) cannot stop the
 * daemon, and its retry must not make a second project while the first is still being made: it gets `refusal`.
 */
export async function onceAtATime<T>(
	request: readonly (string | null)[],
	refusal: () => Error,
	make: () => Promise<T>,
): Promise<T> {
	const key = JSON.stringify(request);
	if (projectsBeingMade.has(key)) throw refusal();
	projectsBeingMade.add(key);
	try {
		return await make();
	} finally {
		projectsBeingMade.delete(key);
	}
}

/** The project's language version in a new folder, opened. */
export async function createLanguageVersion(
	projects: ProjectRegistry,
	source: Project,
	req: {
		readonly language: string;
		readonly name?: string;
		readonly into?: string;
		readonly projectsRoot?: string;
		readonly assetWorkspace?: AssetWorkspace;
	},
): Promise<{ project: Project; report: LanguageVersionReport }> {
	return onceAtATime(
		["language", source.dir, req.language, req.name ?? null, req.into ?? null],
		() =>
			apiError(
				409,
				"language_version_in_progress",
				`the ${req.language} version of this project is still being made; wait for it and look for it in 모든 영상 before making it again`,
			),
		() => makeLanguageVersion(projects, source, req),
	);
}

async function makeLanguageVersion(
	projects: ProjectRegistry,
	source: Project,
	req: {
		readonly language: string;
		readonly name?: string;
		readonly into?: string;
		readonly projectsRoot?: string;
		readonly assetWorkspace?: AssetWorkspace;
	},
): Promise<{ project: Project; report: LanguageVersionReport }> {
	// a drag that is not let go may still be taken back: what the document shows is not the video yet
	if (source.gestureOpen)
		throw apiError(
			409,
			"language_version_source_busy",
			"something is being dragged in this project; let go of it, then make the language version again",
			{ retryable: true },
		);
	const revision = source.revision;
	let derived: ReturnType<typeof deriveLanguageVersion>;
	try {
		const from = sourceLanguage(source.doc);
		derived = deriveLanguageVersion(source.doc, projects.runner, {
			language: req.language,
			...defined({ name: req.name }),
			source: { path: source.dir, revision },
			...defined({ sourceLanguage: from }),
		});
	} catch (error) {
		if (error instanceof LanguageVersionError)
			throw apiError(400, error.code, error.message);
		throw error;
	}
	const doc = derived.doc;
	const target = newTarget(projects, req.into, doc.name, req.projectsRoot);
	try {
		const primary = doc.assets.flatMap((a) =>
			a.source?.root === "project" ? [a.source.path] : [],
		);
		const stems = referenceStemFiles(doc);
		const stemPaths = new Set(stems.map((s) => s.path));
		for (const path of new Set([...primary, ...stemPaths])) {
			const from = inside(source.dir, path);
			// a name Fishcut owns stays behind whatever points at it: stages.json holds a person's approvals
			const to =
				isPortablePath(path) && !ownedName(path.split("/"))
					? inside(stagingDirectory(target), path)
					: undefined;
			if (!from || !to || !existsSync(from)) {
				if (stemPaths.has(path))
					throw apiError(
						422,
						"missing_stem",
						`restore ${path} or separate the reference again`,
					);
				continue; // the new project reports an offline primary asset like the source does
			}
			mkdirSync(dirname(to), { recursive: true });
			// a clone where the volume can (APFS), else a copy; the new project owns its bytes either way
			copyFileSync(
				from,
				to,
				constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL,
			);
			await shareWorkspaceFile(target.dir, to, req.assetWorkspace);
		}
		const project = openTarget(projects, target, doc);
		return { project, report: derived.report };
	} finally {
		removeTarget(target);
	}
}

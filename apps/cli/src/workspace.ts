import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	constants,
	copyFileSync,
	cpSync,
	linkSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import {
	basename,
	dirname,
	extname,
	join,
	parse,
	relative,
	resolve,
	sep,
} from "node:path";
import {
	DATA_DIR_ENV,
	defaultDataDir,
	publishingDir,
} from "@fishcut/core/data-folder";
import {
	parseDocument,
	REFERENCE_KIND,
	referenceStems,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	acquirePidLock,
	livePidLock,
	releasePidLock,
} from "@fishcut/core/pid-lock";
import {
	DOCUMENT_FILE,
	DRAFT_LINK_FILE,
	DRAFT_LOCK_FILE,
	STAGE_STATE_FILE,
} from "@fishcut/core/project";
import { ProjectDoneStore } from "@fishcut/core/project-done";
import {
	ensureOutputDirectory,
	type OutputKind,
	outputRoot,
	projectOutputFolder,
} from "@fishcut/core/protocol/output-folder";
import {
	physicalPath,
	projectsRoot,
} from "@fishcut/core/protocol/project-folder";
import {
	type PublishingState,
	PublishingStore,
	SCHEDULE_ENDED,
	ScheduleStore,
} from "@fishcut/core/publishing";
import { cannotHardLink, shareAssetFile } from "@fishcut/core/workspace-assets";
import {
	WorkspaceLock,
	WorkspaceRunningError,
} from "@fishcut/core/workspace-lock";
import { failure } from "./client.ts";

interface WorkspaceIo {
	out(text: string): void;
}

export interface WorkspacePaths {
	readonly workspace: string;
	readonly projects: string;
	readonly assets: string;
	readonly outputs: string;
}

export function workspacePaths(
	env: NodeJS.ProcessEnv = process.env,
	home = env.HOME || homedir(),
	dataDir?: string,
): WorkspacePaths {
	const workspace = resolve(
		dataDir ?? env[DATA_DIR_ENV] ?? defaultDataDir(home),
	);
	const projects = projectsRoot(env, home, workspace);
	return {
		workspace,
		projects,
		assets: join(workspace, "assets", "objects"),
		outputs: outputRoot(env, home),
	};
}

interface AdoptedProject {
	readonly name: string;
	readonly from: string;
	readonly to: string;
	readonly outputs: string;
	readonly status: "ready" | "moved" | "skipped";
	readonly reason?: string;
	readonly action?: string;
	readonly retained_source?: string;
}

function lock(path: string): void {
	const holder = acquirePidLock(path, false);
	if (holder !== undefined)
		throw failure(
			"workspace_running",
			`${path} is locked by daemon pid ${holder}; stop it before adopting projects`,
			{ next: ["stop"] },
		);
}

function workspaceGuard(root: string): () => void {
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const workspace = new WorkspaceLock(root);
	const daemon = join(root, "daemon.lock");
	try {
		workspace.acquire();
	} catch (error) {
		if (error instanceof WorkspaceRunningError)
			throw failure("workspace_running", error.message, { next: ["stop"] });
		throw error;
	}
	try {
		// Also reserve the data lock: an already running daemon may have started before workspace ownership existed.
		lock(daemon);
	} catch (error) {
		workspace.release();
		throw error;
	}
	return () => {
		try {
			releasePidLock(daemon);
		} finally {
			workspace.release();
		}
	};
}

function actualDirectory(path: string): boolean {
	const st = lstatSync(path, { throwIfNoEntry: false });
	if (!st) return false;
	if (!st.isDirectory())
		throw new Error(`expected an ordinary directory: ${path}`);
	return true;
}

const mediaKinds = new Set(["image", "video", "audio", REFERENCE_KIND]);
const kindsRegistry = createDefaultKinds();
const readDocument = (project: string) =>
	parseDocument(readFileSync(join(project, "document.json"), "utf8"), {
		kinds: kindsRegistry,
	});

/** Walk the link components in filesystem order: "link/.." uses the link's physical parent.
 * Relative steps within the tree move with it. An absolute target in a cache stays anchored outside it. */
function relocationLink(
	tree: string,
	project: AdoptedProject,
	path: string,
	visitDirectory?: (inode: string, asset: string) => void,
): string | undefined {
	const parts = path.split("/").reverse();
	let dir = tree;
	let inProject = true;
	let lastLink: string | undefined;
	let unstable: string | undefined;
	let treeId: string | undefined;
	let links = 0;
	for (let part = parts.pop(); part !== undefined; part = parts.pop()) {
		if (!part || part === ".") continue;
		if (part === "..") {
			if (inProject && dir === tree) {
				unstable ??= lastLink;
				inProject = false;
			}
			dir = dirname(dir);
			continue;
		}
		const entry = join(dir, part);
		if (
			!inProject &&
			(entry === project.from || entry === project.to || entry === tree)
		)
			unstable ??= lastLink;
		const info = lstatSync(entry, { bigint: true, throwIfNoEntry: false });
		if (!info) break;
		if (!info.isSymbolicLink()) {
			if (!info.isDirectory() && parts.length) break;
			if (!inProject && info.isDirectory()) {
				const inode = `${info.dev}:${info.ino}`;
				visitDirectory?.(inode, path);
				// The volume may resolve a different spelling to the moving directory.
				treeId ??= fileId(tree);
				if (inode === treeId) unstable ??= lastLink;
			}
			dir = entry;
			continue;
		}
		const target = readlinkSync(entry);
		lastLink = `${inProject ? relative(tree, entry) : entry} -> ${target}`;
		if (++links > 40) return lastLink;
		const root = parse(target).root;
		if (root) {
			inProject = false;
			dir = root;
		}
		parts.push(...target.slice(root.length).split(sep).reverse());
	}
	return unstable;
}

function assetLinkReason(
	project: AdoptedProject,
	tree: string,
	visitDirectory: (inode: string, asset: string) => void,
): string | undefined {
	if (
		!lstatSync(join(tree, "document.json"), { throwIfNoEntry: false })?.isFile()
	)
		return "document is not a regular file";
	const read = readDocument(tree);
	if (!read.ok) return "invalid Fishcut document";
	const paths = new Set<string>();
	for (const asset of read.doc.assets) {
		if (asset.source?.root === "project") paths.add(asset.source.path);
		const stems = referenceStems(asset);
		if (stems) {
			paths.add(stems.vocals);
			paths.add(stems.background);
		}
	}
	let first: string | undefined;
	for (const path of paths) {
		const link = relocationLink(tree, project, path, visitDirectory);
		if (link)
			first ??= `asset ${path} depends on its current project location (${link})`;
	}
	return first;
}

function skipReason(
	project: AdoptedProject,
	assetReason?: string,
): string | undefined {
	for (const path of ["exports", ".fishcut", ...kinds]) {
		const info = lstatSync(join(project.from, path), { throwIfNoEntry: false });
		if (info && !info.isDirectory()) return `${path} is not a directory`;
	}
	const owner = join(project.from, ".fishcut", "daemon.lock");
	const marker = lstatSync(owner, { throwIfNoEntry: false });
	if (marker && (!marker.isFile() || livePidLock(owner) !== undefined))
		return "project lock present";
	if (assetReason) return assetReason;
	for (const path of ["media", "media/imported"]) {
		const dir = join(project.from, path);
		const info = lstatSync(dir, { throwIfNoEntry: false });
		if (!info || info.isDirectory()) continue;
		if (info.isSymbolicLink()) {
			const link = relocationLink(project.from, project, path);
			if (link)
				return `${path} depends on its current project location (${link})`;
			if (statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
		}
		return `${path} is not a directory`;
	}
	for (const folder of [dirname(project.outputs), project.outputs]) {
		const output = lstatSync(folder, { throwIfNoEntry: false });
		if (output && !output.isDirectory()) return "output is not a directory";
	}
	return undefined;
}

/** A project can name original files outside media/imported as well as the files the importer placed there. */
function sourceFiles(project: string): Set<string> {
	const read = readDocument(project);
	if (!read.ok) throw new Error(`invalid Fishcut document: ${project}`);
	const files = new Set<string>();
	for (const { kind, source } of read.doc.assets) {
		if (
			mediaKinds.has(kind) &&
			source?.root === "project" &&
			!source.path.startsWith(".fishcut/") &&
			![
				DOCUMENT_FILE,
				STAGE_STATE_FILE,
				DRAFT_LINK_FILE,
				DRAFT_LOCK_FILE,
			].includes(source.path)
		)
			files.add(source.path);
	}
	return files;
}

type MacProjectFiles = typeof import("./macos-project-files.ts");

/** Numeric principals, ordered ACL entries and BSD file flags, independent of the path and display locale. */
function accessMetadata(path: string): { acl: string; flags: string } {
	const [header, ...entries] = execFileSync("/bin/ls", ["-ldebnO", path], {
		encoding: "utf8",
		env: { ...process.env, LC_ALL: "C", CLICOLOR: "", CLICOLOR_FORCE: "" },
	})
		.trimEnd()
		.split("\n");
	const flags = header?.match(/^\S+\s+\d+\s+\d+\s+\d+\s+(\S+)/)?.[1];
	if (!flags) throw new Error(`cannot verify access metadata for ${path}`);
	return { acl: entries.join("\n"), flags };
}

function shareableAccess(path: string): boolean {
	const mode = lstatSync(path).mode & 0o7777;
	if (mode !== 0o644 && mode !== 0o444) return false;
	const { acl, flags } = accessMetadata(path);
	return !acl && flags === "-";
}

async function consolidateImportedAssets(
	project: string,
	workspace: string,
	macFiles: MacProjectFiles | undefined,
): Promise<void> {
	if (!macFiles) return; // The portable path preserves the original project's file metadata without deduplicating.
	const files = sourceFiles(project);
	const media = join(project, "media"),
		imported = join(media, "imported");
	// A linked media directory may be readable in both locations, but the project does not own the directory's files.
	if (
		lstatSync(media, { throwIfNoEntry: false })?.isDirectory() &&
		lstatSync(imported, { throwIfNoEntry: false })?.isDirectory()
	) {
		for (const entry of readdirSync(imported, { withFileTypes: true })) {
			if (entry.isFile()) files.add(`media/imported/${entry.name}`);
		}
	}
	for (const rel of files) {
		const path = join(project, rel);
		// CapCut source links (and a project's links through external media directories) keep their locator.
		if (
			lstatSync(path, { throwIfNoEntry: false })?.isFile() &&
			physicalPath(path) === path
		) {
			const link = macFiles.assetLink(path, shareableAccess);
			if (link) await shareAssetFile(path, workspace, undefined, link);
		}
	}
}

function fileId(path: string): string | undefined {
	const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
	return s && `${s.dev}:${s.ino}`;
}

function below(root: string, value: string): boolean {
	const path = relative(root, value);
	return path === "" || (path !== ".." && !path.startsWith(`..${sep}`));
}

async function sha256(path: string): Promise<string> {
	const hash = new Bun.CryptoHasher("sha256");
	for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
	return hash.digest("hex");
}

/** Never replaces an existing result. Retrying a partially published set reuses the same bytes and names. */
async function publishEntry(source: string, dest: string): Promise<void> {
	const st = lstatSync(source);
	if (!st.isFile() && !st.isDirectory())
		throw new Error(`cannot adopt a linked or special result: ${source}`);
	const ext = extname(dest),
		stem = dest.slice(0, dest.length - ext.length);
	let digest: string | undefined;
	for (let i = 1; ; i++) {
		const target = i === 1 ? dest : `${stem}-${i}${ext}`;
		const exists = lstatSync(target, { throwIfNoEntry: false });
		if (st.isDirectory()) {
			if (exists && !exists.isDirectory()) continue;
			if (!exists) mkdirSync(target);
			for (const child of readdirSync(source))
				await publishEntry(join(source, child), join(target, child));
			return;
		}
		if (exists) {
			if (exists.isFile() && exists.size === st.size) {
				if (st.dev === exists.dev && st.ino === exists.ino) return;
				digest ??= await sha256(source);
				if (digest === (await sha256(target))) return;
			}
			continue;
		}
		try {
			try {
				linkSync(source, target);
			} catch (error) {
				if (!cannotHardLink(error)) throw error;
				copyFileSync(
					source,
					target,
					constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
				);
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") {
				i--;
				continue;
			}
			throw error;
		}
		return;
	}
}

const kinds = ["renders", "covers", "publish"] as const;
const cover = (name: string) => /\.cover\.(jpe?g|png|webp)$/i.test(name);

async function publishResults(
	project: AdoptedProject,
	env: NodeJS.ProcessEnv,
): Promise<void> {
	const place = async (dir: string, name: string, kind: OutputKind) => {
		const folder = projectOutputFolder(project.to, kind, env);
		await publishEntry(
			join(dir, name),
			join(ensureOutputDirectory(folder), name),
		);
	};
	// Explicitly classified handoffs keep their kind. Older flat exports are renders (including bundles), except covers.
	const exports = join(project.to, "exports");
	// The automated fixture's exports tree already is its result folder. Keep its files and nested bundles in place.
	if (project.outputs !== exports && actualDirectory(exports)) {
		for (const name of readdirSync(exports)) {
			const kind = kinds.find((k) => k === name);
			if (kind && actualDirectory(join(exports, name))) {
				for (const child of readdirSync(join(exports, name)))
					await place(join(exports, name), child, kind);
			} else await place(exports, name, cover(name) ? "covers" : "renders");
		}
	}
	for (const kind of kinds) {
		const dir = join(project.to, kind);
		if (actualDirectory(dir))
			for (const name of readdirSync(dir)) await place(dir, name, kind);
	}
	// Some production projects already share the result directory with finished files. Preserve those while keeping
	// top-level files referenced as document inputs in the project; copies of all original paths stay addressable there.
	const inputs = sourceFiles(project.to);
	for (const entry of readdirSync(project.to, { withFileTypes: true })) {
		if (!entry.isFile() || inputs.has(entry.name)) continue;
		if (cover(entry.name)) await place(project.to, entry.name, "covers");
		else if (/\.(mp4|mov|m4a|wav|fishcut-bundle)$/i.test(entry.name))
			await place(project.to, entry.name, "renders");
	}
}

const hasPublishingData = (state: PublishingState, path: string) =>
	Object.hasOwn(state.copies, path) ||
	Object.hasOwn(state.copyHistory, path) ||
	Object.hasOwn(state.selections, path) ||
	// a 새 판 of another project, or the first video of one (#2673)
	Object.entries(state.editions ?? {}).some(
		([edition, root]) => edition === path || root === path,
	);

function movePublishingData(
	store: PublishingStore,
	from: string,
	to: string,
): void {
	// nothing here, or a retry after this atomic update: the records below are still looked at
	if (hasPublishingData(store.state(), from))
		store.update((state) => {
			if (hasPublishingData(state, to))
				throw new Error(`publishing data already exists for ${to}`);
			function rekey<T>(
				table: Readonly<Record<string, T>>,
			): Readonly<Record<string, T>> {
				const value = table[from];
				if (value === undefined) return table;
				const next = { ...table, [to]: value };
				delete next[from];
				return next;
			}
			return {
				...state,
				copies: rekey(state.copies),
				copyHistory: rekey(state.copyHistory),
				selections: rekey(state.selections),
				...(state.editions
					? {
							editions: Object.fromEntries(
								Object.entries(state.editions).map(([edition, root]) => [
									edition === from ? to : edition,
									root === from ? to : root,
								]),
							),
						}
					: {}),
			};
		});
	store.moveRecordProject(from, to);
}

// The trusted workspace journal describes one complete directory cutover. Its inode checks also keep a retry from
// removing or adopting a same-named folder that the person created in the meantime.
interface Cutover {
	name: string;
	source: string;
	target: string;
	token: string;
	preparing?: true;
	container?: string;
}
/** A previous run can leave a complete project at either final path or in a journal-owned temporary folder. */
function pendingLinkReason(
	project: AdoptedProject,
	plan: Cutover,
	visitDirectory: (inode: string, asset: string) => void,
): string | undefined {
	const name = `.adopt-${plan.token}`;
	const trees = [
		[project.from, plan.source],
		[join(dirname(project.from), name), plan.source],
		[project.to, plan.target],
	] as [string, string][];
	if (!plan.preparing) {
		const stage = join(dirname(project.to), name);
		trees.push([plan.container ? join(stage, "project") : stage, plan.target]);
	}
	let first: string | undefined;
	for (const [dir, id] of trees) {
		if (fileId(dir) !== id) continue;
		const reason = assetLinkReason(project, dir, visitDirectory);
		first ??= reason;
	}
	return first;
}

function journalEntries(dir: string): Map<string, Cutover> {
	const entries = new Map<string, Cutover>();
	if (!actualDirectory(dir)) return entries;
	for (const filename of readdirSync(dir).filter((name) =>
		name.endsWith(".json"),
	)) {
		const file = join(dir, filename);
		if (!lstatSync(file).isFile())
			throw new Error(`invalid workspace adoption record: ${file}`);
		const row = JSON.parse(readFileSync(file, "utf8")) as Cutover;
		if (
			typeof row.name !== "string" ||
			!row.name ||
			row.name.startsWith(".") ||
			basename(row.name) !== row.name ||
			!/^\d+:\d+$/.test(row.source) ||
			!/^\d+:\d+$/.test(row.target) ||
			!/^[0-9a-f-]{36}$/.test(row.token) ||
			(row.container !== undefined && !/^\d+:\d+$/.test(row.container)) ||
			filename !== recordName(row.name)
		)
			throw new Error(`invalid workspace adoption record: ${file}`);
		entries.set(row.name, row);
	}
	return entries;
}
const recordName = (name: string) =>
	`${createHash("sha256").update(name).digest("hex")}.json`;
function writeRecord(path: string, row: Cutover): void {
	const tmp = `${path}.${crypto.randomUUID()}.tmp`;
	writeFileSync(tmp, JSON.stringify(row), {
		flag: "wx",
		mode: 0o600,
		flush: true,
	});
	try {
		renameSync(tmp, path);
	} finally {
		rmSync(tmp, { force: true });
	}
}

/** A directory id identifies the original tree but cannot detect a later edit to a file inside it. */
async function verifyCopy(
	original: string,
	copy: string,
	workspace: string,
	macFiles: MacProjectFiles | undefined,
	sourceDevice = lstatSync(original).dev,
): Promise<void> {
	const before = lstatSync(original),
		after = lstatSync(copy, { throwIfNoEntry: false });
	if (before.dev !== sourceDevice)
		throw new Error(
			`original retained because it contains a mounted volume: ${original}`,
		);
	if (after && macFiles) {
		const sourceAccess = accessMetadata(original),
			copiedAccess = accessMetadata(copy);
		if (
			before.uid !== after.uid ||
			before.gid !== after.gid ||
			sourceAccess.acl !== copiedAccess.acl ||
			sourceAccess.flags !== copiedAccess.flags
		)
			throw new Error(
				`original retained because its ownership, ACL or flags differ: ${original}`,
			);
		const originalMode = before.mode & 0o7777,
			copiedMode = after.mode & 0o7777;
		if (originalMode !== copiedMode) {
			// Sharing an ordinary media file intentionally removes its owner's write bit. Verify the exact shared inode.
			const shared =
				before.isFile() &&
				after.isFile() &&
				originalMode === 0o644 &&
				copiedMode === 0o444 &&
				fileId(join(workspace, "assets", "objects", await sha256(original))) ===
					fileId(copy);
			if (!shared)
				throw new Error(
					`original retained because file permissions differ: ${original}`,
				);
		}
		await macFiles.verifyAttributes(original, copy, sha256);
	}
	if (before.isDirectory() && after?.isDirectory()) {
		for (const name of readdirSync(original))
			await verifyCopy(
				join(original, name),
				join(copy, name),
				workspace,
				macFiles,
				sourceDevice,
			);
		return;
	}
	if (
		before.isSymbolicLink() &&
		after?.isSymbolicLink() &&
		readlinkSync(original) === readlinkSync(copy)
	)
		return;
	if (
		before.isFile() &&
		after?.isFile() &&
		before.size === after.size &&
		(await sha256(original)) === (await sha256(copy))
	)
		return;
	throw new Error(`original retained because its copy differs: ${original}`);
}

async function adoptOne(
	project: AdoptedProject,
	workspace: string,
	env: NodeJS.ProcessEnv,
	journal: string,
	publishing: PublishingStore,
	pending?: Cutover,
): Promise<string | undefined> {
	const record = join(journal, recordName(project.name));
	const token = pending?.token ?? crypto.randomUUID();
	const stage = join(dirname(project.to), `.adopt-${token}`);
	const backup = join(dirname(project.from), `.adopt-${token}`);
	const macFiles =
		process.platform === "darwin"
			? await import("./macos-project-files.ts")
			: undefined;
	let plan = pending;
	const tree = join(stage, "project");
	let retained: string | undefined;
	const lockedDirs = new Set<string>();
	const takeProject = (dir: string, id: string) => {
		const metadata = join(dir, ".fishcut");
		if (!actualDirectory(metadata)) mkdirSync(metadata, { mode: 0o700 });
		lock(join(metadata, "daemon.lock"));
		lockedDirs.add(id);
	};
	try {
		if (!plan) {
			// A separate daemon might own this explicit project even when the workspace itself is stopped.
			const source = fileId(project.from);
			if (!source) throw new Error(`project disappeared: ${project.from}`);
			const crossVolume =
				statSync(project.from).dev !== statSync(dirname(project.to)).dev;
			takeProject(project.from, source);
			if (crossVolume) {
				// Reserve an empty inode and journal it before copying large assets. A killed copy retries in this same
				// private directory, without leaving another full-sized staging folder behind on every retry.
				mkdirSync(stage, { mode: 0o700 });
				const target = fileId(stage);
				if (!target)
					throw new Error(`adoption staging folder disappeared: ${stage}`);
				plan = { name: project.name, source, target, token, preparing: true };
			} else {
				await consolidateImportedAssets(project.from, workspace, macFiles);
				plan = { name: project.name, source, target: source, token };
			}
			writeRecord(record, plan);
		} else {
			for (const dir of [project.from, project.to, stage, tree, backup]) {
				const id = fileId(dir);
				if (id === plan.source || id === plan.target) takeProject(dir, id);
			}
		}
		if (plan.preparing) {
			if (
				fileId(project.from) !== plan.source ||
				fileId(stage) !== plan.target ||
				fileId(project.to)
			)
				throw new Error(
					`adoption staging folder or original changed: ${project.from}`,
				);
			for (const entry of readdirSync(stage))
				rmSync(join(stage, entry), { recursive: true, force: true });
			// Keeping the complete project in its own child preserves the container inode recorded before the copy.
			if (macFiles) {
				mkdirSync(tree, { mode: 0o700 });
				macFiles.copyProject(project.from, tree);
			} else
				cpSync(project.from, tree, {
					recursive: true,
					verbatimSymlinks: true,
					preserveTimestamps: true,
					mode: constants.COPYFILE_FICLONE,
					errorOnExist: true,
					force: false,
				});
			const treeId = fileId(tree);
			if (!treeId)
				throw new Error(`adoption staging folder disappeared: ${tree}`);
			lockedDirs.add(treeId);
			await consolidateImportedAssets(tree, workspace, macFiles);
			plan = {
				name: plan.name,
				source: plan.source,
				target: treeId,
				container: plan.target,
				token,
			};
			writeRecord(record, plan);
		}
		const copied = plan.source !== plan.target;
		const candidate = copied ? (plan.container ? tree : stage) : project.from;
		if (fileId(project.to) !== plan.target) {
			if (fileId(project.to) || fileId(candidate) !== plan.target)
				throw new Error(
					`adoption destination or source changed: ${project.to}`,
				);
			renameSync(candidate, project.to);
		}
		if (plan.container && fileId(stage) === plan.container) rmdirSync(stage);
		// A same-volume move is one rename. For a copied tree, keep the original in the source filesystem until all
		// results have been written. A killed run can resume from this point without guessing which copy is complete.
		// What finds the project by its folder moves before the results: a run that stops at them leaves the two
		// together, and the person can go on at the new place (#2770).
		if (copied && fileId(project.from) === plan.source) {
			if (fileId(backup)) throw new Error(`adoption backup exists: ${backup}`);
			renameSync(project.from, backup);
		}
		movePublishingData(publishing, project.from, project.to);
		new ProjectDoneStore(workspace).move(project.from, project.to);
		await publishResults(project, env);
		if (copied && fileId(backup)) {
			if (fileId(backup) !== plan.source)
				throw new Error(`adoption backup changed: ${backup}`);
			await verifyCopy(backup, project.to, workspace, macFiles);
			if (process.platform === "darwin") rmSync(backup, { recursive: true });
			else retained = backup; // The portable copy verifies content, but cannot compare filesystem ACLs and xattrs.
		}
		rmSync(record);
		return retained;
	} finally {
		// Release only our PID, at the actual location after either kind of move. A copied marker has the same PID.
		for (const dir of [project.from, project.to, stage, tree, backup]) {
			const id = fileId(dir);
			if (id && lockedDirs.has(id))
				releasePidLock(join(dir, ".fishcut", "daemon.lock"));
		}
		if (
			plan &&
			!lstatSync(record, { throwIfNoEntry: false }) &&
			fileId(stage) === plan.target
		)
			rmSync(stage, { recursive: true });
	}
}

export async function adoptProjects(
	from: string,
	to: string,
	apply = false,
	workspace = dirname(to),
	env: NodeJS.ProcessEnv = process.env,
): Promise<AdoptedProject[]> {
	const source = physicalPath(from),
		target = physicalPath(to),
		output = physicalPath(outputRoot(env));
	const inProjectResults =
		projectOutputFolder(target, "renders", env) === join(target, "exports");
	if (
		below(source, target) ||
		below(target, source) ||
		(!inProjectResults && (below(target, output) || below(output, target)))
	)
		throw new Error(
			"workspace project and output/source roots must be separate",
		);
	const journalRoot = join(workspace, ".adoptions");
	const journal = join(
		journalRoot,
		createHash("sha256")
			.update(
				JSON.stringify([source, target, inProjectResults ? target : output]),
			)
			.digest("hex"),
	);
	if (lstatSync(journalRoot, { throwIfNoEntry: false }))
		actualDirectory(journalRoot);
	const pending = journalEntries(journal);
	const names = new Set(pending.keys());
	if (actualDirectory(source)) {
		for (const e of readdirSync(source, { withFileTypes: true })) {
			if (
				e.isDirectory() &&
				!e.name.startsWith(".") &&
				lstatSync(join(source, e.name, "document.json"), {
					throwIfNoEntry: false,
				})
			)
				names.add(e.name);
		}
	}
	const publishing = new PublishingStore(publishingDir(workspace));
	const state = publishing.state();
	// read before anything moves: a damaged record stops the whole run here
	const records = publishing.records();
	// those kept for a disconnected channel too: a reconnect puts them back beside the others
	const published = new Set([
		...records.map((r) => r.project),
		...publishing.preservedProjects(),
	]);
	// an upload worker is its own process and can outlive the daemon: its last write would bring the old folder back.
	// `records()` reads `uploading` only while that process lives.
	const sending = new Set(
		records.filter((r) => r.status === "uploading").map((r) => r.project),
	);
	const hasData = (path: string) =>
		hasPublishingData(state, path) || published.has(path);
	const marked = new Set(
		new ProjectDoneStore(workspace).read().map((e) => e.path),
	);
	const waiting = new ScheduleStore(publishing.dir)
		.list()
		.filter((s) => !SCHEDULE_ENDED.includes(s.status));
	const owners = new Map<string, string>();
	for (const name of names) {
		const inode = fileId(join(source, name));
		if (inode) owners.set(inode, name);
	}
	const neededAtSource = new Map<string, string>();
	const candidates = [...names]
		.sort((a, b) => a.localeCompare(b))
		.map((name) => {
			const dest = join(target, name);
			const row: AdoptedProject = {
				name,
				from: join(source, name),
				to: dest,
				outputs: projectOutputFolder(dest, "renders", env),
				status: "ready",
			};
			const previous = pending.get(name);
			// Check the whole batch before its first move: even a project that stays here can depend on a sibling's assets.
			const visitDirectory = (id: string, path: string) => {
				const owner = owners.get(id);
				if (owner && owner !== name && !neededAtSource.has(owner))
					neededAtSource.set(
						owner,
						`asset ${name}/${path} uses this project at its current location`,
					);
			};
			const links = previous
				? pendingLinkReason(row, previous, visitDirectory)
				: assetLinkReason(row, row.from, visitDirectory);
			return { row, previous, links };
		});
	const projects: AdoptedProject[] = [];
	for (const { row, previous, links } of candidates) {
		if (!previous && fileId(row.to)) {
			projects.push({ ...row, status: "skipped", reason: "target exists" });
			continue;
		}
		const schedule = waiting.find(
			(s) =>
				physicalPath(s.project) === row.from ||
				physicalPath(s.project) === row.to,
		);
		// A first run finds no folder at the new place, so what names it is an earlier project's, and this one would take
		// it over (#2770). A run that stopped may have left records naming both folders; this one moves the rest.
		const conflict = previous
			? hasPublishingData(state, row.from) && hasPublishingData(state, row.to)
			: hasData(row.to) || marked.has(row.to);
		const reason = schedule
			? "active publish schedule"
			: sending.has(row.from)
				? "publish in progress"
				: conflict
					? "destination has publishing data or a done mark"
					: (neededAtSource.get(row.name) ??
						(previous ? links : skipReason(row, links)));
		if (reason) {
			const action = schedule
				? schedule.status === "scheduled"
					? `let ${schedule.id} finish or cancel it with fishcut publish schedule cancel ${schedule.id}`
					: `let the daemon finish ${schedule.id} before adopting this project`
				: sending.has(row.from)
					? "let the upload finish before adopting this project"
					: // under another name it comes to a place nothing names. Only for a project that loses nothing by
						// it: its own records would stay at the old path, and others may use its files where they are
						conflict &&
							!previous &&
							!hasData(row.from) &&
							!marked.has(row.from) &&
							!neededAtSource.has(row.name) &&
							!skipReason(row, links)
						? "rename the old project folder and run fishcut workspace adopt again"
						: undefined;
			projects.push({
				...row,
				status: "skipped",
				reason,
				...(action ? { action } : {}),
			});
			continue;
		}
		let retained: string | undefined;
		if (apply) {
			mkdirSync(target, { recursive: true, mode: 0o700 });
			mkdirSync(journal, { recursive: true, mode: 0o700 });
			retained = await adoptOne(
				row,
				workspace,
				env,
				journal,
				publishing,
				previous,
			);
		}
		projects.push({
			...row,
			status: apply ? "moved" : "ready",
			...(retained
				? {
						retained_source: retained,
						reason:
							"filesystem metadata was not verified; original backup: " +
							retained,
					}
				: {}),
		});
	}
	return projects;
}

export async function runWorkspace(
	args: string[],
	values: {
		readonly from?: string;
		readonly apply?: boolean;
		readonly json?: boolean;
		readonly "data-dir"?: string;
	},
	io: WorkspaceIo,
	cliPath: (input: string) => string,
): Promise<number> {
	const sub = args[0] ?? "status";
	const paths = workspacePaths(process.env, undefined, values["data-dir"]);
	if (sub === "status") {
		io.out(
			values.json
				? JSON.stringify({ ok: true, workspace: paths })
				: `workspace ${paths.workspace}\nprojects ${paths.projects}\nassets ${paths.assets}\noutputs ${paths.outputs}`,
		);
		return 0;
	}
	if (sub !== "adopt")
		throw failure("usage", `workspace: unknown subcommand "${sub}"`, {
			next: ["workspace", "status"],
		});
	const from = values.from ? cliPath(values.from) : paths.outputs;
	const release = values.apply ? workspaceGuard(paths.workspace) : undefined;
	let projects: AdoptedProject[];
	try {
		projects = await adoptProjects(
			from,
			paths.projects,
			values.apply,
			paths.workspace,
		);
	} finally {
		release?.();
	}
	const changed = projects.filter((p) => p.status !== "skipped").length;
	io.out(
		values.json
			? JSON.stringify({
					ok: true,
					applied: values.apply === true,
					from,
					to: paths.projects,
					projects,
				})
			: [
					values.apply
						? `adopted ${changed} project(s)`
						: `would adopt ${changed} project(s) (pass --apply to move them)`,
					...projects.map(
						(p) =>
							`${p.status.padEnd(7)} ${p.from} -> ${p.to}${p.reason ? ` (${p.reason}${p.action ? `; ${p.action}` : ""})` : ""}`,
					),
				].join("\n"),
	);
	return 0;
}

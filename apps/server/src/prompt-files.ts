// The photos and videos of a request that has no project yet (#2718): a phone sends them with the words that begin a new
// video, and Pi makes the project later. Each file waits in the data folder, under its conversation, with the ID of the
// asset it will be, so the line that names it in the request (`withRequestFiles`) holds in the project too.
// When Pi makes the project, the files its requests named go into it (`movePromptFiles`). One that got no project is
// deleted seven days after it came (`dropOldPromptFiles`); nothing else in the data folder is touched.
//
//   <data>/prompt-files/<conversation>/<asset id>        the bytes
//   <data>/prompt-files/<conversation>/<asset id>.json   PromptFile
import {
	constants,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
} from "node:fs";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { PI_REQUEST_FILES_MAX, splitRequest } from "@fishcut/core/agent";
import { newId } from "@fishcut/core/document";
import { apiError, safeDiagnostic } from "./errors.ts";
import {
	type AssetWorkspace,
	IMPORT_DIR,
	importName,
	phoneUploadName,
	placeImported,
	readUpload,
	receiveUpload,
	uploadedAsset,
} from "./import-file.ts";
import { hashFile } from "./media-cache.ts";
import type { Project } from "./project.ts";
import { atomicWriteFile } from "./storage.ts";

const FOLDER = "prompt-files";
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * How many files one conversation may have waiting: more than one request takes, since what was taken out before it was
 * sent waits here too, and so does what an earlier message named while Pi only asked something back.
 */
export const PROMPT_FILES_WAITING_MAX = 3 * PI_REQUEST_FILES_MAX;
export interface PromptFile {
	/** The ID its asset will have. */
	readonly id: string;
	readonly name: string;
	readonly kind: string;
	readonly sha256: string;
	readonly received_at: string;
}

const list = (dir: string): string[] =>
	existsSync(dir) ? readdirSync(dir) : [];

/** The files waiting in one conversation's folder, in the order they came. */
function waiting(dir: string): PromptFile[] {
	const files: PromptFile[] = [];
	for (const entry of list(dir)) {
		if (!entry.endsWith(".json") || entry.startsWith(".")) continue;
		try {
			const file: PromptFile = JSON.parse(
				readFileSync(join(dir, entry), "utf8"),
			);
			if (
				file.id === entry.slice(0, -".json".length) &&
				Number.isFinite(Date.parse(file.received_at))
			)
				files.push(file);
		} catch {
			// a record that cannot be read is no file to anybody; it goes with the others in time
		}
	}
	return files.sort((a, b) => a.received_at.localeCompare(b.received_at));
}

function forget(dir: string, id: string): void {
	rmSync(join(dir, `${id}.json`), { force: true });
	rmSync(join(dir, id), { force: true });
}

const full = () =>
	apiError(
		409,
		"prompt_files_full",
		`At most ${PROMPT_FILES_WAITING_MAX} files wait in one conversation before it has a project.`,
	);

/** Takes the bytes of one file for a conversation that is there. `stillAllowed` as for an import. */
export async function keepPromptFile(
	req: Request,
	dataDir: string,
	conversation: string,
	stillAllowed: () => void,
): Promise<PromptFile> {
	stillAllowed();
	const name = importName(phoneUploadName(req, ["conversation", "name"]));
	const dir = join(dataDir, FOLDER, conversation);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const tmp = join(dir, `.${crypto.randomUUID()}.tmp`);
	try {
		// before its bytes are taken; one that has the name of a file here may be that file
		const before = waiting(dir);
		if (
			before.length >= PROMPT_FILES_WAITING_MAX &&
			!before.some((file) => file.name === name)
		)
			throw full();
		const hashed = await receiveUpload(req.body, tmp, stillAllowed);
		const { kind } = await readUpload(tmp, name, hashed, dataDir, stillAllowed);
		// others may have come in meanwhile; from here to the end nothing waits, so no two take the same place
		const here = waiting(dir);
		// the same file sent again, by a phone that lost the answer, is the one that is here
		const known = here.find(
			(file) => file.sha256 === hashed.sha256 && file.name === name,
		);
		if (known) return known;
		if (here.length >= PROMPT_FILES_WAITING_MAX) throw full();
		const file: PromptFile = {
			id: newId("asset"),
			name,
			kind,
			sha256: hashed.sha256,
			received_at: new Date().toISOString(),
		};
		renameSync(tmp, join(dir, file.id));
		atomicWriteFile(
			join(dir, `${file.id}.json`),
			`${JSON.stringify(file)}\n`,
			0o600,
		);
		return file;
	} finally {
		rmSync(tmp, { force: true });
	}
}

/**
 * Puts the files a conversation has waiting into the project it made, as one entry of its history. `asked` is what the
 * person wrote there: a file no request names was taken out before it was sent, and does not go in. The name of one that
 * cannot go in, or does not wait any more, is in `failed`. What is here and did not go in stays until its seven days are
 * over. The project is there by now, so nothing that goes wrong with its files is thrown.
 */
export async function movePromptFiles(
	ctx: {
		readonly dataDir: string;
		readonly assetWorkspace?: AssetWorkspace | undefined;
	},
	project: Project,
	conversation: string,
	asked: string,
): Promise<{ moved: PromptFile[]; failed: string[] }> {
	const dir = join(ctx.dataDir, FOLDER, conversation);
	const into = join(project.dir, IMPORT_DIR);
	const assets: NewAsset[] = [];
	// by its asset: a request that was sent again names the same ones
	const named = new Map(
		splitRequest(asked).files.map((file) => [file.asset_id, file.name]),
	);
	const files = waiting(dir).filter((file) => named.has(file.id));
	for (const { id } of files) named.delete(id);
	// what is left has no file here
	const failed = [...named.values()];
	let moved: PromptFile[] = [];
	for (const file of files) {
		const tmp = join(into, `.import.${process.pid}.${crypto.randomUUID()}.tmp`);
		try {
			mkdirSync(into, { recursive: true });
			// a copy, not a move: the project may be on another disk, and until it holds the file this one is the only one
			await copyFile(join(dir, file.id), tmp, constants.COPYFILE_FICLONE);
			const hashed = await hashFile(tmp);
			if (hashed.sha256 !== file.sha256)
				throw new Error("the file is not the one that came");
			const { media, kind } = await readUpload(
				tmp,
				file.name,
				hashed,
				ctx.dataDir,
				() => {},
			);
			const { rel } = await placeImported(
				project.dir,
				file.name,
				tmp,
				hashed,
				ctx.assetWorkspace,
			);
			assets.push({
				...uploadedAsset(file.name, kind, rel, media),
				id: file.id,
			});
			moved.push(file);
		} catch (error) {
			console.error("a file of the request could not go into its project", {
				project: project.id,
				error: safeDiagnostic(error),
			});
			failed.push(file.name);
		} finally {
			rmSync(tmp, { force: true });
		}
	}
	if (assets.length > 0) {
		const refused = addAssets(project, assets);
		if (refused !== undefined) {
			console.error("the files of the request were refused by their project", {
				project: project.id,
				error: refused,
			});
			failed.push(...moved.map((file) => file.name));
			moved = [];
		}
	}
	try {
		for (const file of moved) forget(dir, file.id);
		dropEmpty(dir);
	} catch (error) {
		// they are in the project: these go with what is old
		console.error("files that went into their project could not be deleted", {
			error: safeDiagnostic(error),
		});
	}
	return { moved, failed };
}

type NewAsset = ReturnType<typeof uploadedAsset> & { id: string };
/** Why the project does not have them, or undefined when it has. */
function addAssets(project: Project, assets: readonly NewAsset[]) {
	try {
		const added = project.apply({
			commands: assets.map((params) => ({ type: "asset.add", params })),
			actor: "human",
			label: "AI 작업실 첨부 가져오기",
		});
		return added.ok ? undefined : added.errors.map((e) => e.code).join(", ");
	} catch (error) {
		return safeDiagnostic(error);
	}
}

function dropEmpty(dir: string): void {
	if (existsSync(dir) && list(dir).length === 0) rmdirSync(dir);
}

/**
 * Deletes what has waited more than seven days, and what an upload that was cut off left behind. Only files that lie here
 * themselves: a link leads to something that is not this folder's. One conversation that cannot be cleaned does not keep
 * the others.
 */
export function dropOldPromptFiles(dataDir: string, now = Date.now()): void {
	const root = join(dataDir, FOLDER);
	for (const conversation of list(root)) {
		const dir = join(root, conversation);
		try {
			if (!lstatSync(dir).isDirectory()) continue;
			const came = new Map(
				waiting(dir).map((file) => [file.id, Date.parse(file.received_at)]),
			);
			for (const entry of list(dir)) {
				const file = lstatSync(join(dir, entry));
				if (!file.isFile()) continue;
				const since = came.get(entry.replace(/\.json$/, "")) ?? file.mtimeMs;
				if (now - since > KEEP_MS) rmSync(join(dir, entry), { force: true });
			}
			dropEmpty(dir);
		} catch (error) {
			console.error("old files of a request could not be deleted", {
				error: safeDiagnostic(error),
			});
		}
	}
}

// Select the whole export set together, including a sound file and cover when requested.
import { readFileSync, type Stats } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { coverFileOf } from "@fishcut/core/protocol/export-settings";
import { EXPORT_RECORDS } from "@fishcut/core/protocol/output-folder";
import { defaultNames, numberedNames } from "./default-name.ts";
import {
	existingFile,
	publishFiles,
	sameFile,
	sameOutput,
} from "./publish-files.ts";

export interface RenderNames {
	project: string;
	stem: string;
	revision: number | null;
	hash: string;
	folder: string;
	ext: string;
	audioExt: string | null;
	coverDir: string | null;
}

export function renderPaths(names: RenderNames, leaf: string): string[] {
	const main = join(names.folder, leaf);
	return [
		main,
		...(names.audioExt
			? [main.slice(0, -names.ext.length) + names.audioExt]
			: []),
		...(names.coverDir ? [join(names.coverDir, coverFileOf(leaf))] : []),
	];
}

interface RenderOwner {
	hash: string;
	bytes: number;
	created: number;
	identity?: string;
}

/** Detect replaced files even when an unrelated replacement has the same length and millisecond timestamp. */
export function renderIdentity(stat: Stats): string {
	return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.birthtimeMs].join(
		"/",
	);
}

function exportOwners(project: string): Map<string, RenderOwner> {
	const owners = new Map<string, RenderOwner>();
	let records: string;
	try {
		records = readFileSync(join(project, EXPORT_RECORDS), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return owners;
	}
	for (const line of records.split("\n")) {
		if (!line) continue;
		let row: Record<string, unknown> | null;
		try {
			row = JSON.parse(line);
		} catch {
			continue;
		}
		if (!row) continue;
		const created =
			typeof row.created_at === "string" ? Date.parse(row.created_at) : NaN;
		const identities = row.output_identities as
			| Record<string, unknown>
			| undefined;
		for (const [role, path, bytes] of [
			["primary", row.path, row.bytes],
			["audio", row.audio_path, row.audio_bytes],
			["cover", row.cover_path, row.cover_bytes],
		] as const) {
			if (typeof path !== "string") continue;
			const target = resolve(project, path);
			// Only the most recent record for a path can identify it, including one that lacks proof.
			owners.delete(target);
			if (
				typeof row.document_hash !== "string" ||
				!Number.isFinite(created) ||
				typeof bytes !== "number" ||
				!Number.isSafeInteger(bytes) ||
				bytes < 0
			)
				continue;
			const identity = identities?.[role];
			owners.set(target, {
				hash: row.document_hash,
				created,
				bytes,
				...(typeof identity === "string" ? { identity } : {}),
			});
		}
	}
	return owners;
}

/** With completed temporary files, claim the candidate and retry a collision without re-encoding. */
export function selectRenderOutput(
	names: RenderNames,
	staged?: readonly string[],
): { name: string; identities: string[] } {
	const candidates =
		names.revision === null
			? numberedNames(names.stem, names.ext)
			: defaultNames(names.stem, names.revision, names.ext, names.hash);
	const owners = exportOwners(names.project);
	const completed = staged?.map((path) => ({
		path,
		identity: existingFile(path),
	}));
	for (const leaf of candidates) {
		const paths = renderPaths(names, leaf);
		for (;;) {
			const files = paths.map((target, i) => ({
				target,
				previous: existingFile(target),
				staged: staged?.[i] ?? "",
			}));
			const foreign = files.some(({ target, previous, staged: source }) => {
				if (!previous) return false;
				const owner = owners.get(target);
				return (
					!previous.isFile() ||
					owner?.hash !== names.hash ||
					previous.size !== owner.bytes ||
					Math.floor(previous.mtimeMs) > owner.created ||
					(owner.identity !== undefined &&
						renderIdentity(previous) !== owner.identity) ||
					(staged !== undefined && !sameOutput(source, target, previous))
				);
			});
			if (foreign) break;
			if (!staged) return { name: leaf, identities: [] };
			const identities = publishFiles(files);
			if (identities)
				return { name: leaf, identities: identities.map(renderIdentity) };
			// A claimant might edit a freshly linked sibling in place before another sibling
			// collides. Such a write also changed the private staged inode: it cannot be retried.
			if (completed?.some((f) => !sameFile(f.identity, existingFile(f.path))))
				throw new Error("rendered bytes changed during publication");
		}
	}
	throw new Error("no export name available");
}

/** Adjacent to the destination, with an extension ffmpeg can use. The job removes these after publication. */
export function stagingFile(target: string, id: string): string {
	return join(
		dirname(target),
		`.fishcut-${id}-${crypto.randomUUID()}${extname(target)}`,
	);
}

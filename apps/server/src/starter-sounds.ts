// 기본 소리 묶음 (glossary, #1225) on the daemon: the one-time question, its answer, and the job that fetches the pinned
// CC0 sounds (packages/core/library/starter-sounds.ts) into 내 라이브러리 (user-library.ts).
//
//   GET  /api/library/starter              -> {answer: "installed"|"declined"|null, total, installed, sfx, bgm}
//   POST /api/library/starter {answer: "declined"}   -> the same, after saving the answer (the question is not asked again)
//   job  library.install_starter {}        -> fetch every pin not yet here (starter-sounds-work.ts), then list them
//
// The job belongs to the project that asked (the queue runs project jobs), but it never changes a document: its
// files go to the daemon data folder and its rows to 내 라이브러리's index, written here in the daemon so two runs
// never write the index at once. A pin whose bytes do not hash to its sha256 is not kept.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Json, SourceRecord } from "@fishcut/core/kernel";
import {
	readStarterSounds,
	STARTER_SOUNDS,
	type StarterSound,
} from "@fishcut/core/library/starter-sounds";
import { badParams } from "./errors.ts";
import { only } from "./job-params.ts";
import type { JobType } from "./jobs.ts";
import {
	readStarterAnswer,
	readUserLibrary,
	type UserLibraryRow,
	userLibraryRoot,
	writeStarterAnswer,
	writeUserLibraryRows,
} from "./user-library.ts";

/** Tests only: a pinned list file to use instead of the repository's (its pins hash to the fake server's bytes). */
export const STARTER_LIST_ENV = "FISHCUT_STARTER_SOUNDS";

export function starterSounds(
	env: NodeJS.ProcessEnv = process.env,
): readonly StarterSound[] {
	const file = env[STARTER_LIST_ENV];
	return file
		? readStarterSounds(JSON.parse(readFileSync(file, "utf8")))
		: STARTER_SOUNDS;
}

/** One pin as the worker hands it back: where it landed (relative to the library root) and what it is. */
export interface InstalledStarter {
	readonly id: string;
	readonly path: string;
	readonly sha256: string;
	readonly duration_us: number;
	readonly record: SourceRecord;
}

/** The 내 라이브러리 rows of the pins a worker brought; one whose bytes are not the pinned ones gets none. */
export function starterRows(
	pins: readonly StarterSound[],
	installed: readonly InstalledStarter[],
): UserLibraryRow[] {
	const byId = new Map(pins.map((p) => [p.id, p]));
	return installed.flatMap((one) => {
		const pin = byId.get(one.id);
		if (!pin || one.sha256 !== pin.sha256) return [];
		return [
			{
				id: pin.id,
				kind: pin.kind,
				name: pin.title,
				path: one.path,
				artist: pin.author,
				duration: one.duration_us / 1e6,
				use_for: pin.use_for,
				tier: "",
				license: pin.license_id,
				sha256: pin.sha256,
				record: one.record,
			},
		];
	});
}

/** Pins whose row is in 내 라이브러리 with the pinned bytes on disk. */
function installedIds(
	dataDir: string,
	pins: readonly StarterSound[],
): Set<string> {
	const rows = new Map(readUserLibrary(dataDir).map((r) => [r.id, r]));
	const root = userLibraryRoot(dataDir);
	const out = new Set<string>();
	for (const pin of pins) {
		const row = rows.get(pin.id);
		if (row && row.sha256 === pin.sha256 && existsSync(join(root, row.path)))
			out.add(pin.id);
	}
	return out;
}

export function starterStatus(dataDir: string): { [key: string]: Json } {
	const pins = starterSounds();
	return {
		answer: readStarterAnswer(dataDir),
		total: pins.length,
		installed: installedIds(dataDir, pins).size,
		sfx: pins.filter((p) => p.kind === "sfx").length,
		bgm: pins.filter((p) => p.kind === "bgm").length,
	};
}

export function starterRoute(
	method: string,
	parts: readonly string[],
	body: () => Promise<{ readonly [key: string]: Json }>,
	dataDir: string,
): Promise<{ [key: string]: Json }> | undefined {
	if (parts[0] !== "api" || parts[1] !== "library" || parts[2] !== "starter")
		return undefined;
	if (parts.length !== 3) return undefined;
	if (method === "GET") return Promise.resolve(starterStatus(dataDir));
	if (method !== "POST") return undefined;
	return body().then((b) => {
		if (b.answer !== "declined")
			throw badParams(
				'answer is "declined"; to take the sounds run the job library.install_starter',
			);
		writeStarterAnswer(dataDir, "declined");
		return starterStatus(dataDir);
	});
}

export function starterJobTypes(dataDir: string): JobType[] {
	return [
		{
			type: "library.install_starter",
			description:
				"Fetch 기본 소리 묶음, the pinned CC0 sounds of packages/core/library/audio/starter.json, into 내 라이브러리 in the daemon data folder (each kept only when its sha256 matches); the document does not change (params: none)",
			prepare(_project, params) {
				only(params, []);
				const pins = starterSounds();
				const have = installedIds(dataDir, pins);
				return {
					worker: {
						pins: pins.filter((p) => !have.has(p.id)) as unknown as Json[],
						library_root: userLibraryRoot(dataDir),
					},
					requiresOpenProject: false,
					finish(_target, raw) {
						const got = raw as unknown as {
							installed: InstalledStarter[];
							failed: { id: string; error: string }[];
						};
						const rows = starterRows(pins, got.installed);
						if (rows.length) writeUserLibraryRows(dataDir, rows);
						const installed = installedIds(dataDir, pins).size;
						if (installed === 0 && got.failed.length > 0)
							throw new Error(
								`fetch_failed: none of the ${pins.length} sounds came (${got.failed[0]?.error ?? ""})`,
							);
						if (installed > 0) writeStarterAnswer(dataDir, "installed");
						return {
							added: rows.length,
							installed,
							total: pins.length,
							failed: got.failed as unknown as Json,
						};
					},
				};
			},
		},
	];
}

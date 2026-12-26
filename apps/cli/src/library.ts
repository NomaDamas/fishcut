// `fishcut library install|link|check` (#2265, packages/core/addons/audio-pack.ts): the shared audio pack in the data
// folder's audio-pack addon (docs/glossary.md 애드온). Local: no daemon is started or asked. The same command in
// fishcut.app and a checkout (./fishcut sends these three here); `library pack` and `library usage` are repository tools
// of a checkout (scripts/tools/fishcut_tools.py). `addons install audio-pack` runs `library install`.
import { relative, resolve } from "node:path";
import {
	AudioPackError,
	type CheckResult,
	checkPack,
	indexedAudio,
	installPack,
	linkPack,
	oldCheckoutAudio,
} from "@fishcut/core/addons/audio-pack";
import { DATA_DIR_ENV } from "@fishcut/core/data-folder";
import { LIBRARY_AUDIO } from "@fishcut/core/library";
import { PROGRAM_ROOT, programBuild } from "@fishcut/core/program-root";
import { CLI, failure } from "./client.ts";

interface LibraryIo {
	out(text: string): void;
	err(text: string): void;
}

export interface LibraryValues {
	readonly json?: boolean;
	readonly "data-dir"?: string;
	readonly archive?: string;
}

/** `library pack` and `library usage`: the checkout's Python tools, which this CLI does not run. */
const REPOSITORY_SUBCOMMANDS = new Set(["pack", "usage"]);

/** The check's summary line and up to ten problems (`library check`, and after `library install`). */
function checkLines(r: CheckResult): string[] {
	const found = Object.entries(r.places)
		.map(([where, n]) => `${n} in ${where}`)
		.join(", ");
	return [
		`${r.verified}/${r.total} audio files verified (SHA-256)${found ? `: ${found}` : `; the data folder's audio pack is ${r.dir}`}`,
		...r.errors.slice(0, 10).map((e) => `  ${e}`),
	];
}

/** Sound folders a checkout still has next to its index from before the data folder. */
function oldAudioNote(audioDir: string): string[] {
	const old = oldCheckoutAudio(audioDir);
	return old.length
		? [
				`note: this program folder still has ${old.map((p) => relative(PROGRAM_ROOT, p)).join(", ")} from before the data folder; the daemon reads the data folder's audio first, and you may remove them`,
			]
		: [];
}

/** The ways to put the pack in place without the release, for a failed download. */
const withoutRelease = () =>
	`Without the release: link a folder that has the pack's sfx/ and bgm/ (\`${CLI} library link <folder>\`) or install a copy of the release archive (\`${CLI} library install --archive <file>\`)`;

export async function runLibrary(
	args: readonly string[],
	values: LibraryValues,
	io: LibraryIo,
	audioDir: string = LIBRARY_AUDIO,
): Promise<number> {
	const env: NodeJS.ProcessEnv = values["data-dir"]
		? { ...process.env, [DATA_DIR_ENV]: resolve(values["data-dir"]) }
		: process.env;
	const sub = args[0];
	if (sub && REPOSITORY_SUBCOMMANDS.has(sub))
		throw failure(
			"usage",
			`library ${sub} is a repository tool: run it in a checkout with ./fishcut library ${sub} (scripts/tools/fishcut_tools.py); ${CLI} has library install, link and check`,
		);
	if (sub === "install") {
		let installed: Awaited<ReturnType<typeof installPack>>;
		try {
			installed = await installPack({
				audioDir,
				env,
				...(values.archive ? { archive: values.archive } : {}),
			});
		} catch (error) {
			if (!(error instanceof AudioPackError)) throw error;
			throw failure(
				"addon_install_failed",
				error.download
					? `${error.message}. ${withoutRelease()}`
					: error.message,
				{ retryable: error.download },
			);
		}
		const check = await checkPack({ audioDir, env });
		if (values.json)
			io.out(
				JSON.stringify({ ok: true, id: "audio-pack", ...installed, ...check }),
			);
		else
			io.out(
				[
					installed.source === "present"
						? `the shared audio pack is already in ${installed.dir}`
						: `installed the shared audio pack in ${installed.dir} (from ${installed.source === "archive" ? values.archive : installed.source === "checkout" ? "this checkout's own verified files" : "the release"})`,
					...oldAudioNote(audioDir),
					...checkLines(check),
				].join("\n"),
			);
		return check.errors.length ? 1 : 0;
	}
	if (sub === "link") {
		const folder = args[1];
		if (!folder)
			throw failure(
				"usage",
				"library link needs a folder (with sfx/ and bgm/)",
			);
		let linked: ReturnType<typeof linkPack>;
		try {
			linked = linkPack({
				audioDir,
				folder,
				env,
				packed: programBuild() !== undefined,
			});
		} catch (error) {
			if (!(error instanceof AudioPackError)) throw error;
			throw failure("addon_link_failed", error.message);
		}
		const present = indexedAudio(audioDir, env) ?? { total: 0, missing: [] };
		if (values.json)
			io.out(
				JSON.stringify({
					ok: true,
					id: "audio-pack",
					...linked,
					total: present.total,
					missing: present.missing,
				}),
			);
		else
			io.out(
				[
					...linked.links.map(
						(l) =>
							`  ${l.link} -> ${l.to}${l.already ? " (already linked)" : ""}`,
					),
					...(linked.dir === audioDir ? [] : oldAudioNote(audioDir)),
					`${present.total - present.missing.length}/${present.total} indexed audio files present`,
					...present.missing
						.slice(0, 10)
						.map((p) => `  missing packages/core/library/${p}`),
				].join("\n"),
			);
		return present.missing.length ? 1 : 0;
	}
	if (sub === "check") {
		let check: CheckResult;
		try {
			check = await checkPack({ audioDir, env });
		} catch (error) {
			if (!(error instanceof AudioPackError)) throw error;
			throw failure("addon_check_failed", error.message);
		}
		io.out(
			values.json
				? JSON.stringify({ ok: true, id: "audio-pack", ...check })
				: checkLines(check).join("\n"),
		);
		return check.errors.length ? 1 : 0;
	}
	throw failure(
		"usage",
		`library takes install [--archive F], link <folder> or check${sub ? ` (not "${sub}")` : ""}`,
		{ next: ["--help"] },
	);
}

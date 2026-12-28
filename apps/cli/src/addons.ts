// `fishcut addons` (packages/core/addons/README.md, docs/glossary.md 애드온): what this data folder has installed outside
// the program folder, and `addons install hyperframes|audio-pack`. Local: no daemon is started or asked, so the app's
// CLI can install before its first HyperFrames render. The audio pack's install is `library install` (library.ts); the
// commands this names are spelled with the name the CLI was run by (#2248), so they run where they are read.
import { resolve } from "node:path";
import {
	ADDON_IDS,
	type AddonId,
	addonInstallArgs,
	addonInstallCommand,
	addonsDir,
	audioPackDir,
	audioPackMissing,
} from "@fishcut/core/addons";
import { DATA_DIR_ENV } from "@fishcut/core/data-folder";
import { LIBRARY_AUDIO } from "@fishcut/core/library";
import {
	HyperFramesInstallError,
	hyperframesAddonDir,
	hyperframesInstall,
	hyperframesMissing,
	installHyperFrames,
} from "@fishcut/core/providers";
import { CLI, cliCommand, failure } from "./client.ts";
import { type LibraryValues, runLibrary } from "./library.ts";

interface AddonsIo {
	out(text: string): void;
	err(text: string): void;
}

export interface AddonStatus {
	readonly id: AddonId;
	readonly installed: boolean;
	/** Where it is (installed) or would be installed; null when this program folder has no pin for it. */
	readonly dir: string | null;
	/** Why it is not usable, ending with the install command. */
	readonly reason?: string;
	readonly install: string;
}

/** Every addon of this program folder and whether the data folder in `env` has it. */
export function addonStatuses(
	env: NodeJS.ProcessEnv = process.env,
): AddonStatus[] {
	return ADDON_IDS.map((id): AddonStatus => {
		const install = cliCommand(addonInstallArgs(id)).next_command;
		if (id === "hyperframes") {
			const found = hyperframesInstall(
				undefined,
				["bin", "gsap"],
				undefined,
				env,
			);
			// the provider's reason names the terminal command (`fishcut ...`); this CLI names itself
			const reason = found
				? null
				: hyperframesMissing(
						undefined,
						["bin", "gsap"],
						undefined,
						env,
					)?.replace(addonInstallCommand(id), install);
			return {
				id,
				installed: !!found,
				dir: found?.dir ?? hyperframesAddonDir(undefined, env) ?? null,
				...(reason ? { reason } : {}),
				install,
			};
		}
		const reason = audioPackMissing(LIBRARY_AUDIO, env, CLI);
		return {
			id,
			installed: reason === null,
			dir: audioPackDir(LIBRARY_AUDIO, env) ?? null,
			...(reason ? { reason } : {}),
			install,
		};
	});
}

export async function runAddons(
	args: readonly string[],
	values: LibraryValues,
	io: AddonsIo,
): Promise<number> {
	const env: NodeJS.ProcessEnv = values["data-dir"]
		? { ...process.env, [DATA_DIR_ENV]: resolve(values["data-dir"]) }
		: process.env;
	const sub = args[0] ?? "list";
	if (sub === "list") {
		const addons = addonStatuses(env);
		io.out(
			values.json
				? JSON.stringify({ ok: true, addons_dir: addonsDir(env), addons })
				: [
						`addons ${addonsDir(env)}`,
						...addons.map((a) =>
							a.installed
								? `${a.id.padEnd(12)} installed  ${a.dir}`
								: `${a.id.padEnd(12)} missing    ${a.reason}`,
						),
					].join("\n"),
		);
		return 0;
	}
	if (sub !== "install")
		throw failure("usage", `addons: unknown subcommand "${sub}"`, {
			next: ["addons"],
		});
	const id = args[1];
	if (id === "audio-pack") return await runLibrary(["install"], values, io);
	if (id !== "hyperframes")
		throw failure(
			"usage",
			`addons install takes one of: ${ADDON_IDS.join(", ")}${id ? ` (not "${id}")` : ""}`,
			{ next: ["addons", "install", "hyperframes"] },
		);
	if (!values.json)
		io.err(
			`installing the pinned HyperFrames into ${hyperframesAddonDir(undefined, env) ?? addonsDir(env)} (bun install --frozen-lockfile; needs the network once)`,
		);
	try {
		const result = installHyperFrames({ env });
		io.out(
			values.json
				? JSON.stringify({ ok: true, id, ...result, log: undefined })
				: result.installed
					? `installed hyperframes in ${result.dir}`
					: `hyperframes is already installed in ${result.dir}`,
		);
		return 0;
	} catch (error) {
		if (error instanceof HyperFramesInstallError)
			throw failure("addon_install_failed", error.message, {
				retryable: true,
				next: ["addons", "install", "hyperframes"],
			});
		throw error;
	}
}

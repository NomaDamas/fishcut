// `skills install <folder | git URL> [--allow-renderer]`: the CLI finds the folder (cloning a URL into a temporary one) and the
// daemon, which owns the data folder, checks and copies it (POST /api/skills/install).
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemCause, withCause } from "@fishcut/core/protocol/failure";
import { type DaemonClient, failure } from "./client.ts";

/** Only these forms are cloned. `ext::` and plain `http://` stay out; a local folder is not a URL. */
const GIT_URL = /^(?:https:\/\/|ssh:\/\/|file:\/\/|git@[^:/\s]+:)/;
const CLONE_SECONDS = 120;

function clone(url: string, into: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const git = spawn(
			"git",
			[
				"-c",
				"core.hooksPath=/dev/null",
				"clone",
				"--depth",
				"1",
				"--quiet",
				"--",
				url,
				into,
			],
			{
				stdio: ["ignore", "ignore", "pipe"],
				env: {
					...process.env,
					GIT_TERMINAL_PROMPT: "0",
					GIT_ALLOW_PROTOCOL: "https:ssh:file",
				},
				timeout: CLONE_SECONDS * 1000,
			},
		);
		let error = "";
		git.stderr.on("data", (chunk) => {
			if (error.length < 2000) error += String(chunk);
		});
		git.on("error", (cause) => {
			reject(
				(cause as NodeJS.ErrnoException).code === "ENOENT"
					? failure(
							"git_missing",
							"git is not installed, so a Git URL cannot be cloned. Install git, or clone the repository yourself and pass its folder.",
							{ next: ["skills", "install"] },
						)
					: cause,
			);
		});
		git.on("close", (code) =>
			code === 0
				? resolve()
				: reject(
						failure(
							"git_clone_failed",
							`git clone failed (exit ${code}): ${error.trim() || "no output"}`,
						),
					),
		);
	});
}

export async function runSkillInstall(
	target: string,
	absolute: (input: string) => string,
	client: DaemonClient,
	allowRenderer = false,
) {
	let folder: string;
	let temporary: string | undefined;
	try {
		if (GIT_URL.test(target)) {
			temporary = mkdtempSync(join(tmpdir(), "fishcut-skill-"));
			folder = join(temporary, "repo");
			await clone(target, folder);
		} else {
			try {
				// The folder named on the command line may be a link; what is inside it may not.
				folder = realpathSync(absolute(target));
			} catch (error) {
				const why = systemCause(error);
				throw failure(
					"not_found",
					why === "ENOENT" || why === "ENOTDIR"
						? `Folder not found: ${target}`
						: withCause(`Folder cannot be read: ${target}`, error),
					{ next: ["skills", "install"] },
				);
			}
		}
		const installed = await client.requestOk("POST", "/api/skills/install", {
			folder,
			require_folder_name: temporary === undefined,
			...(allowRenderer ? { allow_renderer: true } : {}),
		});
		// Older daemons accept the install but do not understand the opt-in.
		if (allowRenderer && typeof installed.renderer_sha256 !== "string")
			throw failure(
				"renderer_unconfirmed",
				"The daemon installed the skill but did not confirm renderer approval. Check the running daemon version.",
				{ next: ["health"] },
			);
		return installed;
	} finally {
		if (temporary) rmSync(temporary, { recursive: true, force: true });
	}
}

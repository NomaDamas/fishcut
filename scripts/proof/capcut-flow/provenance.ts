// Evidence from the isolated capture session, not a label inferred from the caller's HEAD.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface CaptureBuild {
	git_sha: string;
	source_stamp: string;
	build_id: string;
	started_at: string;
}

export async function readCaptureBuild(socket: string): Promise<CaptureBuild> {
	const response = await fetch("http://localhost/health", {
		unix: socket,
		signal: AbortSignal.timeout(5000),
	});
	if (!response.ok) throw new Error(`capture health: HTTP ${response.status}`);
	const b = (await response.json()) as CaptureBuild;
	if (
		!/^[0-9a-f]{40}$/.test(b.git_sha) ||
		!b.source_stamp ||
		!b.build_id ||
		!b.started_at
	)
		throw new Error("capture health has no verifiable build identity");
	return {
		git_sha: b.git_sha,
		source_stamp: b.source_stamp,
		build_id: b.build_id,
		started_at: b.started_at,
	};
}

export function recordCaptureBuild(
	path: string,
	before: CaptureBuild,
	after: CaptureBuild,
	webSha: string,
): void {
	if (
		JSON.stringify(before) !== JSON.stringify(after) ||
		before.git_sha !== webSha
	)
		throw new Error(
			"capture build changed or differs from the isolated web build",
		);
	writeFileSync(
		`${path}.build.json`,
		`${JSON.stringify({ schema: 1, captured_at: new Date().toISOString(), sha256: createHash("sha256").update(readFileSync(path)).digest("hex"), build: before, web_git_sha: webSha }, null, 2)}\n`,
	);
}

/** Only committed runtime sources may be associated with a capture commit. */
export function committedRuntimeSha(root: string): string {
	const status = Bun.spawnSync(
		[
			"git",
			"status",
			"--porcelain",
			"--untracked-files=all",
			"--",
			"apps",
			"packages",
			"bun.lock",
		],
		{ cwd: root },
	);
	if (status.exitCode !== 0 || status.stdout.toString().trim())
		throw new Error(
			"capture requires committed runtime sources (apps, packages, bun.lock)",
		);
	const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root });
	const sha = head.stdout.toString().trim();
	if (head.exitCode !== 0 || !/^[0-9a-f]{40}$/.test(sha))
		throw new Error("capture requires a git commit");
	return sha;
}

export function captureEnvironment(
	temp: string,
	env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
	const child: NodeJS.ProcessEnv = {
		...env,
		FISHCUT_DATA_DIR: join(temp, "data"),
		FISHCUT_SOCKET: join(temp, "d.sock"),
		FISHCUT_PROJECTS_DIR: join(temp, "projects"),
		FISHCUT_OUTPUT_DIR: join(temp, "results"),
		FISHCUT_WEB_DIR: join(temp, "web"),
	};
	delete child.ELECTRON_RUN_AS_NODE;
	delete child.FISHCUT_BUILD_SHA;
	delete child.FISHCUT_BUILD_STAMP;
	return child;
}

/** Prepare only the session-owned folder; failed startup never leaves a half-built capture session. */
export function prepareCaptureRuntime(
	temp: string,
	build: () => void,
	verify: () => void,
): void {
	try {
		mkdirSync(join(temp, "data"));
		mkdirSync(join(temp, "projects"));
		build();
		verify();
	} catch (error) {
		rmSync(temp, { recursive: true, force: true });
		throw error;
	}
}

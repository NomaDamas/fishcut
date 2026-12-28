// The current CLI as a subprocess of a check, against the daemon the Proof runner started (FISHCUT_SOCKET and
// FISHCUT_DATA_DIR are in the environment). Always `--no-start --json`, so a missing daemon is an error and
// the answer is one JSON object.
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..");
export const CLI_MAIN = join(ROOT, "apps/cli/main.ts");

export interface CliAnswer {
	ok: boolean;
	json: unknown;
	/** stdout and stderr together, for messages. */
	text: string;
}

export async function cli(args: string[]): Promise<CliAnswer> {
	const proc = Bun.spawn(["bun", CLI_MAIN, "--no-start", ...args, "--json"], {
		cwd: ROOT,
		// read now, so a caller that sets FISHCUT_SOCKET at run time (a test) reaches that daemon
		env: { ...process.env },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	let json: unknown;
	try {
		json = JSON.parse(out);
	} catch {
		json = undefined;
	}
	return { ok: code === 0, json, text: `${out}${err}`.trim() };
}

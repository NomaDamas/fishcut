import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dir, "../../..");
export const PROOF_DIR = join(REPO_ROOT, "scripts/proof");
export const SAMPLE = join(PROOF_DIR, "fixtures/sample.mkv");
export const MAKE_SAMPLE = join(PROOF_DIR, "fixtures/make-sample.sh");

const made: string[] = [];

/** A fresh temp folder that `cleanTemps` removes. */
export function tempDir(prefix = "fishcutpt."): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	made.push(dir);
	return dir;
}

export function cleanTemps(): void {
	for (const dir of made.splice(0))
		rmSync(dir, { recursive: true, force: true });
}

export interface Ran {
	code: number;
	stdout: string;
	stderr: string;
}

export async function sh(
	cmd: string[],
	env: Record<string, string | undefined> = {},
): Promise<Ran> {
	const proc = Bun.spawn(cmd, {
		cwd: REPO_ROOT,
		env: { ...process.env, ...env },
		stdout: "pipe",
		stderr: "pipe",
		stdin: "ignore",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, stdout, stderr };
}

/** Writes files into a folder: { "ac-1.sh": "echo hi" } */
export function writeFiles(dir: string, files: Record<string, string>): void {
	mkdirSync(dir, { recursive: true });
	for (const [name, text] of Object.entries(files)) {
		writeFileSync(join(dir, name), text);
	}
}

export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

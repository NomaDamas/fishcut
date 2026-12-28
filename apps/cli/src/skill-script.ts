// Local CLI only. No daemon RPC or Pi tool should dispatch a skill program.
import { spawn } from "node:child_process";
import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	openSync,
	readSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
	installedSkillDirectory,
	readSkillFile,
} from "@fishcut/core/skill-file";
import { defaultEndpoint } from "./client.ts";
import { terminalLines } from "./terminal.ts";

const MiB = 1024 * 1024;
const usage =
	"fishcut skills run NAME PROGRAM.wasm --allow-run [--data-dir DIR] < input > output";
const invalid =
	"Expected a regular WASI module in the installed skill's scripts directory (max 8 MiB).";

function openModule(dataDir: string, skill: string, script: string) {
	readSkillFile(dataDir, skill);
	if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}\.wasm$/.test(script))
		throw new Error(invalid);
	const dir = join(installedSkillDirectory(dataDir, skill), "scripts");
	if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
		throw new Error(invalid);
	const path = join(dir, script);
	if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
		throw new Error(invalid);
	const fd = openSync(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * MiB)
			throw new Error(invalid);
		// Core Wasm binaries only. Never accept text, components or compiled native artifacts.
		const header = Buffer.alloc(8);
		if (
			readSync(fd, header, 0, 8, 0) !== 8 ||
			header.toString("hex") !== "0061736d01000000"
		)
			throw new Error(invalid);
		return fd;
	} catch (error) {
		closeSync(fd);
		throw error;
	}
}

export async function runSkillScript(
	dataDir: string,
	skill: string,
	script: string,
	input: Uint8Array,
): Promise<Buffer> {
	if (input.length > 16 * MiB) throw new Error("Skill input exceeds 16 MiB.");
	const fd = openModule(dataDir, skill, script);
	try {
		const runtime = Bun.which("wasmtime");
		if (!runtime)
			throw new Error(
				"Wasmtime is required for skills run. Install Wasmtime and retry.",
			);
		// Pass the checked descriptor, never a user-specified command or a path reopened by name.
		// No --dir, --env, --allow-precompiled, guest arguments, cache or terminal handles.
		const child = spawn(
			runtime,
			[
				"run",
				"-C",
				"cache=n,parallel-compilation=n",
				"-W",
				"fuel=100000000,max-memory-size=67108864,max-memories=1,max-table-elements=65536,max-tables=4,timeout=5s",
				"-S",
				"inherit-network=n,tcp=n,udp=n,allow-ip-name-lookup=n,inherit-env=n",
				"/dev/fd/3",
			],
			{ cwd: "/", env: {}, stdio: ["pipe", "pipe", "ignore", fd] },
		);
		const { stdin, stdout } = child;
		if (!stdin || !stdout) {
			child.kill("SIGKILL");
			throw new Error("Cannot connect Wasmtime pipes.");
		}
		return await new Promise<Buffer>((resolve, reject) => {
			const chunks: Buffer[] = [];
			let size = 0;
			let problem: string | undefined;
			const stop = (message: string) => {
				if (!problem) {
					problem = message;
					child.kill("SIGKILL");
				}
			};
			const timer = setTimeout(() => stop("Skill timed out."), 10000);
			stdout.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size > 64 * MiB) stop("Skill output exceeds 64 MiB.");
				else chunks.push(chunk);
			});
			stdout.on("error", () => stop("Cannot read skill output."));
			stdin.on("error", (error: NodeJS.ErrnoException) => {
				// A generator may exit without consuming all its input.
				if (error.code !== "EPIPE") stop("Cannot send skill input.");
			});
			child.once("error", () => {
				clearTimeout(timer);
				reject(new Error("Cannot start Wasmtime."));
			});
			child.once("close", (code) => {
				clearTimeout(timer);
				if (problem || code !== 0)
					reject(
						new Error(
							problem ??
								"Wasmtime failed. Check the module, runtime version and resource limits.",
						),
					);
				else resolve(Buffer.concat(chunks));
			});
			stdin.end(input);
		});
	} finally {
		closeSync(fd);
	}
}

async function readSkillInput() {
	if (process.stdin.isTTY) return Buffer.alloc(0);
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of Bun.stdin.stream()) {
		size += chunk.length;
		if (size > 16 * MiB) throw new Error("Skill input exceeds 16 MiB.");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

export async function skillScriptCommand(argv: string[]): Promise<number> {
	try {
		const { values, positionals } = parseArgs({
			args: argv,
			allowPositionals: true,
			options: {
				"allow-run": { type: "boolean" },
				"data-dir": { type: "string" },
			},
		});
		const [name, script] = positionals;
		if (!name || !script || positionals.length !== 2 || !values["allow-run"])
			throw new Error(usage);
		if (process.stdout.isTTY)
			throw new Error("Redirect skill output to a file or pipe.");
		const { dataDir } = defaultEndpoint({ dataDir: values["data-dir"] });
		const output = await runSkillScript(
			dataDir,
			name,
			script,
			await readSkillInput(),
		);
		await new Promise<void>((resolve, reject) =>
			process.stdout.write(output, (error) =>
				error ? reject(error) : resolve(),
			),
		);
		return 0;
	} catch (error) {
		console.error(
			terminalLines(error instanceof Error ? error.message : usage),
		);
		return 1;
	}
}

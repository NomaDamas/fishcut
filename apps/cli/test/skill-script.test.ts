import { afterAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSkillScript } from "../src/skill-script.ts";

const data = mkdtempSync(join(tmpdir(), "fc-wasi-"));
afterAll(() => rmSync(data, { recursive: true, force: true }));
const dir = join(data, "skills/example/scripts");
mkdirSync(dir, { recursive: true });
writeFileSync(
	join(dir, "../SKILL.md"),
	"---\nname: example\ndescription: Example\n---\n",
);
// A tiny WASI preview1 module. _start reads up to 32 bytes using fd_read into
// address 16 and writes that exact count back via fd_write. No toolchain needed.
const echo = Buffer.from(
	[
		"0061736d01000000010c0260047f7f7f7f017f600000",
		"02440216776173695f736e617073686f745f70726576696577310766645f726561640000",
		"16776173695f736e617073686f745f70726576696577310866645f77726974650000",
		"030201010503010001071302066d656d6f72790200065f73746172740002",
		"0a280126004100411036020041044120360200410041004101410410001a410141004101410810011a0b",
	].join(""),
	"hex",
);
writeFileSync(join(dir, "echo.wasm"), echo);
const run = (script: string, input = Buffer.alloc(0)) =>
	runSkillScript(data, "example", script, input);

test("skill programs require a direct regular file, core Wasm header and bounded input", async () => {
	symlinkSync(join(dir, "echo.wasm"), join(dir, "link.wasm"));
	writeFileSync(join(dir, "text.wasm"), "(module)");
	for (const script of [
		"link.wasm",
		"text.wasm",
		"../echo.wasm",
		"echo.sh",
		"--help.wasm",
	]) {
		await expect(run(script)).rejects.toThrow("regular WASI");
	}
	await expect(
		run("echo.wasm", Buffer.alloc(16 * 1024 * 1024 + 1)),
	).rejects.toThrow("16 MiB");
});

test.skipIf(!Bun.which("wasmtime"))(
	"Wasmtime returns binary stdout and terminates an infinite loop",
	async () => {
		const input = Buffer.from([0, 255, 1, 2, 3, 10]);
		expect(await run("echo.wasm", input)).toEqual(input);
		// (module (func (export "_start") (loop br 0)))
		writeFileSync(
			join(dir, "loop.wasm"),
			Buffer.from(
				"0061736d0100000001040160000003020100070a01065f737461727400000a0901070003400c000b0b",
				"hex",
			),
		);
		await expect(run("loop.wasm")).rejects.toThrow("Wasmtime failed");
	},
);

test("CLI dispatch requires explicit consent and keeps stdout binary", () => {
	const input = Buffer.from([0, 255, 1, 2, 3, 10]);
	const invoke = (args: string[]) =>
		Bun.spawnSync(
			[
				process.execPath,
				join(import.meta.dir, "../main.ts"),
				"skills",
				"run",
				"example",
				"echo.wasm",
				"--data-dir",
				data,
				...args,
			],
			{ stdin: input, stdout: "pipe", stderr: "pipe" },
		);
	const denied = invoke([]);
	expect(denied.exitCode).toBe(1);
	expect(denied.stderr.toString()).toContain("--allow-run");
	expect(denied.stdout.length).toBe(0);
	const result = invoke(["--allow-run"]);
	if (Bun.which("wasmtime")) {
		expect(result.stderr.toString()).toBe("");
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toEqual(input);
	} else {
		expect(result.exitCode).toBe(1);
		expect(result.stderr.toString()).toContain("Wasmtime is required");
	}
});

test("disabled skills cannot run even by direct name", async () => {
	const root = join(data, "disabled");
	mkdirSync(join(root, "skills/example/scripts"), { recursive: true });
	writeFileSync(
		join(root, "skills/example/SKILL.md"),
		"---\nname: example\ndescription: Demo\n---\n",
	);
	writeFileSync(join(root, "skills/example/scripts/echo.wasm"), echo);
	mkdirSync(join(root, ".disabled-skills/example"), { recursive: true });
	await expect(
		runSkillScript(root, "example", "echo.wasm", Buffer.alloc(0)),
	).rejects.toThrow("Skill file unavailable");
});

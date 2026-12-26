import { describe, expect, test } from "bun:test";
import { errorBody, nextCommand, shellQuote } from "./index.ts";

describe("protocol: next command hints", () => {
	test("shellQuote leaves safe words bare and single-quotes the rest", () => {
		expect(shellQuote("open")).toBe("open");
		expect(shellQuote("/tmp/a-b_c.d")).toBe("/tmp/a-b_c.d");
		expect(shellQuote("")).toBe("''");
		expect(shellQuote("a b")).toBe("'a b'");
		expect(shellQuote("it's")).toBe(`'it'\\''s'`);
		expect(shellQuote("$(rm -rf ~)")).toBe("'$(rm -rf ~)'");
		expect(shellQuote("`x`;\n")).toBe("'`x`;\n'");
	});

	// b9abaff02: the printable next command and its argv must describe the same ordinary project path.
	test("generated folder names round-trip both forms of recovery hints", () => {
		for (const parent of ["Movies", "영상 폴더", "client's review"]) {
			for (const leaf of ["첫 초안", "cut 03", "Aiden's cut"]) {
				const path = `/tmp/${parent}/${leaf}`;
				const hint = nextCommand(["create", path]);
				expect(hint.next_argv?.slice(-2)).toEqual(["create", path]);
				const args = (hint.next_command ?? "").slice(
					"bun apps/cli/main.ts ".length,
				);
				const printed = Bun.spawnSync([
					"/bin/sh",
					"-c",
					`printf '%s\n' ${args}`,
				]);
				expect(printed.exitCode).toBe(0);
				expect(printed.stdout.toString()).toBe(`create\n${path}\n`);
			}
		}
	});
	test("the shell form round-trips through sh to the same argv", () => {
		const path = `/tmp/it's a $(touch nope) \`x\` "q" \\ end`;
		const { next_command, next_argv } = nextCommand(["create", path]);
		expect(next_argv).toEqual(["bun", "apps/cli/main.ts", "create", path]);
		const echoed = Bun.spawnSync([
			"/bin/sh",
			"-c",
			`printf '%s\\n' ${(next_command ?? "").split(" ").slice(2).join(" ")}`,
		]).stdout.toString();
		expect(echoed).toBe(`create\n${path}\n`);
	});

	test("errorBody without a next command has both hints null", () => {
		expect(errorBody("x", "m")).toEqual({
			code: "x",
			message: "m",
			retryable: false,
			next_command: null,
			next_argv: null,
		});
	});
});

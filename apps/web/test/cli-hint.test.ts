// How the page names a command (#2351): from the daemon's `cli`, never from a name of its own.
import { describe, expect, test } from "bun:test";
import {
	cliCommand,
	cliMenuNote,
	parseDaemonCli,
	UNNAMED_CLI,
} from "../src/shared/lib/cli-hint.ts";

describe("cli hints", () => {
	test("a checkout's daemon names ./fishcut and has no menu note", () => {
		const cli = parseDaemonCli({ name: "./fishcut", menu: null });
		expect(cliCommand(cli, "keys remove X")).toBe("./fishcut keys remove X");
		expect(cliMenuNote(cli)).toBeNull();
	});

	test("fishcut.app's daemon names fishcut and where its terminal command comes from", () => {
		const cli = parseDaemonCli({ name: "fishcut", menu: "터미널 명령 설치…" });
		expect(cliCommand(cli, "publish connect youtube")).toBe(
			"fishcut publish connect youtube",
		);
		expect(cliMenuNote(cli)).toBe(
			"터미널 명령이 없으면 앱 메뉴 「터미널 명령 설치…」로 먼저 만드세요.",
		);
	});

	test("an older daemon (no cli) or a wrong one: the unnamed form, no menu note", () => {
		for (const value of [undefined, null, 7, {}, { name: "" }, { name: 3 }]) {
			const cli = parseDaemonCli(value);
			expect(cli).toBeNull();
			expect(cliCommand(cli, "stop")).toBe(`${UNNAMED_CLI} stop`);
			expect(cliMenuNote(cli)).toBeNull();
		}
		expect(parseDaemonCli({ name: "fishcut", menu: 3 })).toEqual({
			name: "fishcut",
			menu: null,
		});
	});
});

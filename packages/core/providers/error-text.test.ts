import { describe, expect, test } from "bun:test";
import { safeExternalTail, safeExternalText } from "./error-text.ts";

describe("safe external error text", () => {
	test("redacts credentials, paths, ansi escapes and newlines", () => {
		const value =
			"\u001b[31mAuthorization: Bearer secret-value\u001b[0m\n/tmp/fishcut/project/file.json";
		expect(safeExternalText(value)).toBe("Authorization: <redacted> <path>");
	});

	test("a path beside a secret does not leave the end of the secret", () => {
		const said = safeExternalText(
			'open /tmp/a.json,"botToken":"HEADaaa TAILccc" failed',
		);
		expect(said).not.toContain("HEADaaa");
		expect(said).not.toContain("TAILccc");
	});

	test("keeps only a bounded diagnostic tail", () => {
		expect(safeExternalTail("one\ntwo\nthree\nfour", 2, 20)).toBe(
			"three | four",
		);
	});
});

test("an error does not name the account it belongs to (#2224)", () => {
	const said = safeExternalText(
		"401 for someone.else@example.com in organization org-AbCdEf0123456789 (user_0123456789abcdef): logo@2x.png, user_settings",
	);
	expect(said).toBe(
		"401 for <account> in organization <account> (<account>): logo@2x.png, user_settings",
	);
});

describe("what is replaced first does not break a secret apart (#2224)", () => {
	// every value is made up
	for (const text of [
		// put together here, so that no whole key-shaped string stands in the file (./fishcut check)
		`key ${["sk", "proj", "HEADaaa1111", "org_MIDDLEbbb2222", "TAILccc3333"].join("-")} refused`,
		`token ${["sk", "HEADaaa1111", "user", "MIDDLEbbb2222"].join("-")} refused for a@example.com`,
		"https://user:HEADaaa%40MIDDLEbbb!TAILccc@h.example.com/a",
		"https://HEADaaa.MIDDLEbbb@h.example.com/a",
		"https://HEADaaa+MIDDLEbbb:x-oauth-basic@h.example.com/a",
		"password: 'HEADaaa MIDDLEbbb TAILccc' refused",
		'"clientSecret":"HEADaaa@MIDDLEbbb.test /tmp/TAILccc"',
		"Authorization: Bearer HEADaaa@MIDDLEbbb.test|TAILccc",
		'open /tmp/a.json?"token":"HEADaaa TAILccc"',
	])
		test(text.slice(0, 60), () => {
			const said = safeExternalText(text);
			for (const part of ["HEADaaa", "MIDDLEbbb", "TAILccc"])
				expect(said).not.toContain(part);
		});

	test("the last lines of a longer text keep no end of a secret that began above them", () => {
		const said = safeExternalTail(
			'a\n"password":"HEADaaa\nMIDDLEbbb\nTAILccc" refused\nexit 1',
			2,
		);
		for (const part of ["HEADaaa", "MIDDLEbbb", "TAILccc"])
			expect(said).not.toContain(part);
		expect(said).toContain("exit 1");
	});

	test("an id inside a longer word is not an account", () => {
		expect(safeExternalText("file my-project-0123456789abcd.mp4")).toBe(
			"file my-project-0123456789abcd.mp4",
		);
	});
});

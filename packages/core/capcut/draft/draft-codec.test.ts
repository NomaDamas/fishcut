// Lossless JSON and the draft folder codec on synthetic drafts (all values plainly fake). See README.md.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codecFor } from "../codecs/registry.ts";
import {
	canonicalJson,
	JsonParseError,
	parseJson,
	serializeJson,
	toJs,
	unsafeNumbers,
} from "../json-lossless.ts";
import {
	DraftReadError,
	DraftWriteRefused,
	readDraftFolder,
	replaceTimeline,
	writeDraftFolder,
} from "./draft-folder.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-codec-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const same = (text: string) => serializeJson(parseJson(text));

describe("lossless json", () => {
	const cases: Record<string, string> = {
		compact: '{"a":1,"b":[1,2,3],"c":{"d":null}}',
		"number spellings":
			'{"a":1.0,"b":1,"c":-0,"d":-0.0,"e":1e5,"f":1E+5,"g":1.50e-3,"h":0.10}',
		"unicode and escapes":
			'{"k":"\\u00e9 \\ud83d\\ude00 \\/ \\" \\\\ \\n \\t","raw":"é 안녕 😀","z":"\\u0000"}',
		"big ints": '{"a":9007199254740993,"b":-12345678901234567890}',
		"key order and duplicates": '{"b":1,"a":2,"b":3}',
		indented:
			'{\n    "a": 1,\n    "b": [\n        1,\n        2\n    ],\n    "c": {}\n}\n',
		"empty containers with space": '{"a": { } ,"b": [ ] }\r\n',
		"leading and trailing space": "  \t[1 , 2 ,\n3]  \n\n",
		"scalar root": '"just a string"',
		"deep nesting": `${"[".repeat(100)}${"]".repeat(100)}`,
	};
	for (const [name, text] of Object.entries(cases))
		test(`prints back byte for byte: ${name}`, () => {
			expect(same(text)).toBe(text);
		});

	test("rejects what is not JSON", () => {
		for (const bad of [
			"{",
			'{"a":}',
			"[1,]",
			"{'a':1}",
			"NaN",
			'{"a":01}',
			'{"a":"\t"}',
			'"\\x"',
			"[1] x",
			"",
			"﻿{}",
		])
			expect(() => parseJson(bad)).toThrow(JsonParseError);
	});

	test("toJs matches JSON.parse and keeps __proto__ as data", () => {
		const text =
			'{"__proto__":{"x":1},"n":1.0,"s":"\\u00e9","a":[true,false,null]}';
		expect(toJs(parseJson(text.replace('"__proto__"', '"p"')).root)).toEqual(
			JSON.parse(text.replace('"__proto__"', '"p"')),
		);
		const v = toJs(parseJson(text).root) as Record<string, unknown>;
		expect(Object.keys(v)).toContain("__proto__");
		expect(({} as Record<string, unknown>).x).toBeUndefined();
	});

	test("unsafeNumbers finds integers a double cannot hold", () => {
		const doc = parseJson(
			'{"a":9007199254740993,"b":5,"c":1e999,"d":[18446744073709551616]}',
		);
		expect(unsafeNumbers(doc.root)).toEqual([
			"9007199254740993",
			"1e999",
			"18446744073709551616",
		]);
	});

	test("canonical form ignores layout, spelling and key order, not values", () => {
		const a = parseJson('{"b":1.0,"a":[1,{"y":2,"x":"\\u00e9"}]}');
		const b = parseJson('{\n "a": [1, {"x":"é","y":2.0}],\n "b": 1\n}');
		expect(canonicalJson(a)).toBe(canonicalJson(b));
		expect(canonicalJson(a)).not.toBe(
			canonicalJson(parseJson('{"b":1,"a":[1,{"y":3,"x":"é"}]}')),
		);
	});

	test("fuzz: random documents with random spacing and spellings print back unchanged", () => {
		let seed = 12345;
		const rnd = (n: number) => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return seed % n;
		};
		const ws = () => ["", " ", "\n", "\t", "  \r\n"][rnd(5)] as string;
		const num = () =>
			["0", "-0", "1.0", "2.50", "3e2", "-4E-2", "123456789012", "0.001"][
				rnd(8)
			] as string;
		const str = () =>
			['""', '"a"', '"\\u00e9"', '"é"', '"\\/"', '"x\\ny"'][rnd(6)] as string;
		const gen = (d: number): string => {
			const k = rnd(d > 3 ? 4 : 6);
			if (k === 0) return num();
			if (k === 1) return str();
			if (k === 2) return ["true", "false", "null"][rnd(3)] as string;
			if (k === 3) return num();
			const n = rnd(4);
			if (k === 4)
				return `[${ws()}${Array.from({ length: n }, () => `${ws()}${gen(d + 1)}${ws()}`).join(",")}${ws()}]`;
			return `{${ws()}${Array.from({ length: n }, () => `${ws()}${str()}${ws()}:${ws()}${gen(d + 1)}${ws()}`).join(",")}${ws()}}`;
		};
		for (let i = 0; i < 300; i++) {
			const text = `${ws()}${gen(0)}${ws()}`;
			expect(same(text)).toBe(text);
		}
	});
});

/** A tiny, plainly fake draft folder shaped like a CapCut 9.x one. */
function fakeDraft(
	dir: string,
	opts: { newVersion?: string; app?: string; mirror?: boolean } = {},
): string {
	const tl = "00000000-FAKE-0000-0000-000000000001";
	const info = `{"id":"${tl}","version":360000,"new_version":"${opts.newVersion ?? "193.0.0"}","fps":30.0,"duration":1000000,"tracks":[],"materials":{"videos":[]},"platform":{"app_version":"9.7.1"},"last_modified_platform":{"app_version":"${opts.app ?? "9.8.0"}"},"x_unknown":{"keep":[1,2.0,-0]}}`;
	mkdirSync(join(dir, "Timelines", tl), { recursive: true });
	mkdirSync(join(dir, "common_attachment"), { recursive: true });
	writeFileSync(
		join(dir, "draft_info.json"),
		opts.mirror === false ? info.replace("1000000", "2000000") : info,
	);
	writeFileSync(join(dir, "Timelines", tl, "draft_info.json"), info);
	writeFileSync(
		join(dir, "Timelines/project.json"),
		`{"id":"fake","main_timeline_id":"${tl}","timelines":[{"id":"${tl}","name":"fake"}],"version":0}`,
	);
	writeFileSync(
		join(dir, "draft_meta_info.json"),
		`{"draft_name":"fake","draft_fold_path":"/nowhere/fake","draft_root_path":"/nowhere","tm_draft_modified":1}\n`,
	);
	writeFileSync(join(dir, "draft_settings"), "[General]\nfake=1\n");
	writeFileSync(
		join(dir, "draft_cover.jpg"),
		Buffer.from([0xff, 0xd8, 0x00, 0x01]),
	);
	writeFileSync(join(dir, "common_attachment/odd.json"), "{not json");
	return dir;
}

function tree(root: string, rel = ""): string[] {
	return readdirSync(join(root, rel))
		.flatMap((n) =>
			statSync(join(root, rel, n)).isDirectory()
				? tree(root, `${rel}${n}/`)
				: [`${rel}${n}`],
		)
		.sort();
}

describe("draft folder", () => {
	test("reads, writes and finds every file byte-equal; unreadable JSON and non-JSON are carried raw", () => {
		const src = fakeDraft(join(temp, "a/src"));
		const d = readDraftFolder(src);
		expect(d.codec?.id).toBe("capcut-intl-gen1");
		expect(d.timelinePath).toBe(
			"Timelines/00000000-FAKE-0000-0000-000000000001/draft_info.json",
		);
		expect(d.rootMirrorsTimeline).toBe(true);
		expect(d.version).toMatchObject({
			lastModifiedApp: "9.8.0",
			createdApp: "9.7.1",
			newVersion: "193.0.0",
			version: 360000,
		});
		// a JSON-looking file the codec does not read is not opened: raw, with nothing said about it (#1717)
		const odd = d.files.find((f) => f.path === "common_attachment/odd.json");
		expect(odd?.kind).toBe("raw");
		expect(odd?.kind === "raw" && odd.note).toBeUndefined();
		// read with every file opened, the one that is no JSON says why it is carried raw
		const all = readDraftFolder(src, { allJson: true });
		const oddOpened = all.files.find(
			(f) => f.path === "common_attachment/odd.json",
		);
		expect(oddOpened?.kind === "raw" && oddOpened.note).toBeTruthy();
		const out = join(temp, "a/out");
		const r = writeDraftFolder(d, out);
		expect(r.files).toBe(7);
		expect(tree(out)).toEqual(tree(src));
		for (const f of tree(src))
			expect(
				readFileSync(join(out, f)).equals(readFileSync(join(src, f))),
			).toBe(true);
	});

	// #1881 (93a68f927): draft generation depends on the version's major component across revisions.
	test("all generation-one major versions preserve their exact version and bytes on copy", () => {
		for (let major = 167; major <= 197; major++) {
			const newVersion = `${major}.${major % 7}.${major % 13}`;
			const src = fakeDraft(join(temp, `version-${major}/src`), { newVersion });
			const draft = readDraftFolder(src);
			expect(draft.codec?.id).toBe("capcut-intl-gen1");
			const dest = join(temp, `version-${major}/out`);
			writeDraftFolder(draft, dest);
			expect(readDraftFolder(dest).version.newVersion).toBe(newVersion);
			expect(readFileSync(join(dest, draft.timelinePath))).toEqual(
				readFileSync(join(src, draft.timelinePath)),
			);
		}
	});

	test("version detection and the codec registry", () => {
		const v = (n?: string) => ({
			lastModifiedApp: undefined,
			createdApp: undefined,
			newVersion: n,
			version: 360000,
		});
		expect(codecFor(v("167.0.0"))?.id).toBe("capcut-intl-gen1");
		expect(codecFor(v("193.0.0"))?.id).toBe("capcut-intl-gen1");
		// CapCut 9.9.0 saves new_version 195.0.0 (#1881)
		expect(codecFor(v("195.0.0"))?.id).toBe("capcut-intl-gen1");
		// CapCut 10.0.0 saves new_version 197.0.0 (#2206)
		expect(codecFor(v("197.0.0"))?.id).toBe("capcut-intl-gen1");
		expect(codecFor(v("166.0.0"))).toBeUndefined();
		expect(codecFor(v("198.0.0"))).toBeUndefined();
		expect(codecFor(v(undefined))).toBeUndefined();
		const src = fakeDraft(join(temp, "v/src"), { newVersion: "200.0.0" });
		// the refusal names the range the registry reads, not a copy of it
		expect(() => readDraftFolder(src)).toThrow(DraftReadError);
		expect(() => readDraftFolder(src)).toThrow(/\(known: 167-197\)/);
		const d = readDraftFolder(src, { allowUnknownVersion: true });
		expect(d.codec).toBeUndefined();
		const out = join(temp, "v/out");
		writeDraftFolder(d, out);
		expect(readFileSync(join(out, "draft_info.json"), "utf8")).toBe(
			readFileSync(join(src, "draft_info.json"), "utf8"),
		);
	});

	test.each([
		["9.9.0", "195.0.0"],
		["10.0.0", "197.0.0"],
	])(
		"a draft saved by CapCut %s (new_version %s) is read and written back byte for byte, unknown fields included (#1881, #2206)",
		(app, newVersion) => {
			const src = fakeDraft(join(temp, `saved-${newVersion}/src`), {
				newVersion,
				app,
			});
			const d = readDraftFolder(src);
			expect(d.codec?.id).toBe("capcut-intl-gen1");
			expect(d.version).toMatchObject({
				lastModifiedApp: app,
				newVersion,
				version: 360000,
			});
			expect(d.rootMirrorsTimeline).toBe(true);
			const out = join(temp, `saved-${newVersion}/out`);
			writeDraftFolder(d, out);
			expect(tree(out)).toEqual(tree(src));
			for (const f of tree(src))
				expect(
					readFileSync(join(out, f)).equals(readFileSync(join(src, f))),
				).toBe(true);
			// the field the codec does not know keeps its spelling (`2.0`, `-0`) through an edit of another field
			const timeline = d.timelinePath;
			replaceTimeline(
				d,
				parseJson(
					readFileSync(join(src, timeline), "utf8").replace(
						'"duration":1000000',
						'"duration":1000001',
					),
				),
			);
			const out2 = join(temp, `saved-${newVersion}/out2`);
			writeDraftFolder(d, out2);
			const after = readFileSync(join(out2, timeline), "utf8");
			expect(after).toContain('"x_unknown":{"keep":[1,2.0,-0]}');
			expect(after).toContain(`"new_version":"${newVersion}"`);
			expect(after).toContain('"duration":1000001');
		},
	);

	test("a root draft_info.json that is not a copy of the timeline is reported", () => {
		const d = readDraftFolder(
			fakeDraft(join(temp, "m/src"), { mirror: false }),
		);
		expect(d.rootMirrorsTimeline).toBe(false);
	});

	test("not a draft folder, and an encrypted-looking root file, are read errors", () => {
		mkdirSync(join(temp, "n/empty"), { recursive: true });
		expect(() => readDraftFolder(join(temp, "n/empty"))).toThrow(
			DraftReadError,
		);
		mkdirSync(join(temp, "n/enc"), { recursive: true });
		writeFileSync(
			join(temp, "n/enc/draft_info.json"),
			Buffer.from([0x01, 0x02, 0x03]),
		);
		expect(() => readDraftFolder(join(temp, "n/enc"))).toThrow(DraftReadError);
	});

	test("the writer refuses an existing draft, a non-empty folder, the source itself and the CapCut folder", () => {
		const src = fakeDraft(join(temp, "w/src"));
		const d = readDraftFolder(src);
		expect(() => writeDraftFolder(d, src)).toThrow(DraftWriteRefused);
		expect(() => writeDraftFolder(d, join(src, "inner"))).toThrow(
			DraftWriteRefused,
		);
		const existing = fakeDraft(join(temp, "w/existing"));
		expect(() => writeDraftFolder(d, existing)).toThrow(/existing draft/);
		mkdirSync(join(temp, "w/plain"));
		writeFileSync(join(temp, "w/plain/note.txt"), "x");
		expect(() => writeDraftFolder(d, join(temp, "w/plain"))).toThrow(
			/non-empty/,
		);
		const capcut = join(
			temp,
			"w/Movies/CapCut/User Data/Projects/com.lveditor.draft",
		);
		expect(() => writeDraftFolder(d, join(capcut, "my-draft"))).toThrow(
			/fishcut-test-/,
		);
		expect(existsSync(join(capcut, "my-draft"))).toBe(false);
		// an empty existing folder is fine
		mkdirSync(join(temp, "w/empty"));
		expect(writeDraftFolder(d, join(temp, "w/empty")).files).toBe(7);
		// the source stayed untouched
		expect(tree(src)).toHaveLength(7);
	});

	test("fishcut-test-* drafts can be created in the CapCut folder and replaced only with replace", () => {
		const d = readDraftFolder(fakeDraft(join(temp, "t/src")));
		const capcut = join(
			temp,
			"t/Movies/CapCut/User Data/Projects/com.lveditor.draft",
		);
		const target = join(capcut, "fishcut-test-one");
		writeDraftFolder(d, target);
		expect(existsSync(join(target, "draft_info.json"))).toBe(true);
		expect(() => writeDraftFolder(d, target)).toThrow(/replace/);
		expect(writeDraftFolder(d, target, { replace: true }).files).toBe(7);
		// no staging or swap folder of a write is left beside the draft
		expect(readdirSync(capcut).filter((x) => x.startsWith("."))).toEqual([]);
	});

	test("only new dated production drafts directly in CapCut's list qualify", () => {
		const draft = readDraftFolder(fakeDraft(join(temp, "names/src")));
		const root = join(temp, "names/com.lveditor.draft");
		for (const name of [
			"fishcut-260229-no",
			"fishcut-261332-bad",
			"fishcut-261204-",
			"fishcut-anything",
			"other/fishcut-261204-topic",
		]) {
			expect(() => writeDraftFolder(draft, join(root, name))).toThrow(
				/fishcut-yymmdd/,
			);
		}
		const target = join(root, "fishcut-240229-윤년");
		mkdirSync(target, { recursive: true });
		expect(() => writeDraftFolder(draft, target, { replace: true })).toThrow(
			/already exists/,
		);
	});
	test("relocateMeta changes only the three path/name strings of draft_meta_info.json", () => {
		const d = readDraftFolder(fakeDraft(join(temp, "r/src")));
		const out = join(temp, "r/fishcut-test-moved");
		writeDraftFolder(d, out, { relocateMeta: true });
		const meta = readFileSync(join(out, "draft_meta_info.json"), "utf8");
		expect(meta).toBe(
			`{"draft_name":"fishcut-test-moved","draft_fold_path":${JSON.stringify(out)},"draft_root_path":${JSON.stringify(join(temp, "r"))},"tm_draft_modified":1}\n`,
		);
		// the draft in memory is unchanged
		expect(readDraftFolder(join(temp, "r/src")).files.length).toBe(
			d.files.length,
		);
	});

	test("replaceTimeline keeps the root copy in step when it was a byte copy", () => {
		const d = readDraftFolder(fakeDraft(join(temp, "p/src")));
		const edited = parseJson(
			readFileSync(join(temp, "p/src", d.timelinePath), "utf8").replace(
				'"duration":1000000',
				'"duration":42',
			),
		);
		replaceTimeline(d, edited);
		const out = join(temp, "p/out");
		writeDraftFolder(d, out);
		expect(readFileSync(join(out, "draft_info.json"), "utf8")).toContain(
			'"duration":42',
		);
		expect(readFileSync(join(out, d.timelinePath), "utf8")).toBe(
			readFileSync(join(out, "draft_info.json"), "utf8"),
		);
		expect(readFileSync(join(out, "draft_info.json"), "utf8")).toContain(
			'"x_unknown":{"keep":[1,2.0,-0]}',
		);
	});
});

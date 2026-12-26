// What a 분석 묶음 may hold before rea-video or Fishcut opens it (#2539): every row of the first table is a folder that
// would have made rea-video 0.1.0 read, write or delete a file elsewhere.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bundleFault } from "./rea-bundle.ts";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});
function folder(files: { readonly [path: string]: unknown }): string {
	const dir = mkdtempSync(join(tmpdir(), "fishcutbundle."));
	temps.push(dir);
	for (const [path, value] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(
			join(dir, path),
			typeof value === "string" ? value : JSON.stringify(value),
		);
	}
	return dir;
}
const FIND = "moments/look/find.task.json";
const ID = "has an id that is not a plain name";

describe("bundleFault", () => {
	test.each([
		// `<id>.task.json`, `<id>.answer.json`
		[FIND, { id: "../../../x" }],
		[FIND, { id: "/tmp/x" }],
		[FIND, { id: "sub/x" }],
		[FIND, { id: ".x" }],
		// `glob("<id>_*")` deletes what it finds
		[FIND, { id: "*" }],
		[FIND, { id: "M?" }],
		[FIND, { id: "M[12]" }],
		// Python writes a list or an object into the name too
		[FIND, { id: ["/../../x"] }],
		[FIND, { state: { "../M1": {} } }],
		["survey/survey.json", { rounds: [["overview"], ["../../x"]] }],
		["survey/survey.json", { rounds: [["overview"]], detail: ["kf_*"] }],
		["survey/zoom/r2_s1.task.json", { state: { windows: [{ id: "a/b" }] } }],
		["moments/.export.json", { "../M1": "0123456789ab" }],
		["breakdown.json", { shots: [{ id: "../../private" }] }],
		["breakdown.json", { moments: { items: [{ id: "M*" }] } }],
		["breakdown.json", { moments: { items: [{ frames: { "sub/y": 1.5 } }] } }],
		["breakdown.json", { shots: [{ frames: { "x/../../y": 1.5 } }] }],
		["packaging/timeline.json", { stickers: [{ id: "../st" }] }],
		["review_tasks.json", { shots: [{ id: "a/b" }] }],
	])("refuses %s with %j", (path, value) => {
		expect(bundleFault(folder({ [path]: value }))).toBe(`${path} ${ID}`);
	});

	// The Mac opens every one of these as the file rea-video asks for, whatever the check made of its name.
	test.each([
		["Survey/survey.json", "Survey"],
		["Moments/x.json", "Moments"],
		["\u017furvey/survey.json", "\u017furvey"],
		["survey/survey.j\u017fon", "survey/survey.j\u017fon"],
		["survey/Survey.json", "survey/Survey.json"],
		["survey/survey.JSON", "survey/survey.JSON"],
		["BREAKDOWN.json", "BREAKDOWN.json"],
		["moments/look/find.ta\u017fk.json", "moments/look/find.ta\u017fk.json"],
		["moments/LOOK/find.task.json", "moments/LOOK"],
		["stems/effect\u017f.wav", "stems/effect\u017f.wav"],
	])("refuses %s, whatever is in it", (path, named) => {
		for (const text of ["{}", '{"a/b*":1}', '{"../../../evil":1}'])
			expect(bundleFault(folder({ [path]: text }))).toBe(
				`${named} is not a name rea-video writes`,
			);
	});

	test("a part that is on disk in another spelling is not that part", () => {
		for (const name of ["Survey", "\u017furvey"]) {
			const dir = folder({ [`${name}/survey.json`]: "{}" });
			// On a file system that tells the two apart nothing would open it as `survey`.
			expect(bundleFault(dir, ["survey"])).toBe(
				existsSync(join(dir, "survey"))
					? "survey is spelled another way on disk"
					: undefined,
			);
		}
	});

	test("refuses JSON that only Python reads", () => {
		for (const text of ['{"id":"../x","t":NaN}', '{"t":Infinity}', "{"])
			expect(bundleFault(folder({ "breakdown.json": text }))).toBe(
				"breakdown.json is not JSON that can be checked",
			);
	});

	test("refuses links and special files anywhere, and a link in place of the folder", () => {
		const dir = folder({ "stems/keep.wav": "sound", "shots/a.jpg": "picture" });
		expect(bundleFault(dir)).toBeUndefined();
		symlinkSync("keep.wav", join(dir, "stems/effects.wav"));
		expect(bundleFault(dir)).toBe("stems/effects.wav is a symbolic link");
		rmSync(join(dir, "stems/effects.wav"));
		symlinkSync(tmpdir(), join(dir, "survey"));
		expect(bundleFault(dir)).toBe("survey is a symbolic link");
		rmSync(join(dir, "survey"));
		// opening a pipe would never return
		Bun.spawnSync(["mkfifo", join(dir, "breakdown.json")]);
		expect(bundleFault(dir)).toBe("breakdown.json is not an ordinary file");

		const link = `${dir}-link`;
		symlinkSync(dir, link);
		temps.push(link);
		expect(bundleFault(link)).toBe("the folder itself is a symbolic link");
		expect(bundleFault(link, ["shots"])).toBe(
			"the folder itself is a symbolic link",
		);
	});

	test("lets through what rea-video writes", () => {
		const dir = folder({
			"breakdown.json": {
				shots: [
					{ id: "shot_001", text: { items: [{ text: "/bin/sh ../x *" }] } },
				],
				cast: [{ id: "Part 1" }, { id: "段1" }, { id: "" }],
				models: [{ id: "gpt-image-2.5" }, { id: 3 }, { id: null }],
				questions: { "own footage or a film / drama clip": "and/or" },
				moments: { items: [{ id: "M1", frames: { reveal: 1.5 } }] },
				detail: "a/b",
			},
			"moments/.export.json": { M1: "0123456789ab" },
			[FIND]: { id: "find", state: { lines: ["../x"], M1: { times: [1] } } },
			"survey/survey.json": {
				rounds: [["overview"], ["r2_s1", "r2_s2"]],
				detail: ["kf_01"],
			},
			"report.html": "<html>",
			// the names it writes with capitals, and one the Finder leaves
			"VIDEO.md": "# video",
			"stems/voice_S1.wav": "sound",
			"moments/M1_reveal_1.50s.jpg": "picture",
			".DS_Store": "finder",
		});
		expect(bundleFault(dir)).toBeUndefined();
		expect(bundleFault(join(dir, "nowhere"))).toBeUndefined();
	});

	test("checks only the parts it is asked about", () => {
		const dir = folder({
			"survey/survey.json": { rounds: [["overview"]] },
			"fishcut-survey.json": { source_sha256: "a" },
			[FIND]: { id: "../x" },
		});
		expect(
			bundleFault(dir, ["survey", "fishcut-survey.json", "none"]),
		).toBeUndefined();
		expect(bundleFault(dir, ["moments"])).toBe(`${FIND} ${ID}`);
	});
});

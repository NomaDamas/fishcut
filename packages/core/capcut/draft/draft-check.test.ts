// 초안 넘김 점검 (#2444): the id checks and the media checks of `checkDraft` on synthetic draft folders in a temporary
// directory. The test folder lies in a temporary folder of the system itself, so the tests pass `scratchRoots` (the
// system's own would reject every media file); the default list has a test of its own.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type CheckId,
	checkDraft,
	type DraftCheck,
	type DraftCheckOptions,
	resolveLoose,
	temporaryFolders,
} from "./draft-check.ts";
import {
	type CheckDraftSpec,
	changeJson,
	CHECK_OTHER_TIMELINE as OTHER,
	CHECK_TIMELINE as TIMELINE,
	writeCheckDraft,
	writeJson,
} from "./draft-check-fixture.ts";

let root: string;
let clip: string;
beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "draft-check-test-")));
	clip = join(root, "project", "clip.mp4");
	mkdirSync(join(root, "project"));
	writeFileSync(clip, "clip");
});
afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

const check = (draft: string, options: DraftCheckOptions = {}): DraftCheck =>
	checkDraft(draft, { scratchRoots: [], ...options });
/** The ids of the checks that failed. */
const failed = (result: DraftCheck): CheckId[] =>
	result.checks.filter((c) => !c.ok).map((c) => c.id);
const textOf = (result: DraftCheck): string =>
	result.checks
		.flatMap((c) => [`${c.ok ? "PASS" : "FAIL"} ${c.text}`, ...c.details])
		.join("\n");
const draftWith = (spec: CheckDraftSpec = {}) =>
	writeCheckDraft(root, { videos: [clip], ...spec });

describe("a clean draft", () => {
	test("passes every check, one line per place that names the timeline and one for the media", () => {
		const result = check(draftWith());
		expect(result.ready).toBe(true);
		expect(result.checks.map((c) => c.id)).toEqual([
			"draft-info",
			"timeline-folder",
			"timeline-info",
			"main-timeline",
			"timeline-layout",
			"media-paths",
		]);
		expect(result.checks.every((c) => c.ok && c.details.length === 0)).toBe(
			true,
		);
		expect(textOf(result)).toContain("media paths: 1 checked, all exist");
	});

	test("does not look at paths of lists that hold no supplied file", () => {
		const result = check(draftWith());
		expect(textOf(result)).not.toContain("effect-cache");
	});

	test("the audio and sticker lists are read like the video list", () => {
		const missing = join(root, "project", "gone.wav");
		const nope = join(root, "project", "gone.png");
		const result = check(draftWith({ audios: [missing], stickers: [nope] }));
		expect(failed(result)).toEqual(["media-paths"]);
		expect(result.checks.at(-1)?.unusable).toEqual([
			{ path: missing, problem: "missing" },
			{ path: nope, problem: "missing" },
		]);
	});

	test("a draft with no media at all passes the media check", () => {
		const result = check(draftWith({ videos: [] }));
		expect(result.ready).toBe(true);
		expect(textOf(result)).toContain("media paths: 0 checked");
	});
});

describe("one timeline id in five places", () => {
	test("the root draft_info.json with another id fails the folder, the copy, project.json and the layout", () => {
		const draft = draftWith();
		changeJson(join(draft, "draft_info.json"), "id", OTHER);
		const result = check(draft);
		expect(result.ready).toBe(false);
		expect(failed(result)).toEqual([
			"timeline-folder",
			"timeline-info",
			"main-timeline",
			"timeline-layout",
		]);
		const text = textOf(result);
		expect(text).toContain(
			`FAIL Timelines/ has no folder ${OTHER} (it has ${TIMELINE})`,
		);
		expect(text).toContain(
			`FAIL Timelines/${OTHER}/draft_info.json is missing`,
		);
	});

	test("a folder under Timelines/ that is named after another id fails", () => {
		const draft = draftWith();
		renameSync(
			join(draft, "Timelines", TIMELINE),
			join(draft, "Timelines", OTHER),
		);
		const result = check(draft);
		expect(failed(result)).toEqual(["timeline-folder", "timeline-info"]);
		expect(textOf(result)).toContain(
			`Timelines/ has no folder ${TIMELINE} (it has ${OTHER})`,
		);
	});

	test("the copy under Timelines/ with another id fails only that line", () => {
		const draft = draftWith();
		changeJson(
			join(draft, "Timelines", TIMELINE, "draft_info.json"),
			"id",
			OTHER,
		);
		const result = check(draft);
		expect(failed(result)).toEqual(["timeline-info"]);
		expect(textOf(result)).toContain(
			`FAIL Timelines/${TIMELINE}/draft_info.json id is "${OTHER}", not ${TIMELINE}`,
		);
	});

	test("a main_timeline_id that differs fails only that line", () => {
		const draft = draftWith();
		changeJson(
			join(draft, "Timelines", "project.json"),
			"main_timeline_id",
			OTHER,
		);
		const result = check(draft);
		expect(failed(result)).toEqual(["main-timeline"]);
		expect(textOf(result)).toContain(
			"FAIL Timelines/project.json main_timeline_id is",
		);
	});

	test("a project.json without main_timeline_id says it is missing", () => {
		const draft = draftWith();
		writeJson(join(draft, "Timelines", "project.json"), { timelines: [] });
		expect(textOf(check(draft))).toContain(
			`FAIL Timelines/project.json main_timeline_id is missing, not ${TIMELINE}`,
		);
	});

	test("a layout that lists no dock item with the id fails only that line", () => {
		const draft = draftWith();
		writeJson(join(draft, "timeline_layout.json"), {
			dockItems: [{ timelineIds: [OTHER] }],
		});
		const result = check(draft);
		expect(failed(result)).toEqual(["timeline-layout"]);
		expect(textOf(result)).toContain(
			`FAIL timeline_layout.json does not list ${TIMELINE}`,
		);
	});

	test("any dock item of the layout may list the id", () => {
		const draft = draftWith();
		writeJson(join(draft, "timeline_layout.json"), {
			dockItems: [
				{ timelineIds: [OTHER] },
				"x",
				null,
				{ timelineIds: [TIMELINE] },
			],
		});
		expect(check(draft).ready).toBe(true);
	});

	test.each([
		["dockItems is not a list", { dockItems: { timelineIds: [TIMELINE] } }],
		["timelineIds is not a list", { dockItems: [{ timelineIds: TIMELINE }] }],
		["there is no dockItems", {}],
	])("a layout where %s fails without an exception", (_name, layout) => {
		const draft = draftWith();
		writeJson(join(draft, "timeline_layout.json"), layout);
		expect(failed(check(draft))).toEqual(["timeline-layout"]);
	});

	test("an id that cannot name a folder under Timelines/ fails and reads nothing outside the draft", () => {
		for (const id of ["../outside", "a/b", "..", ".", "a\\b"]) {
			const draft = draftWith({ name: "bad-id" });
			changeJson(join(draft, "draft_info.json"), "id", id);
			const result = check(draft);
			expect(failed(result)).toEqual(["draft-info"]);
			expect(result.checks).toHaveLength(1);
			rmSync(draft, { recursive: true });
		}
	});
});

describe("files that cannot be read", () => {
	test("a draft_info.json that is not JSON fails, says why in a word, and stops there", () => {
		const draft = draftWith();
		writeFileSync(join(draft, "draft_info.json"), "{not json");
		const result = check(draft);
		expect(failed(result)).toEqual(["draft-info"]);
		expect(textOf(result)).toBe(
			"FAIL draft_info.json cannot be read (not JSON)",
		);
	});

	test("a file that holds a list instead of an object fails", () => {
		const draft = draftWith();
		writeFileSync(join(draft, "timeline_layout.json"), "[1,2]");
		expect(textOf(check(draft))).toContain(
			"FAIL timeline_layout.json is not a JSON object",
		);
	});

	test("a file that is not UTF-8, or starts with a byte order mark, cannot be read", () => {
		const draft = draftWith();
		writeFileSync(
			join(draft, "timeline_layout.json"),
			Buffer.from([0x7b, 0xff, 0xfe, 0x7d]),
		);
		expect(textOf(check(draft))).toContain(
			"FAIL timeline_layout.json cannot be read (not UTF-8)",
		);
		writeFileSync(
			join(draft, "timeline_layout.json"),
			Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("{}")]),
		);
		expect(textOf(check(draft))).toContain(
			"FAIL timeline_layout.json cannot be read (not JSON)",
		);
	});

	test("a file that is a folder cannot be read", () => {
		const draft = draftWith();
		rmSync(join(draft, "timeline_layout.json"));
		mkdirSync(join(draft, "timeline_layout.json"));
		expect(textOf(check(draft))).toContain(
			"FAIL timeline_layout.json cannot be read (EISDIR)",
		);
	});

	test("a missing project.json fails that line", () => {
		const draft = draftWith();
		rmSync(join(draft, "Timelines", "project.json"));
		const result = check(draft);
		expect(failed(result)).toEqual(["main-timeline"]);
		expect(textOf(result)).toContain("FAIL Timelines/project.json is missing");
	});

	test("a draft without Timelines/ fails the folder, the copy and project.json, and the media check reads the root file", () => {
		const draft = draftWith();
		rmSync(join(draft, "Timelines"), { recursive: true });
		const result = check(draft);
		expect(failed(result)).toEqual([
			"timeline-folder",
			"timeline-info",
			"main-timeline",
		]);
		expect(textOf(result)).toContain(
			`Timelines/ has no folder ${TIMELINE} (it has no folder)`,
		);
		expect(result.checks.at(-1)?.id).toBe("media-paths");
	});

	test("a draft_info.json without an id, or with an empty one, fails and skips the media check", () => {
		for (const info of [{ materials: {} }, { id: "" }, { id: 7 }]) {
			const draft = draftWith();
			writeJson(join(draft, "draft_info.json"), info);
			const result = check(draft);
			expect(failed(result)).toEqual(["draft-info"]);
			expect(textOf(result)).toBe("FAIL draft_info.json has no id");
			rmSync(draft, { recursive: true });
		}
	});

	test("a missing draft_info.json fails and skips the rest", () => {
		const draft = draftWith();
		rmSync(join(draft, "draft_info.json"));
		const result = check(draft);
		expect(textOf(result)).toBe("FAIL draft_info.json is missing");
	});

	test("a path that is not a folder fails", () => {
		for (const path of [join(root, "nothing"), clip]) {
			const result = check(path);
			expect(result.ready).toBe(false);
			expect(result.checks).toEqual([
				{
					id: "draft-folder",
					ok: false,
					text: `${path} is not a folder`,
					details: [],
				},
			]);
		}
	});
});

describe("media paths", () => {
	test("a missing file fails and the line names the path", () => {
		const gone = join(root, "project", "gone.mp4");
		const result = check(draftWith({ videos: [clip, gone] }));
		expect(failed(result)).toEqual(["media-paths"]);
		const text = textOf(result);
		expect(text).toContain("FAIL media paths: 1 of 2 not usable");
		expect(text).toContain(`${gone} (missing)`);
		expect(text).not.toContain(`${clip} (`);
	});

	test("a folder where a file belongs fails", () => {
		const result = check(draftWith({ videos: [join(root, "project")] }));
		expect(textOf(result)).toContain("(not a file)");
	});

	test("a file in a temporary folder fails", () => {
		const scratch = join(root, "scratch");
		mkdirSync(scratch);
		writeFileSync(join(scratch, "label.png"), "png");
		const result = check(
			draftWith({ stickers: [join(scratch, "label.png")] }),
			{ scratchRoots: [scratch] },
		);
		expect(failed(result)).toEqual(["media-paths"]);
		expect(textOf(result)).toContain(
			`${join(scratch, "label.png")} (in a temporary folder)`,
		);
	});

	test("a folder whose name only starts like a temporary folder is not one", () => {
		const near = join(root, "scratch-not");
		mkdirSync(near);
		writeFileSync(join(near, "label.png"), "png");
		const scratch = join(root, "scratch");
		expect(
			check(draftWith({ stickers: [join(near, "label.png")] }), {
				scratchRoots: [scratch],
			}).ready,
		).toBe(true);
	});

	test("a file inside another draft fails, naming that draft", () => {
		const other = writeCheckDraft(root, {
			name: "source draft",
			timeline: OTHER,
		});
		mkdirSync(join(other, "Resources"));
		const sticker = join(other, "Resources", "sticker.png");
		writeFileSync(sticker, "png");
		const result = check(draftWith({ stickers: [sticker] }));
		expect(failed(result)).toEqual(["media-paths"]);
		expect(textOf(result)).toContain(
			`${sticker} (inside another draft (source draft))`,
		);
	});

	test("a file in a folder under another draft's own folder also counts as inside it", () => {
		const other = writeCheckDraft(root, { name: "source", timeline: OTHER });
		mkdirSync(join(other, "a", "b"), { recursive: true });
		const file = join(other, "a", "b", "c.mp4");
		writeFileSync(file, "x");
		expect(textOf(check(draftWith({ videos: [file] })))).toContain(
			"(inside another draft (source))",
		);
	});

	test("a draft_content.json also marks a draft", () => {
		const folder = join(root, "old-style");
		mkdirSync(folder);
		writeFileSync(join(folder, "draft_content.json"), "{}");
		const file = join(folder, "clip.mp4");
		writeFileSync(file, "x");
		expect(textOf(check(draftWith({ videos: [file] })))).toContain(
			"(inside another draft (old-style))",
		);
	});

	test("files inside this draft pass in every spelling, even under Timelines/<id>/ which holds a draft_info.json of its own", () => {
		const resources = join(root, "draft", "Resources", "fishcut-media");
		mkdirSync(resources, { recursive: true });
		writeFileSync(join(resources, "clip.mp4"), "clip");
		const nested = join(root, "draft", "Timelines", TIMELINE, "attachment");
		mkdirSync(nested, { recursive: true });
		writeFileSync(join(nested, "photo.png"), "png");
		const draft = writeCheckDraft(root, {
			videos: [
				join(resources, "clip.mp4"),
				"##_draftpath_placeholder_AB12-34CD_##/Resources/fishcut-media/clip.mp4",
				"Resources/fishcut-media/clip.mp4",
				join(nested, "photo.png"),
			],
		});
		const result = check(draft);
		expect(result.ready).toBe(true);
		expect(textOf(result)).toContain("media paths: 4 checked, all exist");
	});

	test("a placeholder path or a relative path to a missing file fails", () => {
		const draft = writeCheckDraft(root, {
			videos: [
				"##_draftpath_placeholder_AB12-34CD_##/Resources/none.mp4",
				"Resources/none-either.mp4",
			],
		});
		const result = check(draft);
		const text = textOf(result);
		expect(text).toContain("none.mp4 (missing)");
		expect(text).toContain("none-either.mp4 (missing)");
	});

	test("a path of the Timelines/ copy that the root file does not have is checked too", () => {
		const draft = draftWith();
		const copy = join(draft, "Timelines", TIMELINE, "draft_info.json");
		writeJson(copy, {
			id: TIMELINE,
			materials: {
				videos: [
					{ path: clip },
					{ path: join(root, "project", "only-in-copy.mp4") },
				],
			},
		});
		const result = check(draft);
		expect(failed(result)).toEqual(["media-paths"]);
		expect(textOf(result)).toContain("only-in-copy.mp4 (missing)");
	});

	test("a path both files hold is counted once", () => {
		const result = check(draftWith({ videos: [clip, clip] }));
		expect(textOf(result)).toContain("media paths: 1 checked");
	});

	test("an unreadable Timelines/ copy is left to the id checks, and the media check still reads the root file", () => {
		const draft = draftWith();
		writeFileSync(join(draft, "Timelines", TIMELINE, "draft_info.json"), "{");
		const result = check(draft);
		expect(failed(result)).toEqual(["timeline-info"]);
		expect(textOf(result)).toContain("media paths: 1 checked");
	});

	test("only the first ten failing paths are listed, with the number of the rest; the structured result keeps all", () => {
		const paths = Array.from({ length: 13 }, (_, i) =>
			join(root, `gone-${i}.mp4`),
		);
		const result = check(draftWith({ videos: paths }));
		const media = result.checks.at(-1);
		expect(media?.text).toBe("media paths: 13 of 13 not usable");
		expect(media?.details).toHaveLength(11);
		expect(media?.details.at(-1)).toBe("and 3 more");
		expect(media?.unusable).toHaveLength(13);
	});

	test("a symbolic link is followed: what counts is where the file really is", () => {
		const outside = join(root, "elsewhere");
		mkdirSync(outside);
		writeFileSync(join(outside, "real.mp4"), "x");
		const draft = draftWith({ name: "linked", videos: [] });
		mkdirSync(join(draft, "Resources"));
		symlinkSync(
			join(outside, "real.mp4"),
			join(draft, "Resources", "link.mp4"),
		);
		const spelled = "Resources/link.mp4";
		writeJson(join(draft, "draft_info.json"), {
			id: TIMELINE,
			materials: { videos: [{ path: spelled }] },
		});
		expect(check(draft).ready).toBe(true);
		expect(check(draft, { mediaRoots: [join(root, "project")] }).ready).toBe(
			false,
		);
		expect(check(draft, { mediaRoots: [outside] }).ready).toBe(true);
	});

	test("a link that leads nowhere is a missing file", () => {
		const draft = draftWith({ name: "dangling", videos: [] });
		symlinkSync(join(root, "no-target"), join(draft, "link.mp4"));
		writeJson(join(draft, "draft_info.json"), {
			id: TIMELINE,
			materials: { videos: [{ path: join(draft, "link.mp4") }] },
		});
		expect(textOf(check(draft))).toContain("link.mp4 (missing)");
	});
});

describe("media roots", () => {
	const elsewhere = () => {
		const file = join(root, "elsewhere", "clip.mp4");
		mkdirSync(join(root, "elsewhere"));
		writeFileSync(file, "clip");
		return file;
	};

	test("without a root, media may lie anywhere outside temporary folders and other drafts", () => {
		const file = elsewhere();
		const result = check(draftWith({ videos: [clip, file] }));
		expect(result.ready).toBe(true);
		expect(textOf(result)).toContain(
			"outside temporary folders and other drafts",
		);
	});

	test("with a root, a file outside the draft and the roots fails; one inside a root passes", () => {
		const file = elsewhere();
		const result = check(draftWith({ videos: [clip, file] }), {
			mediaRoots: [join(root, "project")],
		});
		expect(failed(result)).toEqual(["media-paths"]);
		const text = textOf(result);
		expect(text).toContain(
			`${file} (outside the draft and the --media-root folders)`,
		);
		expect(text).not.toContain(`${clip} (`);
		expect(
			check(draftWith({ videos: [clip, file] }), {
				mediaRoots: [join(root, "project"), join(root, "elsewhere")],
			}).ready,
		).toBe(true);
		expect(
			textOf(
				check(draftWith({ videos: [clip] }), {
					mediaRoots: [join(root, "project")],
				}),
			),
		).toContain("inside the draft or a --media-root folder");
	});

	test("a root counts by whole folder names, not by the start of the name", () => {
		const sibling = join(root, "project-2", "clip.mp4");
		mkdirSync(join(root, "project-2"));
		writeFileSync(sibling, "x");
		const result = check(draftWith({ videos: [sibling] }), {
			mediaRoots: [join(root, "project")],
		});
		expect(failed(result)).toEqual(["media-paths"]);
	});

	test("a file of the draft itself passes whatever the roots are", () => {
		const resources = join(root, "draft", "Resources");
		mkdirSync(resources, { recursive: true });
		writeFileSync(join(resources, "a.mp4"), "x");
		const draft = writeCheckDraft(root, {
			videos: ["Resources/a.mp4", join(resources, "a.mp4")],
		});
		expect(check(draft, { mediaRoots: [join(root, "unrelated")] }).ready).toBe(
			true,
		);
	});

	test("a root that does not exist is not an error: everything is then outside it", () => {
		const result = check(draftWith(), { mediaRoots: [join(root, "typo")] });
		expect(failed(result)).toEqual(["media-paths"]);
	});

	test("a root is resolved through links, like the files", () => {
		symlinkSync(join(root, "project"), join(root, "link-to-project"));
		expect(
			check(draftWith(), { mediaRoots: [join(root, "link-to-project")] }).ready,
		).toBe(true);
	});
});

describe("temporary folders", () => {
	test("the default list holds the usual folders, the system's one and their real paths", () => {
		const roots = temporaryFolders();
		for (const name of ["/tmp", "/var/tmp", "/var/folders", tmpdir()])
			expect(roots).toContain(name);
		expect(roots).toContain(realpathSync(tmpdir()));
	});

	test("with the default list, the media of a test folder in the system's temporary folder fails", () => {
		const result = checkDraft(draftWith());
		expect(failed(result)).toEqual(["media-paths"]);
		expect(textOf(result)).toContain("(in a temporary folder)");
		expect(result.ready).toBe(false);
	});

	test("with the default list, a draft without media is ready", () => {
		expect(checkDraft(draftWith({ videos: [] })).ready).toBe(true);
	});
});

describe("resolveLoose", () => {
	test("resolves the part that exists and keeps the rest", () => {
		symlinkSync(join(root, "project"), join(root, "link"));
		expect(resolveLoose(join(root, "link", "a", "b"))).toBe(
			join(root, "project", "a", "b"),
		);
		expect(resolveLoose(join(root, "link"))).toBe(join(root, "project"));
	});
});

describe("read only", () => {
	/** Every path under a folder with its size and times, as one text. */
	const snapshot = (dir: string): string =>
		readdirSync(dir, { recursive: true })
			.sort()
			.map((name) => {
				const st = statSync(join(dir, String(name)));
				return `${name} ${st.size} ${st.mtimeMs} ${st.ctimeMs}`;
			})
			.join("\n");

	test("checking changes nothing in the draft", () => {
		const draft = draftWith();
		const before = snapshot(draft);
		check(draft);
		check(draft, { mediaRoots: [root] });
		expect(snapshot(draft)).toBe(before);
	});
});

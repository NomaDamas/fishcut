import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClientPathError } from "./client-path.ts";
import { readExportSettings } from "./export-settings.ts";
import {
	createProjectFolder,
	datePrefix,
	folderSlug,
	projectFolderName,
	projectName,
	projectsRoot,
	timePrefix,
} from "./project-folder.ts";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), "fc-folder."));
	temps.push(dir);
	return dir;
};
const day = new Date(2026, 10, 9, 23, 30); // 9 Nov 2026, local time

describe("new project folder names (#1017)", () => {
	test("the root is ~/.fishcut/projects unless FISHCUT_PROJECTS_DIR says otherwise", () => {
		expect(projectsRoot({}, "/h/me")).toBe("/h/me/.fishcut/projects");
		expect(projectsRoot({ FISHCUT_PROJECTS_DIR: " " }, "/h/me")).toBe(
			"/h/me/.fishcut/projects",
		);
		expect(projectsRoot({ FISHCUT_PROJECTS_DIR: "/tmp/p" }, "/h/me")).toBe(
			"/tmp/p",
		);
		expect(projectsRoot({ FISHCUT_PROJECTS_DIR: "~/v" }, "/h/me")).toBe(
			"/h/me/v",
		);
		expect(() =>
			projectsRoot({ FISHCUT_PROJECTS_DIR: "rel/p" }, "/h/me"),
		).toThrow(ClientPathError);
	});

	test("yymmdd date prefix in local time", () => {
		expect(datePrefix(day)).toBe("261109");
		expect(datePrefix(new Date(2030, 0, 2))).toBe("300102");
	});

	test("hhmm time prefix in local time, 24 hours", () => {
		expect(timePrefix(day)).toBe("2330");
		expect(timePrefix(new Date(2030, 0, 2, 0, 5))).toBe("0005");
		expect(timePrefix(new Date(2030, 0, 2, 9, 41))).toBe("0941");
	});

	test("a project made without a name is named for the day and minute, one rule for folder and document (#1733)", () => {
		expect(projectName(undefined, day)).toBe("2026-11-09 23.30");
		expect(projectName("", day)).toBe("2026-11-09 23.30");
		expect(projectName("  ", day)).toBe("2026-11-09 23.30");
		expect(projectName("고양이 쇼츠", day)).toBe("고양이 쇼츠");
		expect(projectName(undefined, new Date(2030, 0, 2, 0, 5))).toBe(
			"2030-01-02 00.05",
		);
		// the export dialog starts its file name with the document name: the daemon's own check takes it as it is
		expect(readExportSettings({ name: projectName(undefined, day) }).name).toBe(
			"2026-11-09 23.30",
		);
		expect(projectFolderName(undefined, day)).toBe("261109-2330");
		expect(projectFolderName("", day)).toBe("261109-2330");
		expect(projectFolderName(undefined, day, 2)).toBe("261109-2330-2");
		// the folder of the default name is not the slug of the default name (that would repeat the date)
		expect(projectFolderName(undefined, day)).not.toBe(
			`261109-${folderSlug(projectName(undefined, day))}`,
		);
	});

	test("slug keeps letters of any script and makes the rest a dash", () => {
		expect(folderSlug()).toBe("새-영상");
		expect(folderSlug("")).toBe("새-영상");
		expect(folderSlug("  /..// ")).toBe("새-영상");
		expect(folderSlug("고양이 쇼츠 1편")).toBe("고양이-쇼츠-1편");
		expect(folderSlug("a/b:c*?d")).toBe("a-b-c-d");
		expect(folderSlug("../etc/passwd")).toBe("etc-passwd");
		expect(folderSlug("x".repeat(80))).toHaveLength(40);
		expect(projectFolderName("데모", day, 3)).toBe("261109-데모-3");
		// a name with no letter or digit still makes a usable folder
		expect(projectFolderName("..//", day)).toBe("261109-새-영상");
	});

	test("creates the root and the first free folder; existing ones get -2, -3", () => {
		const root = join(temp(), "Movies/Fishcut");
		const first = createProjectFolder({ root, now: day });
		expect(first).toBe(join(root, "261109-2330"));
		expect(readdirSync(first)).toEqual([]);
		const second = createProjectFolder({ root, now: day });
		expect(second).toBe(join(root, "261109-2330-2"));
		expect(createProjectFolder({ root, name: "데모", now: day })).toBe(
			join(root, "261109-데모"),
		);
	});

	// #2726: the daemon says which paths its records name, also when the folder is gone
	test("a path the caller says is taken is skipped without making it", () => {
		const root = temp();
		const used = new Set([
			join(root, "261109-데모"),
			join(root, "261109-데모-2"),
		]);
		const made = createProjectFolder({
			root,
			name: "데모",
			now: day,
			taken: (dir) => used.has(dir),
		});
		expect(made).toBe(join(root, "261109-데모-3"));
		expect(readdirSync(root)).toEqual(["261109-데모-3"]);
	});

	test("never reuses an existing folder, empty or not, or a file of that name", () => {
		const root = temp();
		mkdirSync(join(root, "261109-2330"));
		writeFileSync(join(root, "261109-2330", "keep.txt"), "mine");
		writeFileSync(join(root, "261109-2330-2"), "a file");
		mkdirSync(join(root, "261109-2330-3"));
		const made = createProjectFolder({ root, now: day });
		expect(made).toBe(join(root, "261109-2330-4"));
		expect(readdirSync(join(root, "261109-2330"))).toEqual(["keep.txt"]);
		expect(existsSync(join(root, "261109-2330-3"))).toBe(true);
		expect(readdirSync(join(root, "261109-2330-3"))).toEqual([]);
	});
});

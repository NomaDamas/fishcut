import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	checkFloor,
	FLOOR_FILE,
	findPython,
	readFloor,
} from "../lib/python-floor-check.ts";
import { cleanTemps, REPO_ROOT, tempDir } from "./helpers.ts";

afterAll(cleanTemps);

const KIT = "packages/core/providers/visual/stage3d/kit";
const tree = (files: Record<string, string>) => {
	const root = tempDir("fishcutfloor.");
	for (const [p, text] of Object.entries({
		[FLOOR_FILE]: "PYTHON_MIN = (3, 11)  # the floor\n",
		...files,
	})) {
		const path = join(root, p);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	}
	return root;
};
// the floor's interpreter: the tests that compile need it, and say so when this machine has none
const py311 = findPython("3.11");
const withFloor = py311 ? test : test.skip;

describe("python floor", () => {
	test("the floor is the PYTHON_MIN of the kit's CLI, read from there", () => {
		expect(readFloor("PYTHON_MIN = (3, 11)  # x\n")).toEqual([3, 11]);
		expect(readFloor("PYTHON_MIN = (3, 14)\n")).toEqual([3, 14]);
		expect(readFloor("x = 1\n")).toBeUndefined();
		// the repository's own file has the line this check reads
		expect(
			readFloor(readFileSync(join(REPO_ROOT, FLOOR_FILE), "utf8")),
		).toBeDefined();
	});

	test("no interpreter of the floor: it fails and says what to install", () => {
		const r = checkFloor(tree({}), () => undefined);
		expect(r.problems).toEqual([
			`${FLOOR_FILE}:1 python-floor: no Python 3.11 (the floor in PYTHON_MIN) is installed for uv; install it with \`uv python install 3.11\` and run this again`,
		]);
	});

	test("the check names the floor it read, not a number of its own", () => {
		const asked: string[] = [];
		checkFloor(tree({ [FLOOR_FILE]: "PYTHON_MIN = (3, 13)\n" }), (floor) => {
			asked.push(floor);
			return undefined;
		});
		expect(asked).toEqual(["3.13"]);
	});

	withFloor(
		"a 3.12-only f-string in the kit or in addons.py is a problem",
		() => {
			const bad = 'x = f"{"a"}"\n';
			const root = tree({
				[`${KIT}/good.py`]: "x = 1\n",
				[`${KIT}/registry.py`]: `ok = 1\n${bad}`,
				[`${KIT}/kinds/stage/module.py`]: bad,
				"packages/core/providers/visual/stage3d/toon3d/render.py": bad,
				"packages/core/addons/addons.py": bad,
				// not part of the check: tests and third-party code
				"packages/core/providers/visual/stage3d/tests/test_x.py": bad,
				"packages/core/providers/visual/stage3d/third_party/y.py": bad,
			});
			const r = checkFloor(root, () => py311);
			expect(r.problems.map((p) => p.split(" ")[0])).toEqual([
				"packages/core/addons/addons.py:1",
				`${KIT}/kinds/stage/module.py:1`,
				`${KIT}/registry.py:2`,
				"packages/core/providers/visual/stage3d/toon3d/render.py:1",
			]);
			expect(r.problems[1]).toContain("Python 3.11 cannot compile this");
		},
	);

	withFloor("this repository's kit and addons.py compile on the floor", () => {
		expect(checkFloor(REPO_ROOT, () => py311).problems).toEqual([]);
	});
});

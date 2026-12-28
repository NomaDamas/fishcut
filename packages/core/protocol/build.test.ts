import { describe, expect, test } from "bun:test";
import {
	activityOf,
	buildDifferences,
	describeActivity,
	isIdle,
} from "./build.ts";

const local = { git_sha: "a".repeat(40), source_stamp: "1111222233334444" };

describe("buildDifferences", () => {
	test("same code: none; sha or stamp: named", () => {
		expect(buildDifferences(local, local)).toEqual([]);
		expect(
			buildDifferences({ ...local, git_sha: "b".repeat(40) }, local),
		).toEqual(["git_sha"]);
		expect(buildDifferences({ ...local, source_stamp: "x" }, local)).toEqual([
			"source_stamp",
		]);
	});

	test("a daemon from before #1014 (no stamp) is judged by its sha; unknown values never count", () => {
		expect(buildDifferences({ git_sha: local.git_sha }, local)).toEqual([]);
		expect(buildDifferences({ git_sha: "c".repeat(40) }, local)).toEqual([
			"git_sha",
		]);
		expect(
			buildDifferences(
				{ git_sha: "unknown", source_stamp: local.source_stamp },
				local,
			),
		).toEqual([]);
		expect(buildDifferences({}, local)).toEqual([]);
		expect(
			buildDifferences(
				{ git_sha: "c".repeat(40) },
				{ ...local, git_sha: "unknown" },
			),
		).toEqual([]);
	});
});

describe("activity", () => {
	test("read from /health, idle only when every count is 0", () => {
		const idle = { jobs: 0, gestures: 0, streams: 0, unsaved: 0 };
		expect(activityOf({ activity: idle })).toEqual(idle);
		expect(isIdle(idle)).toBe(true);
		expect(activityOf({})).toBeUndefined();
		expect(activityOf({ activity: { jobs: 1 } })).toBeUndefined();
		for (const key of Object.keys(idle))
			expect(isIdle({ ...idle, [key]: 1 })).toBe(false);
		expect(
			describeActivity({ jobs: 2, gestures: 1, streams: 0, unsaved: 1 }),
		).toBe("2 jobs, 1 open drag, 1 unsaved project");
		expect(describeActivity(idle)).toBe("idle");
		const busy = { ...idle, agent_turns: 2 };
		expect(activityOf({ activity: busy })).toEqual(busy);
		expect(isIdle(busy)).toBe(false);
		expect(describeActivity(busy)).toBe("2 agent turns");
	});
});

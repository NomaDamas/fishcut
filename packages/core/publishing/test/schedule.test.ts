// 게시 예약 (#1596), the parts that need no daemon: the time window, the text of `--at`, and the store.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	dueOf,
	type PublishSchedule,
	parseAt,
	SCHEDULE_LATE_MS,
	ScheduleStore,
} from "../index.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("dueOf: the window of a schedule", () => {
	const at = Date.parse("2026-11-21T00:00:00Z");
	test("never early: before the time it waits, to the millisecond", () => {
		expect(dueOf(at, at - 1)).toEqual({ kind: "wait", ms: 1 });
		expect(dueOf(at, at - 120_000)).toEqual({ kind: "wait", ms: 120_000 });
		expect(dueOf(at, at - 3 * 86_400_000).kind).toBe("wait");
	});
	test("from the time to 30 minutes after it, it fires", () => {
		expect(dueOf(at, at)).toEqual({ kind: "fire" });
		expect(dueOf(at, at + SCHEDULE_LATE_MS)).toEqual({ kind: "fire" });
	});
	test("more than 30 minutes late is missed", () => {
		expect(dueOf(at, at + SCHEDULE_LATE_MS + 1)).toEqual({
			kind: "missed",
			lateMs: SCHEDULE_LATE_MS + 1,
		});
	});
});

describe("parseAt: the text of --at", () => {
	test("an offset names the instant exactly", () => {
		expect(parseAt("2026-11-21T09:00:00+09:00")).toBe(
			"2026-11-21T00:00:00.000Z",
		);
		expect(parseAt("2026-11-21T09:00+0900")).toBe("2026-11-21T00:00:00.000Z");
		expect(parseAt("2026-11-20T19:30:15-05:00")).toBe(
			"2026-11-21T00:30:15.000Z",
		);
		expect(parseAt("2026-11-21T00:00:00Z")).toBe("2026-11-21T00:00:00.000Z");
		// what `Date#toISOString()` prints
		expect(parseAt("2026-11-21T00:00:00.503Z")).toBe(
			"2026-11-21T00:00:00.503Z",
		);
		expect(parseAt("2026-11-21T09:00:00.5+09:00")).toBe(
			"2026-11-21T00:00:00.500Z",
		);
	});
	test("no offset is this computer's local time", () => {
		const local = new Date(2026, 10, 21, 9, 0, 0).toISOString();
		expect(parseAt("2026-11-21 09:00")).toBe(local);
		expect(parseAt("2026-11-21T09:00:00")).toBe(local);
	});
	test("a local time must exist on the scheduling clock", () => {
		const previous = process.env.TZ;
		try {
			process.env.TZ = "America/New_York";
			expect(() => parseAt("2027-03-14 02:30")).toThrow(/--at/);
			expect(parseAt("2027-03-14 03:30")).toBe("2027-03-14T07:30:00.000Z");
			expect(parseAt("2027-03-14T02:30:00-05:00")).toBe(
				"2027-03-14T07:30:00.000Z",
			);
		} finally {
			if (previous === undefined) delete process.env.TZ;
			else process.env.TZ = previous;
		}
	});
	test("anything else is bad_params, a date that does not exist too", () => {
		for (const bad of [
			"tomorrow 9am",
			"2030-09-01T24:00:00Z",
			"2030-09-01t10:00:00z",
			"2030-09-01T10:00:00.1234567890Z",
			"2026-11-21",
			"2026-02-30T09:00:00Z",
			"2026-11-21T25:00:00Z",
			"2026-11-21T09:61:00Z",
			"2026-11-21T09:00:00+24:00",
			"",
		])
			expect(() => parseAt(bad), bad).toThrow(/--at is a time like/);
	});
});

describe("ScheduleStore", () => {
	const make = (id: string, at: string): PublishSchedule => ({
		id,
		at,
		createdAt: at,
		project: "/p",
		channelId: "yt",
		platform: "youtube",
		title: "t",
		params: { channel: "yt" },
		approval: "a".repeat(64),
		status: "scheduled",
		updatedAt: at,
	});
	test("one file per schedule, soonest first, kept across a new store on the same folder, mode 0600", () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-schedules-"));
		dirs.push(dir);
		const a = new ScheduleStore(dir);
		a.save(make("sch_b", "2026-11-22T00:00:00.000Z"));
		a.save(make("sch_a", "2026-11-21T00:00:00.000Z"));
		const b = new ScheduleStore(dir);
		expect(b.list().map((s) => s.id)).toEqual(["sch_a", "sch_b"]);
		expect(b.get("sch_b")?.status).toBe("scheduled");
		b.save({
			...make("sch_b", "2026-11-22T00:00:00.000Z"),
			status: "canceled",
		});
		expect(new ScheduleStore(dir).get("sch_b")?.status).toBe("canceled");
		const files = readdirSync(join(dir, "schedules"));
		expect(files.sort()).toEqual(["sch_a.json", "sch_b.json"]);
		expect(statSync(join(dir, "schedules", "sch_a.json")).mode & 0o777).toBe(
			0o600,
		);
	});
	test("an unreadable file is reported, an empty folder lists nothing", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-schedules-"));
		dirs.push(dir);
		expect(new ScheduleStore(dir).list()).toEqual([]);
		const s = new ScheduleStore(dir);
		s.save(make("sch_ok", "2026-11-21T00:00:00.000Z"));
		await Bun.write(join(dir, "schedules", "broken.json"), "{not json");
		expect(() => s.list()).toThrow(/publishing data could not be read safely/);
	});
});

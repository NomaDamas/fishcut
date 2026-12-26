// `GET style-check` lays the subtitle chunks out with the project's fonts (the export's `fontLayouter`) and reports the
// boxes against the platform safe zones (#2302). A project that lacks a chunk's font still gets its report: the
// safe-zone items say they could not measure, the route does not fail.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	findFrame,
	findStyle,
	startCommands,
} from "../../../packages/core/templates/index.ts";
import zones from "../../../packages/core/templates/safe-zones.json" with {
	type: "json",
};
import { Daemon } from "../src/daemon.ts";

// one item per platform of safe-zones.json, in its order
const IDS = Object.keys(zones.community.platforms).map(
	(key) => `subtitle_safe_zone_${key}`,
);

let root: string;
let daemon: Daemon;

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
type Answer = { status: number; body: any };
async function call(path: string, body?: unknown): Promise<Answer> {
	const r = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: r.status, body: await r.json() };
}

beforeAll(() => {
	root = mkdtempSync(join("/tmp", "fc-safezone."));
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
});
afterAll(async () => {
	await daemon?.stop();
	rmSync(root, { recursive: true, force: true });
});

// a made-up line about 860 px wide at the fullscreen subtitle preset, past every platform margin when centred
const LONG = "하늘 아래 모든 바람이 불어와요";

/** A fullscreen explainer project with one subtitle chunk `text` in `fontFamily`, at `x` (-1..1, half a canvas width a unit). */
async function project(
	name: string,
	fontFamily: string,
	text = LONG,
): Promise<string> {
	const opened = await call("/api/projects/open", {
		path: join(root, name),
		create: true,
		name,
	});
	expect(opened.status).toBe(200);
	const id = opened.body.project.id as string;
	const frame = findFrame("fullscreen");
	const style = findStyle("explainer");
	if (!frame || !style) throw new Error("template data missing");
	const start = startCommands(frame, style);
	const applied = await call(`/api/projects/${id}/apply`, {
		commands: [
			...start.commands,
			{
				type: "segment.add",
				params: {
					track_id: "trk_subtitle",
					id: "s1",
					at_us: 3_000_000,
					duration_us: 1_000_000,
					asset: {
						id: "asset_s1",
						kind: "text",
						props: {
							text,
							font_family: fontFamily,
							font_weight: 800,
							font_size: 72,
							letter_spacing: -0.01,
							line_height: 1.16,
							max_width: 0.8889,
							stroke_color: "#000000",
							stroke_width: 7,
						},
					},
					props: { x: 0, y: 0.416667 },
				},
			},
		],
		label: "자막 하나",
	});
	expect(applied.status).toBe(200);
	return id;
}

const safeZone = (report: {
	checks: { id: string; ok: boolean; level: string; value?: string }[];
}) => report.checks.filter((c) => c.id.startsWith("subtitle_safe_zone_"));

describe("style-check safe-zone items through the daemon", () => {
	test("the library's Pretendard lays the chunk out: a 16-character line crosses the YouTube margin and a short one does not", async () => {
		const at0 = await call(
			`/api/projects/${await project("at0", "Pretendard")}/style-check`,
		);
		expect(at0.status).toBe(200);
		const items0 = safeZone(at0.body.report);
		expect(items0.map((c) => c.id)).toEqual(IDS);
		expect(items0[0]?.ok).toBe(false);
		expect(items0[0]?.level).toBe("warn");
		expect(items0[0]?.value).toMatch(
			/가장 많이 넘은 값 오른쪽 [\d.]+px\(s1, 3\.00초\)/,
		);
		// a warning keeps the report's verdict to its errors
		expect(typeof at0.body.report.ok).toBe("boolean");

		const short = await call(
			`/api/projects/${await project("short", "Pretendard", "짧은 자막")}/style-check`,
		);
		expect(safeZone(short.body.report).map((c) => c.ok)).toEqual(
			IDS.map(() => true),
		);
	});

	test("a font the project does not have gives failed items, not a failed route", async () => {
		const id = await project("nofont", "NoSuchFamily");
		const answer = await call(`/api/projects/${id}/style-check`);
		expect(answer.status).toBe(200);
		const items = safeZone(answer.body.report);
		expect(items.map((c) => c.id)).toEqual(IDS);
		for (const c of items) {
			expect(c.ok).toBe(false);
			expect(c.level).toBe("warn");
			expect(c.value).toStartWith("재지 못함(");
			expect(c.value).toContain("NoSuchFamily");
		}
		// the report's other items are still there
		expect(
			answer.body.report.checks.some(
				(c: { id: string }) => c.id === "subtitle_words",
			),
		).toBe(true);
	});
});

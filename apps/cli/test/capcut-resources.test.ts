// `capcut resources` and AC-3 on synthetic drafts and a synthetic snapshot (all values plainly fake).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sampleDraftInfo } from "@fishcut/core/capcut/draft-sample";
import {
	draftInfo,
	trackingResourcesFixture,
	unsupportedRow,
	withoutKind,
} from "@fishcut/core/capcut/proof-drafts";
import { ac3 } from "../src/capcut-proof/ac-3.ts";
import type { AcContext } from "../src/capcut-proof/types.ts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-resources-test-"));
const saved = {
	snap: process.env.FISHCUT_CAPCUT_SNAPSHOT_DIR,
	roots: process.env.FISHCUT_CAPCUT_CACHE_ROOTS,
};
const cacheRoot = join(temp, "User Data");
const draft = sampleDraftInfo(
	join(temp, "missing.mp4"),
	join(cacheRoot, "Cache/effect/none"),
);

function makeDraft(dir: string, body: unknown = draft): string {
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "draft_info.json");
	writeFileSync(file, JSON.stringify(body));
	return file;
}

beforeAll(() => {
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = cacheRoot;
});
afterAll(() => {
	for (const [key, value] of [
		["FISHCUT_CAPCUT_SNAPSHOT_DIR", saved.snap],
		["FISHCUT_CAPCUT_CACHE_ROOTS", saved.roots],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(temp, { recursive: true, force: true });
});

async function cli(args: string[]) {
	const out: string[] = [];
	const code = await run(args, {
		out: (t) => out.push(t),
		err: () => {},
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out };
}

describe("capcut resources", () => {
	test("prints one line per resource and the counts; an unknown kind is shown as not-supported and counted unclassified", async () => {
		const dir = join(temp, "d1");
		makeDraft(dir);
		const { code, out } = await cli(["capcut", "resources", dir]);
		// an unclassified resource (the unknown kind) is exit 1
		expect(code).toBe(1);
		const text = out.join("\n");
		expect(text).toContain("unknown kind future_kind");
		expect(text).toContain("face-beauty");
		expect(out[out.length - 1]).toBe(
			"4 resources: rendered=1 local-cache=0 user-media=1 not-supported=2 unclassified=1 dangling=0",
		);
	});

	test("--json gives the records and the counts; a draft_info.json path works too", async () => {
		const file = makeDraft(join(temp, "d2"));
		const { code, out } = await cli(["--json", "capcut", "resources", file]);
		expect(code).toBe(1);
		const json = JSON.parse(out.join(""));
		expect(json.ok).toBe(false);
		expect(json.counts["not-supported"]).toBe(2);
		expect(json.records).toHaveLength(4);
		expect(json.unclassified).toBe(1);
	});

	test("enabled tracking needs usable boxes in the draft even when data_path is set", async () => {
		const root = join(temp, "tracking");
		makeDraft(root, draftInfo());
		mkdirSync(join(root, "Timelines"));
		writeFileSync(
			join(root, "Timelines/project.json"),
			JSON.stringify({ main_timeline_id: "tracking-timeline" }),
		);
		const timeline = join(root, "Timelines/tracking-timeline");
		const fixture = trackingResourcesFixture();
		const tier = dirname(fixture.folder);
		const { draft: info, id, entry: active } = fixture;
		const tracker = active.trackers[0];
		if (!tracker) throw new Error("missing synthetic tracker");
		tracker.data_path = `##_draftpath_placeholder_x_##/${fixture.folder}`;
		const file = makeDraft(timeline, info);
		const status = async (input = root) => {
			const { code, out } = await cli(["--json", "capcut", "resources", input]);
			expect(code).toBe(0);
			const records = JSON.parse(out.join("")).records;
			return records.find(
				(r: { feature: string }) => r.feature === "motion-tracking",
			);
		};
		const unusable = { id, class: "not-supported" };
		expect(await status()).toMatchObject(unusable);

		const data = join(root, fixture.folder);
		mkdirSync(data, { recursive: true });
		const boxesFile = join(data, "data.json");
		writeFileSync(boxesFile, "{");
		expect(await status()).toMatchObject(unusable);
		writeFileSync(boxesFile, JSON.stringify({ data: [{ pts: 0 }] }));
		expect(await status()).toMatchObject(unusable);
		const boxes = JSON.stringify(fixture.boxes);
		writeFileSync(boxesFile, boxes);
		expect(await status(file)).toMatchObject({
			id,
			class: "rendered",
		});

		active.trackers.push({
			...tracker,
			data_path: `${tier}/missing`,
		});
		makeDraft(timeline, info);
		expect(await status()).toMatchObject(unusable);

		const outside = join(temp, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "data.json"), boxes);
		symlinkSync(outside, join(root, tier, "link"));
		for (const path of [outside, "../outside", `${tier}/link`]) {
			active.trackers = [{ ...tracker, data_path: path }];
			makeDraft(timeline, info);
			expect(await status()).toMatchObject(unusable);
		}

		active.enable_video_tracking = false;
		makeDraft(timeline, info);
		expect(await status()).toMatchObject({ id, class: "rendered" });
	});

	test("usage and missing draft are errors", async () => {
		expect((await cli(["capcut", "resources"])).code).not.toBe(0);
		expect(
			(await cli(["capcut", "resources", join(temp, "nope")])).code,
		).not.toBe(0);
		expect((await cli(["capcut", "bogus"])).code).not.toBe(0);
	});
});

describe("AC-3", () => {
	const sha = (t: string) => createHash("sha256").update(t).digest("hex");
	const clean = withoutKind(draft, "future_kind");
	const TABLE = (rows: string[]) =>
		rows.map((r) => unsupportedRow(r, "effects")).join("\n");

	/** A repository root with the table and a test set (a probe that must show face-beauty, a plain draft). */
	const repo = (tableRows: string[]) => {
		const root = mkdtempSync(join(temp, "root-"));
		mkdirSync(join(root, "docs/capcut"), { recursive: true });
		mkdirSync(join(root, "scripts/capcut-proof/testset"), { recursive: true });
		writeFileSync(join(root, "docs/capcut/unsupported.md"), TABLE(tableRows));
		writeFileSync(
			join(root, "scripts/capcut-proof/testset/testset.json"),
			JSON.stringify({
				drafts: [
					{
						tag: "unsupported-probe",
						name: "fishcut-test-unsupported-probe",
						features: ["face-beauty"],
					},
					{ tag: "plain", name: "fishcut-test-plain", features: [] },
				],
			}),
		);
		return root;
	};
	/** The CapCut folder with the two test drafts. */
	const testDrafts = (probe: unknown = clean, plain: unknown = draftInfo()) => {
		const dir = mkdtempSync(join(temp, "capcut-"));
		makeDraft(join(dir, "fishcut-test-unsupported-probe"), probe);
		makeDraft(join(dir, "fishcut-test-plain"), plain);
		process.env.FISHCUT_CAPCUT_DRAFTS = dir;
	};
	/** A snapshot that matches its manifest: 49 drafts, the first one is the given draft. */
	const snapshot = (first: unknown = clean) => {
		const root = join(temp, `snap-${Math.random().toString(16).slice(2)}`);
		const day = join(root, "2026-01-02");
		const drafts = [];
		for (let i = 0; i < 49; i++) {
			const folder = `d${String(i).padStart(2, "0")}`;
			const text = JSON.stringify(i === 0 ? first : draftInfo());
			mkdirSync(join(day, "drafts", folder), { recursive: true });
			writeFileSync(join(day, "drafts", folder, "draft_info.json"), text);
			drafts.push({
				folder,
				last_modified_app_version: i === 1 ? "9.8.0" : "8.5.0",
				files: {
					"draft_info.json": {
						sha256: sha(text),
						bytes: Buffer.byteLength(text),
					},
				},
			});
		}
		writeFileSync(
			join(day, "manifest.json"),
			JSON.stringify({ draft_count: 49, drafts }),
		);
		process.env.FISHCUT_CAPCUT_SNAPSHOT_DIR = root;
		return root;
	};
	const context = (root: string): AcContext => ({
		root,
		runDir: temp,
		run: async () => ({
			code: 0,
			stdout: "",
			stderr: "",
			timedOut: false,
			ms: 1,
		}),
		skipProof: false,
	});
	const drafts0 = process.env.FISHCUT_CAPCUT_DRAFTS;
	afterAll(() => {
		if (drafts0 === undefined) delete process.env.FISHCUT_CAPCUT_DRAFTS;
		else process.env.FISHCUT_CAPCUT_DRAFTS = drafts0;
	});

	test("passes with the numbers when every not-supported record has a table row and the probe shows its features", async () => {
		snapshot();
		testDrafts();
		const r = await ac3(context(repo(["face-beauty"])));
		expect(r.summary).toContain(
			"snapshot_files_verified=49 drafts=49 rendered=1 local-cache=0 user-media=1 not-supported=1 unclassified=0 dangling=0 test_drafts=2",
		);
		expect(r.pass).toBe(true);
	});

	test("the report lists every not-supported entry with its draft, kind, reason and a per-kind total", async () => {
		snapshot();
		testDrafts();
		const r = await ac3(context(repo(["face-beauty"])));
		const detail = r.detail as {
			not_supported: {
				draft: string;
				kind: string;
				feature: string;
				reason: string;
			}[];
			by_kind: { [k: string]: number };
		};
		expect(detail.not_supported).toHaveLength(1);
		expect(
			detail.not_supported.every((e) => e.draft === "d00" && e.reason !== ""),
		).toBe(true);
		expect(Object.values(detail.by_kind).reduce((a, b) => a + b, 0)).toBe(1);
	});

	test("fails and names the not-supported record that has no row in unsupported.md", async () => {
		snapshot();
		testDrafts();
		const r = await ac3(context(repo(["unmapped"])));
		expect(r.pass).toBe(false);
		expect(r.summary).toContain(
			"not-supported without a row in docs/capcut/unsupported.md",
		);
		expect(r.summary).toContain("face-beauty");
	});

	test("the probe without its expected features fails", async () => {
		snapshot();
		testDrafts(draftInfo());
		const r = await ac3(context(repo(["face-beauty"])));
		expect(r.pass).toBe(false);
		expect(r.summary).toContain(
			"lacks the expected not-supported features face-beauty",
		);
	});

	test("fails when there is no snapshot or no unsupported.md", async () => {
		process.env.FISHCUT_CAPCUT_SNAPSHOT_DIR = join(temp, "nowhere");
		expect((await ac3(context(repo([])))).summary).toContain("no snapshot");
		snapshot();
		const bare = mkdtempSync(join(temp, "bare-"));
		expect((await ac3(context(bare))).summary).toContain(
			"unsupported.md is missing",
		);
	});
});

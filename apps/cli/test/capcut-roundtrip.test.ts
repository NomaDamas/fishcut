// AC-1 on a snapshot of the committed synthetic drafts (plainly fake): both stages, the numbers line, and what fails it.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { writeSyntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { ac1 } from "../src/capcut-proof/ac-1.ts";
import type { AcContext } from "../src/capcut-proof/types.ts";
import { roundTripAll } from "../src/capcut-roundtrip.ts";

const REPO = resolve(import.meta.dir, "../../..");
const temp = mkdtempSync(join(tmpdir(), "capcut-rt-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const ctx = { root: REPO, runDir: temp } as unknown as AcContext;

/** 49 drafts (the synthetic ones and copies of the first), one saved by 9.8.0. */
function fill(drafts: string): void {
	writeSyntheticDrafts(drafts);
	const copies = 49 - readdirSync(drafts).length;
	for (let i = 0; i < copies; i++)
		cpSync(
			join(drafts, "synthetic-basic"),
			join(drafts, `copy-${String(i).padStart(2, "0")}`),
			{
				recursive: true,
			},
		);
}

const walk = (dir: string): string[] =>
	readdirSync(dir).flatMap((n) =>
		statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)],
	);

/** The manifest of what is on disk now (written after any change the test makes). */
function seal(snap: string): void {
	const drafts = readdirSync(join(snap, "drafts"))
		.filter((n) => statSync(join(snap, "drafts", n)).isDirectory())
		.map((folder, i) => ({
			folder,
			last_modified_app_version: i === 0 ? "9.8.0" : "8.5.0",
			files: Object.fromEntries(
				walk(join(snap, "drafts", folder)).map((f) => {
					const bytes = readFileSync(f);
					return [
						relative(join(snap, "drafts", folder), f),
						{
							sha256: createHash("sha256").update(bytes).digest("hex"),
							bytes: bytes.length,
						},
					];
				}),
			),
		}));
	writeFileSync(
		join(snap, "manifest.json"),
		JSON.stringify({ draft_count: drafts.length, drafts }),
	);
}

describe("AC-1", () => {
	const snap = join(temp, "snapshots/2099-01-01");
	mkdirSync(join(snap, "drafts"), { recursive: true });
	fill(join(snap, "drafts"));
	seal(snap);

	test("raw and core stage: 0 changed, 0 lost fields, over the snapshot and the committed synthetic drafts", async () => {
		process.env.FISHCUT_CAPCUT_SNAPSHOT_DIR = join(temp, "snapshots");
		const t = roundTripAll(join(snap, "drafts"), "core");
		expect(t).toMatchObject({
			drafts: 49,
			changed: 0,
			lostFields: 0,
			errors: 0,
			mirrored: 49,
		});
		const r = await ac1(ctx);
		expect(r.summary).toMatch(
			/^stages=raw\+core snapshot_files_verified=\d+ saved_by_9\.8\+=1 drafts=49 synthetic=3 files=\d+ changed=0 lost_fields=0 canonical_only=0 unsafe_numbers=0 no_codec=0 errors=0$/,
		);
		expect(r.pass).toBe(true);
	});

	test("a draft the core stage cannot hold fails the item and names the stage", async () => {
		const s2 = join(temp, "s2");
		mkdirSync(join(s2, "2099-01-01/drafts"), { recursive: true });
		fill(join(s2, "2099-01-01/drafts"));
		// a draft whose canvas is gone: the reader accepts it, the core stage refuses it
		const file = join(s2, "2099-01-01/drafts/synthetic-basic/draft_info.json");
		const broken = readFileSync(file, "utf8").replace(
			'"canvas_config":',
			'"canvas_config_x":',
		);
		for (const f of [
			file,
			join(
				s2,
				`2099-01-01/drafts/synthetic-basic/Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json`,
			),
		])
			writeFileSync(f, broken);
		seal(join(s2, "2099-01-01"));
		process.env.FISHCUT_CAPCUT_SNAPSHOT_DIR = s2;
		const r = await ac1(ctx);
		expect(r.pass).toBe(false);
		expect(r.summary).toMatch(
			/^round trip differs \(raw: changed=0 lost_fields=0 errors=0; core: .*errors=\d+\)/,
		);
	});

	test("no snapshot fails with where to make one", async () => {
		process.env.FISHCUT_CAPCUT_SNAPSHOT_DIR = join(temp, "none");
		const r = await ac1(ctx);
		expect(r.pass).toBe(false);
		expect(r.summary).toContain("no snapshot with manifest.json");
	});
});

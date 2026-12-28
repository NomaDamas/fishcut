// 살펴본 컷 (#2542): which cuts a tool result showed the agent, what the conversation's state says of them, and the picture
// of one. A cut is asked for by its number, so no request names a file. The 분석 묶음 is made up.
import { afterAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createDocument } from "@fishcut/core/document";
import { BREAKDOWN } from "../../../packages/core/test/synthetic-analysis-record.ts";
import type { ApiError } from "../src/errors.ts";
import {
	cutPictureResponse,
	cutsInResult,
	lookedCuts,
} from "../src/looked-cuts.ts";
import type { Project } from "../src/project.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "fishcutcuts.")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const JPEG = Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.alloc(32)]);

let made = 0;
function setup() {
	const dir = join(root, `${made++}`);
	const bundle = join(dir, "analysis/references/ref/rea-video");
	const put = (path: string, bytes: string | Buffer) => {
		mkdirSync(dirname(join(bundle, path)), { recursive: true });
		writeFileSync(join(bundle, path), bytes);
	};
	put("breakdown.json", JSON.stringify(BREAKDOWN));
	put("shots/shot_002_first.jpg", JPEG);
	const asset = (id: string, kind: string) => ({ id, kind, props: {} });
	const project = {
		dir,
		id: "p 1",
		doc: {
			...createDocument({ name: "fixture" }),
			assets: [asset("ref", "reference"), asset("clip", "video")],
		},
	} as unknown as Project;
	return { dir, bundle, put, project };
}

test("the cuts come from the pictures of the reference tools and of nothing else", () => {
	const pictures = [
		"shots/shot_002_strip.jpg",
		"shots/shot_002.jpg",
		"shots/shot_011.jpg",
		"survey/window_003.jpg",
		"shots/../shot_004.jpg",
		"shots/shot_000.jpg",
		7,
		null,
	];
	expect(
		cutsInResult("reference_questions", { reference_id: "ref", pictures }),
	).toEqual([
		{ reference_id: "ref", cut: 2 },
		{ reference_id: "ref", cut: 11 },
	]);
	// reference_look says the size of each
	expect(
		cutsInResult("reference_look", {
			reference_id: "ref",
			pictures: [{ path: "shots/shot_005_last.jpg", width: 10, height: 10 }],
		}),
	).toEqual([{ reference_id: "ref", cut: 5 }]);
	expect(cutsInResult("read", { reference_id: "ref", pictures })).toEqual([]);
	// a journal is a file on disk
	for (const details of [
		undefined,
		null,
		"text",
		{ pictures },
		{ reference_id: 3, pictures },
		{ reference_id: "ref", pictures: "shots/shot_002.jpg" },
	])
		expect(cutsInResult("reference_answer", details)).toEqual([]);
});

test("a cut is shown once with its number, the daemon's address and its 제작 방식 as the record has it now", () => {
	const { bundle, put, project } = setup();
	const looked = [
		{ reference_id: "ref", cut: 2 },
		{ reference_id: "ref", cut: 5 },
		{ reference_id: "ref", cut: 2 },
		{ reference_id: "ref", cut: 99 },
		{ reference_id: "../x", cut: 1 },
	];
	const of = (cut: number) => `/api/projects/p%201/references/ref/cuts/${cut}`;
	expect(lookedCuts(project, looked)).toEqual([
		{ cut: 2, url: of(2), label: "실사" },
		{ cut: 5, url: of(5), label: "실사" },
		{ cut: 99, url: of(99), label: null },
		{
			cut: 1,
			url: "/api/projects/p%201/references/..%2Fx/cuts/1",
			label: null,
		},
	]);
	const labels = () => lookedCuts(project, looked).map(({ label }) => label);
	// a review changes the record while the conversation goes on
	put(
		"breakdown.json",
		JSON.stringify({
			...BREAKDOWN,
			shots: BREAKDOWN.shots.map((s) => ({
				...s,
				base: { ...s.base, label: s.index === 2 ? "cg_3d" : "no_such_kind" },
			})),
		}),
	);
	utimesSync(join(bundle, "breakdown.json"), 1, 1);
	expect(labels()).toEqual(["3D", null, null, null]);
	rmSync(join(bundle, "breakdown.json"));
	expect(labels()).toEqual([null, null, null, null]);
});

test("a cut's 제작 방식 is the one the 판독 answer decides, and a kind nobody settled is not shown", () => {
	const { put, project } = setup();
	// the tools read code; what an agent saw in the pictures is the review's `raw_probs`
	const seen = (index: number, raw_probs?: { [kind: string]: number }) => ({
		...BREAKDOWN.shots[index - 1],
		base: { label: "code_render", confidence: 0.6, decided_by: "fused_agent" },
		deterministic: { probs: { code_render: 0.79 } },
		...(raw_probs && { review: { raw_probs } }),
	});
	put(
		"breakdown.json",
		JSON.stringify({
			...BREAKDOWN,
			shots: [
				seen(1, { screen_capture: 0.75, code_render: 0.25 }),
				seen(2, { screen_capture: 0.55, code_render: 0.45 }),
				seen(3, { code_render: 0.9, screen_capture: 0.1 }),
			],
		}),
	);
	const looked = [1, 2, 3].map((cut) => ({ reference_id: "ref", cut }));
	expect(lookedCuts(project, looked).map(({ label }) => label)).toEqual([
		"화면 녹화",
		null,
		"코드 화면",
	]);
});

test("the picture is the cut's first frame; anything else is not found", async () => {
	const { dir, bundle, put, project } = setup();
	const res = cutPictureResponse(project, "ref", "2");
	expect(res.headers.get("content-type")).toBe("image/jpeg");
	expect(res.headers.get("x-content-type-options")).toBe("nosniff");
	expect(res.headers.get("cache-control")).toBe("no-store");
	expect(Buffer.from(await res.arrayBuffer())).toEqual(JPEG);

	const refused = (reference: string, cut: string) => {
		try {
			cutPictureResponse(project, reference, cut);
		} catch (error) {
			return (error as ApiError).status;
		}
		throw new Error(`${reference} ${cut} was answered`);
	};
	put("shots/shot_004_first.jpg", "<svg onload=alert(1)>");
	for (const cut of ["3", "4", "0", "02", "2_strip", "2.jpg", "../2", ""])
		expect(refused("ref", cut), cut).toBe(404);
	for (const reference of ["clip", "nobody", "../ref"])
		expect(refused(reference, "2"), reference).toBe(404);
	// a folder that holds a way outside is refused whole by the one entrance (analysis-bundle.ts)
	writeFileSync(join(dir, "outside.jpg"), JPEG);
	symlinkSync(
		join(dir, "outside.jpg"),
		join(bundle, "shots/shot_003_first.jpg"),
	);
	for (const cut of ["2", "3"]) expect(refused("ref", cut), cut).toBe(400);
});

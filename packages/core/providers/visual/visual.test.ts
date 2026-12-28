// VisualStage3d: 3D stage outline checks, the shipped provider and model, and the Blender + Unity program side
// (stage3d-cli.ts) against a stub `fishcut` that writes clips and a manifest the way render.sh --alpha does.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import { createDefaultProviders } from "../setup.ts";
import { BlenderEeveeProvider, STAGE3D_CLI } from "./blender-kit.ts";
import { BlenderUnityProvider } from "./blender-unity.ts";
import { framesToUs, isCutId, stage3dOutline } from "./types.ts";

const BAD_IDS = [
	"../evil",
	"-rf",
	"a/b",
	"$(x)",
	"a.b",
	"--out=/tmp",
	"",
	"x".repeat(65),
];

const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "fc-visual."));
	dirs.push(d);
	return d;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("stage3d outline", () => {
	test("reads ids, frames, fps and size", () => {
		expect(
			stage3dOutline({
				w: 216,
				h: 384,
				cuts: [{ id: "a", frames: 8, prop: "mug" }],
			}),
		).toEqual({
			fps: 30,
			w: 216,
			h: 384,
			cuts: [{ id: "a", frames: 8 }],
		});
		expect(framesToUs(8, 30)).toBe(266_667);
	});

	test.each([
		[null, "not an object"],
		[{ w: 0, h: 9, cuts: [{ id: "a", frames: 1 }] }, "w must be"],
		[{ w: 9, h: 9, cuts: [] }, "non-empty list"],
		[{ w: 9, h: 9, cuts: [{ frames: 1 }] }, "must match"],
		[{ w: 9, h: 9, cuts: [{ id: "a", frames: 1.5 }] }, "frames must be"],
		[
			{
				w: 9,
				h: 9,
				cuts: [
					{ id: "a", frames: 1 },
					{ id: "a", frames: 2 },
				],
			},
			"repeats",
		],
	])("refuses %j", (stage3d, message) => {
		expect(() => stage3dOutline(stage3d)).toThrow(message);
	});

	test.each(BAD_IDS)("refuses the cut id %j (path or option)", (id) => {
		expect(isCutId(id)).toBe(false);
		expect(() =>
			stage3dOutline({ w: 9, h: 9, cuts: [{ id, frames: 1 }] }),
		).toThrow("must match");
	});

	test("takes plain ids", () => {
		for (const id of ["a", "X01_mug_domino", "c-2", "_x"])
			expect(isCutId(id)).toBe(true);
	});
});

describe("shipped provider", () => {
	test("new kit cuts default to EEVEE while the recorded Unity model stays available by id", () => {
		const set = createDefaultProviders();
		for (const lang of ["ko", "en"]) {
			const model = set.catalog.pick(CAPABILITIES.visualStage3d, lang);
			expect(model?.id).toBe("blocks-eevee");
			expect(model?.served_by).toBe("blender-eevee");
			expect(
				set.registry.require(
					model?.served_by ?? "",
					CAPABILITIES.visualStage3d,
				),
			).toBeInstanceOf(BlenderEeveeProvider);
		}
		const model = set.catalog.get("blocks-kit");
		expect(model?.served_by).toBe("blender-unity");
		expect(
			set.registry.require(model?.served_by ?? "", CAPABILITIES.visualStage3d),
		).toBeInstanceOf(BlenderUnityProvider);
	});
});

describe("stage3d-cli.ts (program side of blender-unity)", () => {
	test("runs fishcut 3d render --alpha --manifest and maps the manifest to cuts", async () => {
		const root = temp();
		const calls = join(root, "calls.txt");
		// stub: record argv, write <out>/<id>.webm for the --only ids and the manifest render.sh would write
		writeFileSync(
			join(root, "fishcut"),
			`#!/usr/bin/env bash
echo "$@" >> "${calls}"
stage3d=$3; shift 3; out="" manifest="" only=()
while [ $# -gt 0 ]; do case "$1" in --out) out=$2; shift 2;; --manifest) manifest=$2; shift 2;; --build|--alpha) [ "$1" = --build ] && shift; shift;; --only=*) only+=("\${1#--only=}"); shift;; *) shift;; esac; done
mkdir -p "$out"; cuts=""
for id in "\${only[@]}"; do printf 'clip-%s' "$id" > "$out/$id.webm"; echo "[shots] $id ok 0.1s"
  sum=$(shasum -a 256 "$out/$id.webm" | cut -d' ' -f1)
  cuts="$cuts\${cuts:+,}{\\"id\\":\\"$id\\",\\"frames\\":8,\\"fps\\":30,\\"w\\":64,\\"h\\":96,\\"file\\":\\"$id.webm\\",\\"format\\":\\"webm\\",\\"alpha\\":true,\\"sha256\\":\\"$sum\\",\\"recipe\\":\\"r-$id\\"}"
done
printf '{"version":1,"cuts":[%s]}' "$cuts" > "$manifest"
`,
		);
		chmodSync(join(root, "fishcut"), 0o755);
		const work = temp();
		const out = join(temp(), "clips");
		const request = join(work, "stage3d.request.json");
		const result = join(work, "stage3d.result.json");
		const stage3d = {
			w: 64,
			h: 96,
			fps: 30,
			cuts: [
				{ id: "a", frames: 8 },
				{ id: "b", frames: 8 },
			],
		};
		writeFileSync(
			request,
			JSON.stringify({
				stage3d,
				only: ["b"],
				out,
				build: join(work, "build"),
				root,
			}),
		);
		const proc = Bun.spawn(["bun", STAGE3D_CLI, request, result], {
			stdout: "pipe",
			stderr: "pipe",
		});
		const stdout = await new Response(proc.stdout).text();
		expect(await proc.exited).toBe(0);
		expect(stdout).toContain('{"progress":0.9');
		const argv = readFileSync(calls, "utf8").trim().split(" ");
		expect(argv.slice(0, 2)).toEqual(["3d", "render"]);
		expect(
			argv.slice(argv.indexOf("--renderer"), argv.indexOf("--renderer") + 2),
		).toEqual(["--renderer", "unity"]);
		expect(argv).toContain("--alpha");
		expect(argv.slice(-1)).toEqual(["--only=b"]);
		expect(
			JSON.parse(readFileSync(join(work, "stage3d.json"), "utf8")),
		).toEqual(stage3d);
		const r = JSON.parse(readFileSync(result, "utf8"));
		expect(r.cuts).toEqual([
			{
				id: "b",
				file: join(out, "b.webm"),
				frames: 8,
				fps: 30,
				w: 64,
				h: 96,
				duration_us: 266_667,
				alpha: true,
				sha256: createHash("sha256").update("clip-b").digest("hex"),
				bytes: 6,
				recipe: "r-b",
			},
		]);
	});

	test.each(["../evil", "-rf", "a/b", "$(x)"])(
		"refuses the cut id %j before it runs fishcut or writes a file",
		async (bad) => {
			const root = temp();
			const calls = join(root, "calls.txt");
			writeFileSync(
				join(root, "fishcut"),
				`#!/bin/sh\necho "$@" >> "${calls}"\n`,
			);
			chmodSync(join(root, "fishcut"), 0o755);
			const work = temp();
			const outParent = temp();
			const request = join(work, "stage3d.request.json");
			for (const stage3d of [
				{ w: 9, h: 9, cuts: [{ id: bad, frames: 1 }] },
				{ w: 9, h: 9, cuts: [{ id: "ok", frames: 1 }] },
			]) {
				writeFileSync(
					request,
					JSON.stringify({
						stage3d,
						only: stage3d.cuts[0]?.id === "ok" ? [bad] : [],
						out: join(outParent, "clips"),
						build: join(work, "build"),
						root,
					}),
				);
				const proc = Bun.spawn(
					["bun", STAGE3D_CLI, request, join(work, "r.json")],
					{
						stdout: "pipe",
						stderr: "pipe",
					},
				);
				expect(await proc.exited).not.toBe(0);
				expect(await new Response(proc.stderr).text()).toMatch(
					/must match|not a valid cut id/,
				);
			}
			expect(existsSync(calls)).toBe(false);
			expect(readdirSync(outParent)).toEqual([]);
			expect(readdirSync(work).sort()).toEqual(["stage3d.request.json"]);
		},
	);
});

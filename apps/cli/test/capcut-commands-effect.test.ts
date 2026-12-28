import "./capcut-edit-env.ts";
import { afterAll, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	videoEffectsOf,
	withVideoEffect,
} from "@fishcut/core/capcut/proof-drafts";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { findElectron } from "../../server/src/export/electron.ts";
import { run } from "../src/cli.ts";
import { cleanup, REPO, startDaemon, tempDir } from "./helpers.ts";

const root = tempDir("fc-effect.");
const priorCache = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
const cache = join(root, "User Data");
afterAll(() => {
	if (priorCache === undefined) delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = priorCache;
	cleanup(root);
});
const resource = "fake-video-effect";
const bundle = join(cache, "Cache/effect", resource, "synthetic-bundle");
mkdirSync(bundle, { recursive: true });
writeFileSync(
	join(bundle, "config.json"),
	JSON.stringify({
		name: "Synthetic catalogue effect",
		effect: { Link: [{ path: "fake-effect" }] },
	}),
);
writeFileSync(
	join(bundle, "extra.json"),
	JSON.stringify({
		setting: {
			effect_adjust_params: [
				{ effect_key: "synthetic_strength", default: 0.4 },
				{ effect_key: "synthetic_speed", default: 0.3333333333 },
			],
		},
	}),
);
writeFileSync(join(bundle, "fake-effect"), "synthetic content");
function active(draft: string): string {
	return join(draft, readDraftFolder(draft).timelinePath);
}

function makeDraft(
	name: string,
	options?: Parameters<typeof withVideoEffect>[1],
): string {
	const draft = join(root, name);
	cpSync(join(REPO, "packages/core/capcut/fixtures/synthetic-empty"), draft, {
		recursive: true,
	});
	if (options) {
		const path = active(draft);
		const raw = JSON.stringify(
			withVideoEffect(JSON.parse(readFileSync(path, "utf8")), options),
		);
		writeFileSync(path, raw);
		writeFileSync(join(draft, "draft_info.json"), raw);
	}
	return draft;
}

async function cli(...args: string[]) {
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = cache;
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args, "--json"], {
		out: (line) => out.push(line),
		err: (line) => err.push(line),
		stdin: async () => "",
		cwd: root,
	});
	return { code, result: JSON.parse(out.join("\n")), stderr: err.join("\n") };
}

function add(draft: string, out: string, ...flags: string[]) {
	return cli(
		"effect",
		"add",
		draft,
		"--resource",
		resource,
		"--at",
		"200ms",
		"--duration",
		"100ms",
		"--out",
		out,
		...flags,
	);
}

test("[feature: video-effect] a cached default effect writes from a chosen donor with fresh links, independent history and unchanged inputs", async () => {
	const source = makeDraft("source");
	const donor = makeDraft("donor", {
		resource,
		path: bundle,
		variant: "float32",
	});
	const sourceBefore = readFileSync(active(source), "utf8");
	const donorBefore = readFileSync(active(donor), "utf8");
	const out = join(root, "copied");
	const preview = await add(source, out, "--donor", donor, "--dry-run");
	expect(preview.result).toMatchObject({
		ok: true,
		changed: true,
		dry_run: true,
	});
	expect(existsSync(out)).toBe(false);
	const write = await cli(
		"effect",
		"add",
		source,
		"--resource",
		resource,
		"--at",
		"200ms",
		"--duration",
		"100ms",
		"--out",
		out,
		"--donor",
		donor,
	);
	expect(write.result).toMatchObject({
		ok: true,
		changed: true,
		verified: true,
		warnings: [expect.stringContaining("does not render")],
	});
	const written = readFileSync(active(out), "utf8");
	const effect = videoEffectsOf(JSON.parse(written));
	const old = videoEffectsOf(JSON.parse(donorBefore));
	expect(readFileSync(join(out, "draft_info.json"), "utf8")).toBe(written);
	expect(effect.tracks).toHaveLength(1);
	expect(effect.entries).toHaveLength(1);
	expect(effect.entries[0]).toMatchObject({
		request_id: "",
		name: old.entries[0]?.name,
		category_id: old.entries[0]?.category_id,
		category_name: old.entries[0]?.category_name,
		path: realpathSync(bundle),
	});
	expect(effect.entries[0]).not.toHaveProperty("future_test_field");
	expect(effect.entries[0]?.adjust_params).toEqual([
		{
			name: "synthetic_speed",
			default_value: 0.3333333333,
			value: 0.3333333333,
		},
		{
			name: "synthetic_strength",
			default_value: Math.fround(0.4),
			value: Math.fround(0.4),
		},
	]);
	expect(effect.entries[0]?.id).not.toBe(old.entries[0]?.id);
	expect(effect.tracks[0]?.id).not.toBe(old.tracks[0]?.id);
	expect(effect.tracks[0]?.segments[0]).toMatchObject({
		assetId: effect.entries[0]?.id,
		source_timerange: null,
		target_timerange: { start: 200_000, duration: 100_000 },
		extraRefs: [],
		clip: null,
		render_index: 11001,
		desc: "",
		lumi_occlusion: null,
	});
	expect(effect.tracks[0]?.segments[0]).not.toHaveProperty(
		"future_segment_field",
	);
	expect(effect.tracks[0]?.segments[0]?.id).not.toBe(
		old.tracks[0]?.segments[0]?.id,
	);
	expect((await cli("undo", out, "--in-place")).result).toMatchObject({
		ok: true,
	});
	expect(
		videoEffectsOf(JSON.parse(readFileSync(active(out), "utf8"))).entries,
	).toHaveLength(0);
	expect((await cli("redo", out, "--in-place")).result).toMatchObject({
		ok: true,
	});
	expect(videoEffectsOf(JSON.parse(readFileSync(active(out), "utf8")))).toEqual(
		effect,
	);
	expect(readFileSync(active(source), "utf8")).toBe(sourceBefore);
	expect(readFileSync(active(donor), "utf8")).toBe(donorBefore);
});

test("a draft can donate its own effect to a requested effect track without sharing asset ids", async () => {
	const source = makeDraft("self", { resource, path: bundle });
	const before = readFileSync(active(source), "utf8");
	const out = join(root, "self-copy");
	const effect = videoEffectsOf(JSON.parse(before));
	expect(
		(await add(source, out, "--track", String(effect.tracks[0]?.id))).result,
	).toMatchObject({ ok: true, verified: true });
	const written = videoEffectsOf(JSON.parse(readFileSync(active(out), "utf8")));
	expect(written.entries).toHaveLength(2);
	expect(written.entries[0]).toEqual(effect.entries[0]);
	expect(written.tracks).toHaveLength(1);
	expect(written.tracks[0]?.segments[1]).toMatchObject({ render_index: 11002 });
	expect(readFileSync(active(source), "utf8")).toBe(before);
});

test("candidate selection uses a linked effect and refuses distinct compatible cache bundles", async () => {
	const source = makeDraft("candidate-source");
	const orphan = makeDraft("orphan-first", {
		resource,
		path: bundle,
		variant: "orphan-first",
	});
	expect(
		(await add(source, join(root, "after-orphan"), "--donor", orphan)).result,
	).toMatchObject({ ok: true, verified: true });

	const alternatePath = join(cache, "Cache/effect", resource, "second-version");
	cpSync(bundle, alternatePath, { recursive: true });
	const ambiguous = makeDraft("ambiguous-donor", {
		resource,
		path: bundle,
		alternatePath,
	});
	const out = join(root, "ambiguous-out");
	expect((await add(source, out, "--donor", ambiguous)).result).toMatchObject({
		ok: false,
		error: {
			code: "bad_request",
			message: expect.stringContaining("multiple compatible cache bundles"),
		},
	});
	expect(existsSync(out)).toBe(false);
});

test("unverified effects, cache and ranges are refused before a draft is written", async () => {
	const source = makeDraft("invalid-target");
	const original = readFileSync(active(source), "utf8");
	const target = join(root, "refused");
	const refusal = async (
		fragment: string,
		result: ReturnType<typeof cli>,
		code = "bad_request",
	) => {
		const actual = await result;
		expect(actual.code).toBe(1);
		expect(actual.result.error.code).toBe(code);
		expect(actual.result.error.message).toContain(fragment);
		expect(existsSync(target)).toBe(false);
		expect(readFileSync(active(source), "utf8")).toBe(original);
	};
	await refusal("cache alone", add(source, target), "needs_mapping");
	const wrongVersion = makeDraft("older-target");
	const olderInfo = readFileSync(active(wrongVersion), "utf8").replaceAll(
		"193.0.0",
		"191.0.0",
	);
	writeFileSync(active(wrongVersion), olderInfo);
	writeFileSync(join(wrongVersion, "draft_info.json"), olderInfo);
	await refusal(
		"target needs a CapCut 9.8.0",
		add(wrongVersion, target),
		"needs_mapping",
	);
	expect(readFileSync(active(wrongVersion), "utf8")).toBe(olderInfo);
	await refusal(
		"--resource",
		cli(
			"effect",
			"add",
			source,
			"--resource",
			"../bad",
			"--at",
			"0s",
			"--duration",
			"1s",
			"--out",
			target,
		),
		"usage",
	);
	await refusal(
		"nonnegative start",
		cli(
			"effect",
			"add",
			source,
			"--resource",
			resource,
			"--at=-1s",
			"--duration",
			"1s",
			"--out",
			target,
		),
		"usage",
	);
	await refusal(
		"positive duration",
		cli(
			"effect",
			"add",
			source,
			"--resource",
			resource,
			"--at",
			"0s",
			"--duration",
			"0s",
			"--out",
			target,
		),
		"usage",
	);
	await refusal(
		"not-supported",
		add(
			source,
			target,
			"--donor",
			makeDraft("missing", { path: join(bundle, "missing"), resource }),
		),
		"not_found",
	);
	const nonexistentAlias = `${bundle}/unused/..`;
	await refusal(
		"not-supported",
		add(
			source,
			target,
			"--donor",
			makeDraft("missing-raw-cache-path", { resource, path: nonexistentAlias }),
		),
		"not_found",
	);
	const incomplete = join(cache, "Cache/effect", resource, "incomplete");
	mkdirSync(incomplete);
	writeFileSync(
		join(incomplete, "config.json"),
		JSON.stringify({ effect: { Link: [{ path: "missing-effect" }] } }),
	);
	const missingFiles = makeDraft("incomplete", { resource, path: incomplete });
	await refusal(
		"missing or invalid effect files",
		add(source, target, "--donor", missingFiles),
	);
	for (const [variant, message] of [
		["duplicate", "duplicate asset id"],
		["unlinked", "exactly one"],
		["active", "standalone"],
		["missing-default", "do not match"],
		["adjusted", "do not match"],
		["bad-link", "unsupported links"],
		["shared-link", "secondary segment reference"],
		["nondefault-segment", "unsupported links"],
		["non-string-metadata", "display name and category"],
	] as const) {
		const donor = makeDraft(variant, { resource, path: bundle, variant });
		await refusal(message, add(source, target, "--donor", donor));
	}
});

let electronReady = true;
try {
	findElectron();
} catch (e) {
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
	electronReady = false;
}

test.skipIf(!electronReady)(
	"a written effect draft renders its video and reports the undrawn effect",
	async () => {
		const daemon = await startDaemon(root, {
			FISHCUT_CAPCUT_CACHE_ROOTS: cache,
		});
		try {
			const invoke = async (...args: string[]) => {
				const proc = Bun.spawn(
					[
						join(REPO, "fishcut"),
						"--data-dir",
						daemon.dataDir,
						"--socket",
						daemon.socket,
						"capcut",
						...args,
						"--json",
					],
					{
						env: { ...process.env, FISHCUT_CAPCUT_CACHE_ROOTS: cache },
						cwd: root,
						stdout: "pipe",
						stderr: "pipe",
					},
				);
				const [stdout, stderr, code] = await Promise.all([
					new Response(proc.stdout).text(),
					new Response(proc.stderr).text(),
					proc.exited,
				]);
				if (code !== 0) throw new Error(stdout || stderr);
				return JSON.parse(stdout);
			};
			const clip = join(root, "base.mp4");
			const fixture = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"testsrc2=size=160x96:rate=30",
				"-t",
				"0.5",
				"-c:v",
				"libx264",
				"-pix_fmt",
				"yuv420p",
				clip,
			]);
			expect(fixture.exitCode).toBe(0);
			const empty = makeDraft("smoke-empty");
			const sized = join(root, "smoke-sized");
			const donor = makeDraft("smoke-donor", { resource, path: bundle });
			const source = join(root, "smoke-source");
			const draft = join(root, "smoke-effect");
			expect(
				await invoke(
					"canvas",
					"set",
					empty,
					"--size",
					"160x96",
					"--out",
					sized,
				),
			).toMatchObject({ ok: true });
			expect(
				await invoke(
					"insert",
					sized,
					"--clip",
					clip,
					"--at",
					"0s",
					"--out",
					source,
				),
			).toMatchObject({ ok: true });
			expect(
				await invoke(
					"effect",
					"add",
					source,
					"--resource",
					resource,
					"--donor",
					donor,
					"--at",
					"0s",
					"--duration",
					"0.5s",
					"--out",
					draft,
				),
			).toMatchObject({ ok: true, verified: true });
			const rendered = join(root, "effect-smoke.mp4");
			expect(
				await invoke("render", draft, "--out", rendered, "--no-start"),
			).toMatchObject({
				ok: true,
				has_limitations: true,
				frames: 15,
				unclassified: 0,
				dangling: 0,
				not_drawn: [
					expect.objectContaining({
						what: expect.stringContaining("Fishcut does not render it"),
					}),
				],
			});
			const probe = Bun.spawnSync([
				FFPROBE,
				"-v",
				"error",
				"-select_streams",
				"v:0",
				"-show_entries",
				"stream=codec_name,width,height",
				"-of",
				"json",
				rendered,
			]);
			expect(probe.exitCode).toBe(0);
			expect(JSON.parse(probe.stdout.toString())).toMatchObject({
				streams: [{ codec_name: "h264", width: 160, height: 96 }],
			});
		} finally {
			await daemon.stop();
		}
	},
	30_000,
);

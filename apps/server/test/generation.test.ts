import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "@fishcut/core/kernel";
import type { ModelPrice } from "@fishcut/core/providers";
import { imageStylePrompt } from "@fishcut/core/templates/image-style";
import { estimatedCostText } from "../../web/src/widgets/generation/lib/generation.ts";
import { Daemon } from "../src/daemon.ts";

let root: string;
let daemon: Daemon;
let projectId: string;
const previous = process.env.FISHCUT_PROVIDER_MODULES;
// biome-ignore lint/suspicious/noExplicitAny: HTTP JSON is inspected in integration assertions.
type Answer = { status: number; body: any };
async function call(path: string, body?: unknown): Promise<Answer> {
	const res = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined
			? {
					body: JSON.stringify(body),
					headers: { "content-type": "application/json" },
				}
			: {}),
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: res.status, body: await res.json() };
}
const p = (tail = "") => `/api/projects/${projectId}${tail}`;
async function run(type: string, params: object) {
	const started = await call(p("/jobs"), { type, params });
	expect(started.status).toBe(200);
	for (let n = 0; n < 30; n++) {
		const job = (await call(`/api/jobs/${started.body.job.id}?wait=2`)).body
			.job;
		if (!["queued", "running"].includes(job.status)) return job;
	}
	throw new Error("generation timeout");
}
beforeAll(async () => {
	root = mkdtempSync("/tmp/fc-generate-");
	process.env.FISHCUT_PROVIDER_MODULES = join(
		import.meta.dir,
		"fixtures/generation-provider.ts",
	);
	daemon = new Daemon({
		dataDir: join(root, "data"),
		workspaceRoot: join(root, "workspace"),
		projectsRoot: join(root, "managed-projects"),
		gitSha: "test",
	});
	daemon.start();
	projectId = (
		await call("/api/projects/open", {
			path: join(root, "managed-projects", "project"),
			create: true,
			name: "generation",
		})
	).body.project.id;
});
afterAll(async () => {
	await daemon.stop();
	if (previous === undefined) delete process.env.FISHCUT_PROVIDER_MODULES;
	else process.env.FISHCUT_PROVIDER_MODULES = previous;
	rmSync(root, { recursive: true, force: true });
});

test("standalone generation registers playable assets with their recipe, can insert and undo", async () => {
	for (const [type, params, kind] of [
		[
			"speech.generate",
			{
				text: "Hello there",
				model: "fake-tts-model",
				voice: "x",
				language: "en",
			},
			"audio",
		],
		["music.generate", { prompt: "tone", model: "fixture-music" }, "audio"],
		[
			"sound_effect.generate",
			{ prompt: "flac", model: "fixture-sfx" },
			"audio",
		],
		["image.generate", { prompt: "blue", model: "fixture-image" }, "image"],
		["video.generate", { prompt: "blue", model: "fixture-video" }, "video"],
	] as const) {
		const before = (await call(p())).body.doc;
		const job = await run(type, params);
		expect(job.status).toBe("done");
		const doc = (await call(p())).body.doc;
		expect(doc.script).toEqual(before.script);
		expect(doc.tracks).toEqual(before.tracks);
		const asset = doc.assets.find(
			(a: { id: string }) => a.id === job.result.asset_id,
		);
		expect(asset.kind).toBe(kind);
		expect(asset.provenance.job_id).toBe(job.id);
		expect(
			existsSync(join(root, "managed-projects", "project", asset.source.path)),
		).toBe(true);
		if (type !== "speech.generate") {
			const audioSettings =
				type === "music.generate"
					? { frequency: 440 }
					: { sample_rate: 32_000 };
			const recipe = {
				provider: "fixture-visual",
				model: params.model,
				prompt: params.prompt,
				...(kind === "audio" ? { params: audioSettings } : { options: {} }),
			};
			expect(asset.provenance.recipe_hash).toBe(
				createHash("sha256").update(canonicalJson(recipe)).digest("hex"),
			);
			if (type === "music.generate")
				expect(asset.provenance.params.generation_params).toEqual(
					audioSettings,
				);
			if (kind === "audio")
				expect(job.result.duration_us).toBe(asset.props.duration_us);
			else expect(job.result).not.toHaveProperty("duration_us");
			expect(
				statSync(
					join(root, "workspace", "assets", "objects", asset.source.sha256),
				).ino,
			).toBe(
				statSync(join(root, "managed-projects", "project", asset.source.path))
					.ino,
			);
		}
		if (kind !== "image") expect(asset.props.duration_us).toBeGreaterThan(0);
		const inserted = await call(p("/apply"), {
			commands: [
				{
					type: "segment.insert",
					params: {
						asset_id: asset.id,
						at_us: 0,
						duration_us: asset.props.duration_us ?? 1000000,
					},
				},
			],
			label: "insert generated",
		});
		expect(inserted.status).toBe(200);
		await call(p("/undo"), {});
		expect((await call(p())).body.doc.tracks).toEqual(before.tracks);
		await call(p("/undo"), {});
		expect((await call(p())).body.doc.assets).toEqual(before.assets);
	}
}, 30000);

test("upload, language version and bundle import share the same object with separate workspace and projects roots", async () => {
	const original = (
		await call("/api/projects/open", { name: "original", create: true })
	).body.project;
	const path = `/api/projects/${original.id}`;
	const bytes = readFileSync(
		join(
			import.meta.dir,
			"../../../scripts/proof/bench/compositor/fixtures/clip-a.mp4",
		),
	);
	const uploaded = await fetch(
		`http://localhost${path}/import?name=shared.mp4`,
		{
			unix: daemon.socketPath,
			method: "POST",
			body: bytes,
		} as RequestInit,
	);
	expect(uploaded.status).toBe(200);
	const upload = (await uploaded.json()) as {
		path: string;
		asset: { source: { sha256: string } };
	};
	const apply = await call(`${path}/apply`, {
		commands: [
			{
				type: "segment.insert",
				params: { asset: upload.asset, at_us: 0, duration_us: 500000 },
			},
		],
	});
	expect(apply.status).toBe(200);
	const version = await call(`${path}/language-version`, { language: "en" });
	expect(version.status).toBe(200);
	const bundle = await call(`${path}/bundle`, {
		out: join(root, "roundtrip.fishcut-bundle"),
	});
	expect(bundle.status).toBe(200);
	expect((await call(`${path}/close`, {})).status).toBe(200);
	const restored = await call("/api/bundles/import", {
		bundle: bundle.body.bundle.path,
	});
	expect(restored.status).toBe(200);
	const object = statSync(
		join(root, "workspace", "assets", "objects", upload.asset.source.sha256),
	);
	for (const project of [
		original,
		version.body.project,
		restored.body.project,
	]) {
		expect(statSync(join(project.path, upload.path)).ino).toBe(object.ino);
	}
});

// 34d5808d8 (#1178): standalone generation only adds media to the library, regardless of which job ran before it.
test("mixed local generation sequences leave the script and timeline intact and retain earlier assets", async () => {
	const steps = [
		{
			type: "image.generate",
			params: { prompt: "blue", model: "fixture-image" },
			kind: "image",
		},
		{
			type: "video.generate",
			params: { prompt: "blue", model: "fixture-video" },
			kind: "video",
		},
		{
			type: "sound_effect.generate",
			params: { prompt: "flac", model: "fixture-sfx" },
			kind: "audio",
		},
	];
	const before = (await call(p())).body.doc;
	for (const [i, step] of [...steps, ...steps.toReversed()].entries()) {
		const existing = (await call(p())).body.doc.assets.map(
			(a: { id: string }) => a.id,
		);
		const job = await run(step.type, {
			...step.params,
			prompt: `${step.params.prompt} ${i}`,
		});
		expect(job.status).toBe("done");
		const doc = (await call(p())).body.doc;
		expect(doc.script).toEqual(before.script);
		expect(doc.tracks).toEqual(before.tracks);
		expect(doc.assets.map((a: { id: string }) => a.id)).toEqual(
			expect.arrayContaining(existing),
		);
		expect(
			doc.assets.find((a: { id: string }) => a.id === job.result.asset_id),
		).toMatchObject({ kind: step.kind, provenance: { job_id: job.id } });
	}
}, 20_000);
test("a whitespace-only asset name reaches model lookup only for images", async () => {
	for (const type of [
		"image.generate",
		"video.generate",
		"music.generate",
		"sound_effect.generate",
	]) {
		const response = await call(p("/jobs"), {
			type,
			params: { prompt: "blue", name: "   ", model: "missing-model" },
		});
		expect(response.status).toBe(400);
		expect(response.body.error.code).toBe(
			type === "image.generate" ? "unknown_model" : "bad_params",
		);
	}
});

test("invalid inputs and failed media leave document unchanged", async () => {
	const before = (await call(p())).body.doc;
	for (const params of [
		{ text: "hello", model: "fake-tts-model", voice: "x", voice_mode: "other" },
		{ text: "hello", model: "fake-tts-model", voice: "x", language: "xx" },
		{ text: "hello", model: "fake-tts-model", voice: "x", name: " " },
		{ text: "", model: "fake-tts-model" },
		{ text: "hello", model: "fixture-image" },
		{ text: "hello", model: "fake-tts-model", voice: "wrong" },
	]) {
		expect(
			(await call(p("/jobs"), { type: "speech.generate", params })).status,
		).toBe(400);
	}
	expect(
		(
			await call(p("/jobs"), {
				type: "video.generate",
				params: { prompt: "blue", model: "fixture-video", name: " " },
			})
		).status,
	).toBe(400);
	for (const prompt of ["fail", "invalid"]) {
		for (const [type, model] of [
			["music.generate", "fixture-music"],
			["sound_effect.generate", "fixture-sfx"],
		] as const) {
			const failed = await run(type, { prompt, model });
			expect(failed.status).toBe("failed");
		}
		const job = await run("video.generate", { prompt, model: "fixture-video" });
		expect(job.status).toBe("failed");
	}
	expect((await call(p())).body.doc).toEqual(before);
}, 20000);

// c2897e9ff: the same model that the panel lists must quote the same units when its job starts.
test("duration changes a per-second video quote, while an image, music or sound effect stays one unit", async () => {
	const { discovery } = daemon;
	const before = (await call(p())).body.doc;
	const checked_on = new Date().toISOString().slice(0, 10);
	for (const seconds of [3, 8]) {
		for (const [kind, capability, job, unit, cents] of [
			["video", "video_generation", "video.generate", "second", 12],
			["image", "image_generation", "image.generate", "image", 25],
			["music", "music_generation", "music.generate", "request", 18],
			["sfx", "sound_effect_generation", "sound_effect.generate", "request", 7],
		] as const) {
			const id = `quote-${kind}-${seconds}`;
			const price: ModelPrice = {
				unit,
				usd: cents / 100,
				checked_on,
				source_url: "https://example.com/pricing",
			};
			discovery.set.catalog.add({
				id,
				served_by: "fixture-paid",
				label: id,
				capability,
				languages: [],
				default_for: [],
				params: { generation_defaults: { duration: seconds } },
				price,
			});
			const listed = discovery
				.get("fixture-paid")
				.models.find((m) => m.id === id);
			if (!listed)
				throw new Error(`fixture model missing from discovery: ${id}`);
			for (const prompt of ["blue", "짧은 바다 소리"]) {
				const quantity = kind === "video" ? seconds : 1;
				const usd = (quantity * cents) / 100;
				const response = await call(p("/jobs"), {
					type: job,
					params: { model: id, prompt, max_cost_usd: 0.001 },
				});
				expect(response.status).toBe(400);
				expect(response.body.error.code).toBe(
					kind === "image"
						? "paid_cost_over_limit"
						: "paid_confirmation_required",
				);
				expect(response.body.error.details.estimate).toMatchObject({
					usd,
					parts: [{ model: id, unit, quantity }],
				});
				expect(estimatedCostText(kind, listed, prompt, "ko", {})).toBe(
					`예상 금액 약 $${usd}`,
				);
			}
		}
	}
	expect((await call(p())).body.doc).toEqual(before);
});

test("a paid model without a price: the rejection says the estimate is unknown, and max_cost_usd refuses before queueing (#1888)", async () => {
	const before = (await call(p())).body.doc;
	for (const [type, params] of [
		["music.generate", { prompt: "hello", model: "paid-music_generation" }],
		[
			"sound_effect.generate",
			{ prompt: "hello", model: "paid-sound_effect_generation" },
		],
	] as const) {
		const unconfirmed = await call(p("/jobs"), { type, params });
		expect(unconfirmed.body.error.code).toBe("paid_confirmation_required");
		expect(unconfirmed.body.error.details.estimate).toMatchObject({
			unknown: "no_price",
		});
		const limited = await call(p("/jobs"), {
			type,
			params: { ...params, confirm_paid: true, max_cost_usd: 1 },
		});
		expect(limited.status).toBe(400);
		expect(limited.body.error.code).toBe("paid_cost_unknown");
		expect(limited.body.error.retryable).toBe(false);
	}
	expect((await call(p())).body.doc).toEqual(before);
});

test("paid generation needs confirmation before queueing; cancel leaves no asset", async () => {
	const before = (await call(p())).body.doc;
	for (const [type, params] of [
		["music.generate", { prompt: "hello", model: "paid-music_generation" }],
		[
			"sound_effect.generate",
			{ prompt: "hello", model: "paid-sound_effect_generation" },
		],
		["speech.generate", { text: "hello", model: "paid-text_to_speech" }],
		["video.generate", { prompt: "hello", model: "paid-video_generation" }],
	] as const) {
		const rejected = await call(p("/jobs"), { type, params });
		expect(rejected.status).toBe(400);
		expect(JSON.stringify(rejected.body)).toContain(
			"paid_confirmation_required",
		);
	}
	process.env.FISHCUT_WORKER_DELAY_MS = "30000";
	try {
		const started = await call(p("/jobs"), {
			type: "video.generate",
			params: { prompt: "blue", model: "fixture-video" },
		});
		expect(started.status).toBe(200);
		await call(`/api/jobs/${started.body.job.id}/cancel`, {});
		const done = (await call(`/api/jobs/${started.body.job.id}?wait=10`)).body
			.job;
		expect(done.status).toBe("canceled");
	} finally {
		delete process.env.FISHCUT_WORKER_DELAY_MS;
	}
	expect((await call(p())).body.doc).toEqual(before);
}, 20000);

test("image.generate with image_style sends the composed prompt and records the style; no style leaves the prompt as it is", async () => {
	const scene = "a small lighthouse on a rock at dusk";
	const withStyle = await run("image.generate", {
		prompt: scene,
		model: "fixture-image",
		image_style: "clay",
	});
	expect(withStyle.status).toBe("done");
	const plain = await run("image.generate", {
		prompt: scene,
		model: "fixture-image",
	});
	expect(plain.status).toBe("done");
	const doc = (await call(p())).body.doc;
	const asset = (id: string) =>
		doc.assets.find((a: { id: string }) => a.id === id);
	const styled = asset(withStyle.result.asset_id).provenance;
	expect(styled.params.prompt).toBe(imageStylePrompt("clay", scene));
	expect(styled.params.image_style).toBe("clay");
	expect(styled.params.scene_prompt).toBe(scene);
	const unstyled = asset(plain.result.asset_id).provenance;
	expect(unstyled.params.prompt).toBe(scene);
	expect(unstyled.params).not.toHaveProperty("image_style");
	expect(styled.recipe_hash).not.toBe(unstyled.recipe_hash);
}, 30000);

test("image.generate refuses an unknown image_style, a non-text one and a composed prompt over the limit, and changes nothing", async () => {
	const before = (await call(p())).body.doc;
	for (const params of [
		{ prompt: "x", model: "fixture-image", image_style: "watercolor" },
		{ prompt: "x", model: "fixture-image", image_style: "" },
		{ prompt: "x", model: "fixture-image", image_style: 3 },
		{
			prompt: "x".repeat(3900),
			model: "fixture-image",
			image_style: "hand-drawn",
		},
	]) {
		const rejected = await call(p("/jobs"), { type: "image.generate", params });
		expect(rejected.status).toBe(400);
	}
	const unknown = await call(p("/jobs"), {
		type: "image.generate",
		params: { prompt: "x", model: "fixture-image", image_style: "watercolor" },
	});
	expect(JSON.stringify(unknown.body)).toContain("hand-drawn, cartoon, clay");
	expect((await call(p())).body.doc).toEqual(before);
}, 20000);

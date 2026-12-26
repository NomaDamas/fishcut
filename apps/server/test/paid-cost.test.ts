// 예상 금액과 1회 한도 (#1888) through the real daemon with a paid fixture provider that logs every call it gets:
//   the rejection of an unconfirmed paid job carries the estimate; `max_cost_usd` stops a job before any provider call
//   when the estimate is above the limit or unknown (no price, an old price); within the limit the job runs and its
//   result carries the estimate. Covers speech.generate, speech.sample, speech.synthesize (also with a speaker
//   voice from another model), video.generate and image.generate. The screen's 예상 금액 (apps/web, the same core
//   `callCounts`) is checked against the daemon's estimate for the same input.
import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	callCounts,
	catalogOptionOf,
	createDefaultProviders,
	ModelCatalog,
	PROVIDER_SETTINGS_FILE,
	readProviderSettings,
} from "@fishcut/core/providers";
// a test may read a sibling app (check-deps exempts tests): the screen's estimate line, to hold it to the daemon's
import { estimatedCostText } from "../../web/src/widgets/generation/lib/generation.ts";
import { Daemon } from "../src/daemon.ts";
import { jobCost, priceOf } from "../src/paid-cost.ts";
import { ProviderDiscoveryService } from "../src/provider-discovery.ts";

let root: string;
let daemon: Daemon;
let projectId: string;
let log: string;
const previous = {
	modules: process.env.FISHCUT_PROVIDER_MODULES,
	log: process.env.FIXTURE_CALL_LOG,
};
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
const start = (type: string, params: object) =>
	call(p("/jobs"), { type, params });
async function run(type: string, params: object) {
	const started = await start(type, params);
	expect(started.status).toBe(200);
	for (let n = 0; n < 40; n++) {
		const job = (await call(`/api/jobs/${started.body.job.id}?wait=2`)).body
			.job;
		if (!["queued", "running"].includes(job.status)) return job;
	}
	throw new Error(`${type} timeout`);
}
/** The calls the provider received so far. */
const calls = () =>
	existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];

const LINES = [
	// Korean letters: a Latin word needs a reading before a Korean narration is made (#2193), and these test the counts
	{ id: "l1", text: "가나다라" },
	{ id: "l2", text: "마바사아자차", speaker: "b" },
];

beforeAll(async () => {
	root = mkdtempSync("/tmp/fc-paid-cost-");
	log = join(root, "calls.log");
	process.env.FIXTURE_CALL_LOG = log;
	process.env.FISHCUT_PROVIDER_MODULES = join(
		import.meta.dir,
		"fixtures/paid-cost-provider.ts",
	);
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectId = (
		await call("/api/projects/open", {
			path: join(root, "project"),
			create: true,
			name: "cost",
		})
	).body.project.id;
	const set = await call(p("/apply"), {
		commands: [{ type: "script.set", params: { lines: LINES } }],
		label: "script",
	});
	expect(set.status).toBe(200);
});
afterAll(async () => {
	await daemon.stop();
	for (const [name, value] of [
		["FISHCUT_PROVIDER_MODULES", previous.modules],
		["FIXTURE_CALL_LOG", previous.log],
	] as const)
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	rmSync(root, { recursive: true, force: true });
});

test("an unconfirmed paid job is rejected with its estimate; max_cost_usd must be a number above 0", async () => {
	const speech = await start("speech.generate", {
		text: "Hello there",
		model: "cost-tts",
		voice: "x",
		language: "en",
	});
	expect(speech.status).toBe(400);
	expect(speech.body.error.code).toBe("paid_confirmation_required");
	expect(speech.body.error.retryable).toBe(false);
	expect(speech.body.error.message).toContain("$0.011");
	expect(speech.body.error.details.estimate).toMatchObject({
		usd: 0.011,
		parts: [{ model: "cost-tts", unit: "character", quantity: 11, usd: 0.011 }],
	});
	// the price counts what the provider is given: the spoken form ("3개" is read "세 개", 6 characters become 7)
	const read = await start("speech.generate", {
		text: "3개 있어요",
		model: "cost-tts",
		voice: "x",
		language: "ko",
	});
	expect(read.body.error.details.estimate.parts[0].quantity).toBe(7);
	const sample = await start("speech.sample", {
		model: "cost-tts",
		voice: "x",
		language: "ko",
	});
	expect(sample.body.error.code).toBe("paid_confirmation_required");
	expect(sample.body.error.details.estimate.usd).toBe(0.004);
	const video = await start("video.generate", {
		prompt: "blue",
		model: "cost-video",
	});
	expect(video.body.error.code).toBe("paid_confirmation_required");
	// 5 seconds at the 720p default
	expect(video.body.error.details.estimate.usd).toBe(0.5);
	const unpriced = await start("video.generate", {
		prompt: "blue",
		model: "cost-video-unpriced",
	});
	expect(unpriced.body.error.code).toBe("paid_confirmation_required");
	expect(unpriced.body.error.details.estimate).toEqual({
		unknown: "no_price",
		model: "cost-video-unpriced",
	});
	for (const max of [0, -1, "5", null, true])
		expect(
			(
				await start("speech.generate", {
					text: "abc",
					model: "cost-tts",
					voice: "x",
					confirm_paid: true,
					max_cost_usd: max,
				})
			).body.error.code,
		).toBe("bad_params");
	expect(calls()).toEqual([]);
}, 30000);

test("speech.generate and speech.sample stop over the limit or with an unknown price, before any call", async () => {
	const base = { voice: "x", language: "en", confirm_paid: true };
	const over = await start("speech.generate", {
		...base,
		text: "Hello there",
		model: "cost-tts",
		max_cost_usd: 0.01,
	});
	expect(over.status).toBe(400);
	expect(over.body.error.code).toBe("paid_cost_over_limit");
	expect(over.body.error.retryable).toBe(false);
	expect(over.body.error.message).toContain("$0.011");
	expect(over.body.error.message).toContain("$0.01");
	expect(over.body.error.details).toMatchObject({
		max_cost_usd: 0.01,
		estimate: { usd: 0.011 },
	});
	for (const model of ["cost-tts-unpriced", "cost-tts-stale"]) {
		const unknown = await start("speech.generate", {
			...base,
			text: "Hello there",
			model,
			max_cost_usd: 1,
		});
		expect(unknown.body.error.code).toBe("paid_cost_unknown");
		expect(unknown.body.error.retryable).toBe(false);
		expect(unknown.body.error.details.estimate.unknown).toBe(
			model.endsWith("stale") ? "stale" : "no_price",
		);
	}
	expect(
		(
			await start("speech.sample", {
				...base,
				language: "ko",
				model: "cost-tts",
				max_cost_usd: 0.003,
			})
		).body.error.code,
	).toBe("paid_cost_over_limit");
	expect(
		(
			await start("speech.sample", {
				...base,
				language: "ko",
				model: "cost-tts-unpriced",
				max_cost_usd: 1,
			})
		).body.error.code,
	).toBe("paid_cost_unknown");
	expect(calls()).toEqual([]);
}, 30000);

test("within the limit speech.generate and speech.sample run, and the result carries the estimate", async () => {
	const made = await run("speech.generate", {
		text: "Hello there",
		model: "cost-tts",
		voice: "x",
		language: "en",
		confirm_paid: true,
		max_cost_usd: 0.02,
	});
	expect(made.status).toBe("done");
	expect(made.result.estimate).toMatchObject({ usd: 0.011 });
	const sample = await run("speech.sample", {
		model: "cost-tts",
		voice: "x",
		language: "ko",
		rate: 8,
		confirm_paid: true,
		max_cost_usd: 0.004,
	});
	expect(sample.status).toBe("done");
	expect(sample.result.estimate.usd).toBe(0.004);
	expect(calls()).toEqual(["tts cost-tts", "tts cost-tts"]);
}, 60000);

test("speech.synthesize needs no confirmation but honours the limit: each voice counts the characters it reads", async () => {
	const before = (await call(p())).body.doc;
	const params = {
		model: "cost-tts",
		voice: "x",
		language: "ko",
		rate: 8,
		speakers: { b: { model: "cost-tts-b", voice: "y" } },
	};
	// l1 (4 characters) at $1 per 1,000 and l2 (6 characters) at $2 per 1,000
	const total = 0.004 + 0.012;
	const over = await start("speech.synthesize", {
		...params,
		max_cost_usd: 0.015,
	});
	expect(over.body.error.code).toBe("paid_cost_over_limit");
	expect(over.body.error.details.estimate.usd).toBe(total);
	expect(
		over.body.error.details.estimate.parts.map(
			(x: { model: string; quantity: number }) => [x.model, x.quantity],
		),
	).toEqual([
		["cost-tts", 4],
		["cost-tts-b", 6],
	]);
	// nothing was placed for the refused job
	expect((await call(p())).body.doc).toEqual(before);
	expect(calls()).toEqual(["tts cost-tts", "tts cost-tts"]);
	const unknown = await start("speech.synthesize", {
		...params,
		speakers: { b: { model: "cost-tts-unpriced", voice: "y" } },
		max_cost_usd: 1,
	});
	expect(unknown.body.error.code).toBe("paid_cost_unknown");
	expect(unknown.body.error.details.estimate.model).toBe("cost-tts-unpriced");
	const done = await run("speech.synthesize", {
		...params,
		max_cost_usd: 0.02,
	});
	expect(done.status).toBe("done");
	expect(done.result.estimate.usd).toBe(total);
	// l1 was read for the sample above and comes from the speech cache; only l2 reached the provider
	expect(calls().slice(2)).toEqual(["tts cost-tts-b"]);
	// without a limit the estimate is still in the result
	await call(p("/undo"), {});
	const free = await run("speech.synthesize", { ...params, rate: 9 });
	expect(free.status).toBe("done");
	expect(free.result.estimate.usd).toBe(total);
	// from: "fit" fits the cached clips and calls no provider: no estimate, and a limit has nothing to stop
	const called = calls().length;
	await call(p("/undo"), {});
	const fit = await run("speech.synthesize", {
		...params,
		rate: 9,
		from: "fit",
		max_cost_usd: 0.000001,
	});
	expect(fit.status).toBe("done");
	expect(fit.result).not.toHaveProperty("estimate");
	expect(calls().length).toBe(called);
}, 90000);

test("video.generate and image.generate keep to the limit: seconds by resolution, images by count", async () => {
	const seen = calls().length;
	const base = { prompt: "blue" };
	expect(
		(
			await start("video.generate", {
				...base,
				model: "cost-video",
				confirm_paid: true,
				max_cost_usd: 0.4,
			})
		).body.error.code,
	).toBe("paid_cost_over_limit");
	expect(
		(
			await start("video.generate", {
				...base,
				model: "cost-video-unpriced",
				confirm_paid: true,
				max_cost_usd: 100,
			})
		).body.error.code,
	).toBe("paid_cost_unknown");
	expect(
		(
			await start("image.generate", {
				...base,
				model: "cost-image",
				max_cost_usd: 0.1,
			})
		).body.error.code,
	).toBe("paid_cost_over_limit");
	expect(calls().length).toBe(seen);
	const video = await run("video.generate", {
		...base,
		model: "cost-video",
		confirm_paid: true,
		max_cost_usd: 0.5,
	});
	expect(video.status).toBe("done");
	expect(video.result.estimate.usd).toBe(0.5);
	const image = await run("image.generate", {
		...base,
		model: "cost-image",
		max_cost_usd: 0.5,
	});
	expect(image.status).toBe("done");
	expect(image.result.estimate).toMatchObject({ usd: 0.5 });
	expect(calls().slice(seen)).toEqual(["video cost-video", "image cost-image"]);
}, 60000);

// c2897e9ff, 7ab240e42: each generated phrase has a separately known spoken length.
// The daemon quotes the same quantity and price the panel shows. The fixture receives no call.
test("generated mixtures of spoken words, numbers and links agree across price displays", async () => {
	const models = (await call("/api/models")).body.models as {
		id: string;
		price?: unknown;
	}[];
	const price = models.find((m) => m.id === "cost-tts")?.price as never;
	const before = calls();
	const words = [
		["12시간", "열두 시간"],
		["30일", "삼십 일"],
		["https://example.com/a", "링크"],
	] as const;
	for (const [a, spokenA] of words) {
		for (const [b, spokenB] of words) {
			const text = `${a} ${b}`;
			const quantity = `${spokenA} ${spokenB}`.length;
			const result = await start("speech.generate", {
				text,
				language: "ko",
				model: "cost-tts",
				voice: "x",
			});
			expect(result.body.error.details.estimate.parts[0].quantity).toBe(
				quantity,
			);
			expect(estimatedCostText("audio", { price }, ` ${text} `, "ko", {})).toBe(
				`예상 금액 약 $${quantity / 1000}`,
			);
		}
	}
	expect(calls()).toEqual(before);
});

test("the screen's 예상 금액 is the daemon's estimate for the same input: spoken-form characters, video seconds", async () => {
	const listed = (await call("/api/models")).body.models as {
		id: string;
		price?: unknown;
	}[];
	const priceOfModel = (id: string) =>
		listed.find((m) => m.id === id)?.price as never;
	// the screen's rule, written out on its own as the oracle (#1925): 4 decimals, "$0.0001 미만" above 0 and under it
	const shown = (usd: number) =>
		usd > 0 && usd < 0.0001
			? "예상 금액 $0.0001 미만"
			: `예상 금액 약 $${Number(usd.toFixed(4))}`;
	// written length -> spoken length (ko): "12시간" 4 -> "열두 시간" 5, "3~4개" 4 -> "서너 개" 4,
	// an address -> "링크" 2, "30일" 3 -> "삼십 일" 4, "30일 1명" 6 -> "삼십 일 한 명" 8. cost-tts-cheap is $0.01 per 1,000 characters, so its estimates
	// are under $0.0001 (8 characters: $0.00008); the daemon's sentence keeps 6 decimals where the screen says "미만"
	for (const [model, text, spoken] of [
		["cost-tts", "12시간", 5],
		["cost-tts", "3~4개", 4],
		["cost-tts", "https://example.com/a", 2],
		["cost-tts", "30일", 4],
		["cost-tts-cheap", "30일 1명", 8],
	] as const) {
		const daemon = await start("speech.generate", {
			text,
			model,
			voice: "x",
			language: "ko",
		});
		expect(daemon.body.error.code).toBe("paid_confirmation_required");
		const estimate = daemon.body.error.details.estimate;
		expect(estimate.parts[0].quantity).toBe(spoken);
		// the panel sends the trimmed text; its edges change nothing
		const screen = estimatedCostText(
			"audio",
			{ price: priceOfModel(model) },
			` ${text} `,
			"ko",
			{},
		);
		expect(screen).toBe(shown(estimate.usd));
		if (model === "cost-tts-cheap") {
			expect(estimate.usd).toBe(0.00008);
			expect(screen).toBe("예상 금액 $0.0001 미만");
			expect(daemon.body.error.message).toContain("$0.00008");
		}
	}
	const video = await start("video.generate", {
		prompt: "blue",
		model: "cost-video",
	});
	const fromDaemon = video.body.error.details.estimate.usd;
	expect(fromDaemon).toBe(0.5);
	expect(
		estimatedCostText(
			"video",
			{
				price: priceOfModel("cost-video"),
				// the model's run defaults, as the daemon sends them with the model row (`price_defaults`)
				price_defaults: { resolution: "720p", duration: 5 },
			},
			"blue",
			"ko",
			{},
		),
	).toBe(shown(fromDaemon));
}, 30000);

test("a saved selection carries no price: it is read from the catalog when the job runs, with the selected options", () => {
	const set = createDefaultProviders();
	const fal = set.catalog.get("fal-wan-27");
	if (!fal) throw new Error("fal-wan-27 is not in the catalog");
	expect(fal.price?.unit).toBe("second");
	// what provider-discovery.ts saves for a selection: the entry without its price, the picked options in params
	const { price: _price, ...base } = fal;
	const selected = {
		...base,
		id: "selected-1",
		params: {
			...fal.params,
			discovery_options: { resolution: "1080p", duration: "10" },
		},
	};
	expect(selected).not.toHaveProperty("price");
	expect(priceOf(set, selected)).toEqual(fal.price);
	const cost = jobCost(set, [
		{
			model: selected,
			counts: callCounts({
				kind: "video",
				optionOf: catalogOptionOf(selected),
			}),
		},
	]);
	// 10 seconds at the 1080p price, read from the live catalog entry
	expect(cost).toMatchObject({ usd: 1.5, parts: [{ model: "selected-1" }] });
	// a service model the catalog has no price for stays unknown
	const other = {
		...selected,
		params: { ...selected.params, api_model: "x/y" },
	};
	expect(priceOf(set, other)).toBeUndefined();
});

// 7ab240e42, c2897e9ff: selecting the same model and options yields one cache identity as its catalogue price changes.
test("saved video selections keep their ID and get the current resolution price for the selected duration", () => {
	const base = createDefaultProviders();
	const model = base.catalog.get("fal-wan-27");
	if (!model) throw new Error("missing catalog fixture");
	const now = new Date("2026-11-30T12:00:00Z");
	setSystemTime(now);
	try {
		for (const duration of [5, 10]) {
			for (const resolution of ["720p", "1080p"]) {
				const data = join(root, `pricing-${duration}-${resolution}`);
				let first: string | undefined;
				for (const rate of [0.1, 0.2, 0.3]) {
					const price = {
						unit: "second",
						per: 1,
						checked_on: "2026-11-30",
						source_url: "https://pricing.example/fixture",
						option_usd: {
							option: "resolution",
							values: { "720p": rate, "1080p": rate * 2 },
						},
					} as const;
					const fresh = {
						...base,
						catalog: new ModelCatalog([
							{ ...model, price },
							...readProviderSettings(join(data, PROVIDER_SETTINGS_FILE))
								.selected,
						]),
					};
					const service = new ProviderDiscoveryService(fresh, data);
					const selected = service.select(model.served_by, model.id, {
						duration: String(duration),
						resolution,
					});
					first ??= selected.id;
					expect(selected.id).toBe(first);
					const saved = fresh.catalog.get(selected.id);
					if (!saved) throw new Error("missing selection");
					expect(saved).not.toHaveProperty("price");
					const stored = JSON.parse(
						readFileSync(service.file, "utf8"),
					).selected;
					expect(stored).toHaveLength(1);
					expect(stored[0]).not.toHaveProperty("price");
					const usd = duration * (resolution === "720p" ? rate : rate * 2);
					const cost = jobCost(fresh, [
						{
							model: saved,
							counts: callCounts({
								kind: "video",
								optionOf: catalogOptionOf(saved),
							}),
						},
					]);
					expect(cost).toMatchObject({
						usd,
						parts: [{ model: selected.id, quantity: duration }],
					});
					expect(
						estimatedCostText(
							"video",
							{ price },
							"",
							"ko",
							{ duration, resolution },
							now,
						),
					).toBe(`예상 금액 약 $${Number(usd.toFixed(4))}`);
				}
			}
		}
	} finally {
		setSystemTime();
	}
});

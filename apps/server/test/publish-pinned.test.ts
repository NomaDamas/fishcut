// Pinned comment templates and channel settings in the daemon (#1867, glossary 고정 댓글 템플릿, 채널 기본값): the routes, the
// saved words that name a template (`publish copy --params {"pinned_template": ...}`) and their history, the job params,
// and the request the review job builds. No service is called and no keychain is read: the Publisher has a MemoryVault and a
// fetch that throws. Every text here is made up.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { Json } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	MemoryVault,
	type PublishCopy,
	Publisher,
	tokenAccount,
} from "@fishcut/core/publishing";
import { ApiError } from "../src/errors.ts";
import { Project } from "../src/project.ts";
import { PublishScheduler } from "../src/publishing/publish-schedule.ts";
import {
	copyRoute,
	publishingRoute,
	publishingView,
	publishWorkerParams,
} from "../src/publishing/publishing.ts";
import { requestOf } from "../src/publishing/publishing-work.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const EN = "Made-up first line.\n\n- Project: https://example.test/p";
const KO = "지어낸 첫 줄입니다.\n\n- 프로젝트: https://example.test/p";

function world() {
	const root = mkdtempSync(join(tmpdir(), "fishcut-pinned-server-"));
	dirs.push(root);
	const vault = new MemoryVault();
	const publisher = new Publisher({
		dir: join(root, "publishing"),
		vault,
		fetch: (() => {
			throw new Error("no network in this test");
		}) as unknown as typeof fetch,
	});
	for (const [id, platform, name] of [
		["yt", "youtube", "Main"],
		["ig", "instagram", "Reels"],
	] as const)
		publisher.store.saveChannel({
			id,
			platform,
			name,
			createdAt: "2026-11-26T00:00:00Z",
		});
	// the YouTube channel has a token (a made-up one), so a schedule may be made for it
	vault.set(
		tokenAccount("yt"),
		JSON.stringify({ platform: "youtube", channelId: "yt", refreshToken: "x" }),
	);
	const projectDir = join(root, "short");
	const project = Project.open(
		projectDir,
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		{ create: true, name: "short" },
	);
	mkdirSync(join(projectDir, "exports"), { recursive: true });
	writeFileSync(join(projectDir, "exports", "short.mp4"), "render");
	/** A route call as the daemon makes it; `local` is the Unix socket, otherwise the port. */
	const route = async (
		method: string,
		path: string,
		body: { [k: string]: Json } = {},
		local = true,
	) =>
		(await publishingRoute(
			method,
			path.split("/").filter(Boolean),
			async () => body,
			publisher,
			local,
		)) as { [k: string]: Json } | undefined;
	const save = (body: { [k: string]: Json }) =>
		copyRoute("POST", project, async () => body, publisher);
	const saved = () =>
		publisher.store.state().copies[project.dir] as PublishCopy | undefined;
	const labels = () =>
		publisher.copyOf(project.dir).history.map((h) => h.label);
	return { publisher, project, route, save, saved, labels };
}

/** The code of the error a call ends with (`ok` when it does not throw). */
async function codeOf(call: () => Promise<unknown>): Promise<string> {
	return (await errorOf(call))?.body.code ?? "ok";
}
async function errorOf(
	call: () => Promise<unknown>,
): Promise<ApiError | undefined> {
	try {
		await call();
		return undefined;
	} catch (e) {
		if (e instanceof ApiError) return e;
		throw e;
	}
}

describe("routes of the pinned comment templates", () => {
	test("list, create, replace and remove; the port may use them as the socket does", async () => {
		const w = world();
		for (const local of [true, false]) {
			expect(
				await w.route("GET", "/api/publishing/pinned-templates", {}, local),
			).toMatchObject({
				ok: true,
			});
		}
		const created = await w.route(
			"POST",
			"/api/publishing/pinned-templates",
			{
				name: "demo",
				variants: { en: EN, ko: KO },
			},
			false,
		);
		expect(created).toMatchObject({
			ok: true,
			created: true,
			templates: [{ name: "demo" }],
		});
		const replaced = await w.route("POST", "/api/publishing/pinned-templates", {
			name: "demo",
			variants: { en: "Only English." },
		});
		expect(replaced).toMatchObject({ created: false });
		expect(replaced?.templates).toEqual([
			{ name: "demo", variants: { en: "Only English." } },
		]);
		// the answer of the state read carries them too: the screen reads one place
		const view = publishingView(w.publisher) as { pinned_templates: unknown };
		expect(view.pinned_templates).toEqual([
			{ name: "demo", variants: { en: "Only English." } },
		]);
		const removed = await w.route(
			"DELETE",
			"/api/publishing/pinned-templates/demo",
			{},
			false,
		);
		expect(removed).toMatchObject({
			ok: true,
			removed: true,
			channels: 0,
			copies: 0,
			templates: [],
		});
	});

	test("a wrong name or variants is bad_params and saves nothing; removing what is not there is no_template", async () => {
		const w = world();
		const bad: { [k: string]: Json }[] = [
			{ name: "bad name", variants: { en: "x" } },
			{ name: "demo", variants: {} },
			{ name: "demo", variants: { EN: "x" } },
			{ name: "demo", variants: { en: "" } },
			{ name: "demo" },
			{ variants: { en: "x" } },
		];
		for (const body of bad)
			expect(
				await codeOf(() =>
					w.route("POST", "/api/publishing/pinned-templates", body),
				),
			).toBe("bad_params");
		expect(w.publisher.pinnedTemplates()).toEqual([]);
		const gone = await errorOf(() =>
			w.route("DELETE", "/api/publishing/pinned-templates/nope"),
		);
		expect([gone?.status, gone?.body.code]).toEqual([404, "no_template"]);
		// a name with a character that needs escaping in an address
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "한글",
			variants: { ko: KO },
		});
		expect(
			await w.route(
				"DELETE",
				`/api/publishing/pinned-templates/${encodeURIComponent("한글")}`,
			),
		).toMatchObject({ removed: true });
	});
});

describe("route of the exposure check (#2203)", () => {
	test("the port keeps the date; a service without a check and an unknown channel are refused", async () => {
		const w = world();
		const a = await w.route(
			"POST",
			"/api/publishing/channels/Reels/exposure-check",
			{},
			false,
		);
		expect(a).toMatchObject({
			ok: true,
			channel: { id: "ig", platform: "instagram", name: "Reels" },
		});
		expect(
			w.publisher.channels().find((c) => c.id === "ig")?.exposureCheckedAt,
		).toBe(a?.checked_at as string);
		expect(
			await codeOf(() =>
				w.route("POST", "/api/publishing/channels/Main/exposure-check", {}),
			),
		).toBe("bad_params");
		expect(
			await codeOf(() =>
				w.route("POST", "/api/publishing/channels/nope/exposure-check", {}),
			),
		).toBe("no_channel");
	});
});

describe("routes of a channel's settings", () => {
	test("read, patch by id or name, null clears, and the channel's other fields stay", async () => {
		const w = world();
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "demo",
			variants: { en: EN, ko: KO },
		});
		expect(
			await w.route("GET", "/api/publishing/channels/Main/defaults"),
		).toEqual({
			ok: true,
			channel: { id: "yt", platform: "youtube", name: "Main" },
			defaults: {},
		});
		const set = await w.route(
			"POST",
			"/api/publishing/channels/Main/defaults",
			{
				description: "Common words.",
				tags: ["a"],
				pinned_variant: "en",
				pinned_overrides: { demo: "Own text." },
			},
			false,
		);
		expect(set?.defaults).toEqual({
			description: "Common words.",
			tags: ["a"],
			pinnedVariant: "en",
			pinnedOverrides: { demo: "Own text." },
		});
		const next = await w.route("POST", "/api/publishing/channels/yt/defaults", {
			pinned_variant: null,
			pinned_overrides: { demo: null },
		});
		expect(next?.defaults).toEqual({
			description: "Common words.",
			tags: ["a"],
		});
		// the channel list (what the screen reads) carries the settings
		expect(w.publisher.channels().find((c) => c.id === "yt")?.defaults).toEqual(
			{
				description: "Common words.",
				tags: ["a"],
			},
		);
		expect(
			w.publisher.channels().find((c) => c.id === "ig")?.defaults,
		).toBeUndefined();
	});

	test("an unknown channel is no_channel (read) and a wrong patch is bad_params (write); nothing changes", async () => {
		const w = world();
		expect(
			await codeOf(() =>
				w.route("GET", "/api/publishing/channels/nope/defaults"),
			),
		).toBe("no_channel");
		const before = JSON.stringify(w.publisher.store.state());
		const patches: { [k: string]: Json }[] = [
			{},
			{ pinned_variant: "EN" },
			{ privacy_status: "open" },
			{ tags: "a" },
			{ unknown: 1 },
			{ pinned_overrides: { missing: "x" } },
		];
		for (const body of patches)
			expect(
				await codeOf(() =>
					w.route("POST", "/api/publishing/channels/Main/defaults", body),
				),
			).toBe("bad_params");
		expect(
			await codeOf(() =>
				w.route("POST", "/api/publishing/channels/nope/defaults", {
					pinned_variant: "en",
				}),
			),
		).toBe("no_channel");
		expect(JSON.stringify(w.publisher.store.state())).toBe(before);
	});
});

describe("the saved words name a template", () => {
	test("saves the name, records one step with its own label, and a save of another field is not that step", async () => {
		const w = world();
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "demo",
			variants: { en: EN },
		});
		await w.save({ title: "A short" });
		await w.save({ pinned_template: "demo" });
		expect(w.saved()?.pinnedTemplate).toBe("demo");
		expect(w.labels()).toEqual(["제목", "고정 댓글 템플릿"]);
		// a save that changes another field keeps the template and is not labelled with it
		await w.save({ description: "More words" });
		expect(w.saved()).toMatchObject({
			pinnedTemplate: "demo",
			description: "More words",
		});
		expect(w.labels().at(-1)).toBe("설명");
		// the same name again: nothing changed, no step
		const steps = w.labels().length;
		expect(await w.save({ pinned_template: "demo" })).toMatchObject({
			changed: false,
		});
		expect(w.labels()).toHaveLength(steps);
	});

	test("an explicit pinned_comment is kept beside the template, and both are in the step", async () => {
		const w = world();
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "demo",
			variants: { en: EN },
		});
		await w.save({ pinned_comment: "By hand.", pinned_template: "demo" });
		expect(w.saved()).toMatchObject({
			pinnedComment: "By hand.",
			pinnedTemplate: "demo",
		});
		expect(w.labels()).toEqual(["고정 댓글, 고정 댓글 템플릿"]);
	});

	test('"" and null clear it; a name that is not saved is no_template and saves nothing; a bad name is bad_params', async () => {
		const w = world();
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "demo",
			variants: { en: EN },
		});
		await w.save({ title: "t", pinned_template: "demo" });
		expect(await codeOf(() => w.save({ pinned_template: "nope" }))).toBe(
			"no_template",
		);
		expect(await codeOf(() => w.save({ pinned_template: "bad name" }))).toBe(
			"bad_params",
		);
		expect(await codeOf(() => w.save({ pinned_template: 3 }))).toBe(
			"bad_params",
		);
		expect(w.saved()?.pinnedTemplate).toBe("demo");
		await w.save({ pinned_template: "" });
		expect(w.saved()).not.toHaveProperty("pinnedTemplate");
		await w.save({ pinned_template: "demo" });
		await w.save({ pinned_template: null });
		expect(w.saved()).not.toHaveProperty("pinnedTemplate");
		expect(w.labels().slice(-2)).toEqual([
			"고정 댓글 템플릿",
			"고정 댓글 템플릿",
		]);
	});

	test("a template removed later does not stop a save of other words, and restoring an older step brings the name back", async () => {
		const w = world();
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "demo",
			variants: { en: EN },
		});
		await w.save({ title: "t", pinned_template: "demo" });
		await w.route("DELETE", "/api/publishing/pinned-templates/demo");
		// the name stays in the words (their review says the template is gone)
		await w.save({ description: "d" });
		expect(w.saved()?.pinnedTemplate).toBe("demo");
		await w.save({ pinned_template: "" });
		const restored = await w.save({ restore: 1 });
		expect(restored).toMatchObject({ changed: true });
		expect(w.saved()?.pinnedTemplate).toBe("demo");
	});

	test("a saved copy from before this change reads and saves as it did", async () => {
		const w = world();
		w.publisher.saveCopy(
			w.project.dir,
			{ title: "Old", description: "d", tags: [], pinnedComment: "old" },
			"제목",
		);
		const copy = (await copyRoute(
			"GET",
			w.project,
			async () => ({}),
			w.publisher,
		)) as unknown as { copy: PublishCopy };
		expect(copy.copy).not.toHaveProperty("pinnedTemplate");
		expect(await w.save({ title: "Old" })).toMatchObject({ changed: false });
		await w.save({ title: "New" });
		expect(w.labels()).toEqual(["제목", "제목"]);
	});
});

describe("the job params and the request a review job builds", () => {
	const params = (extra: { [k: string]: Json } = {}) => ({
		channel: "Main",
		title: "T",
		...extra,
	});

	test('pinned_template is a known param; the saved words feed it; a param wins; "" clears', async () => {
		const w = world();
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "demo",
			variants: { en: EN },
		});
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "other",
			variants: { en: KO },
		});
		const copyOf = (p: { [k: string]: Json }) =>
			publishWorkerParams(w.project, p, w.publisher, false)
				.copy as unknown as PublishCopy;
		expect(copyOf(params())).not.toHaveProperty("pinnedTemplate");
		await w.save({ pinned_template: "demo" });
		expect(copyOf(params()).pinnedTemplate).toBe("demo");
		expect(copyOf(params({ pinned_template: "other" })).pinnedTemplate).toBe(
			"other",
		);
		expect(copyOf(params({ pinned_template: "" }))).not.toHaveProperty(
			"pinnedTemplate",
		);
		expect(copyOf(params({ pinned_template: null }))).not.toHaveProperty(
			"pinnedTemplate",
		);
		// a name that is not saved is not refused here: the review reports it
		expect(copyOf(params({ pinned_template: "nope" })).pinnedTemplate).toBe(
			"nope",
		);
		expect(() => copyOf(params({ pinned_template: "bad name" }))).toThrow(
			ApiError,
		);
		expect(
			await codeOf(async () => copyOf(params({ pinned_template: "bad name" }))),
		).toBe("bad_params");
	});

	test("the request carries the saved templates, so the review resolves for the channel and the hash does not change", async () => {
		const w = world();
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "demo",
			variants: { en: EN, ko: KO },
		});
		await w.route("POST", "/api/publishing/channels/Main/defaults", {
			pinned_variant: "ko",
		});
		await w.route("POST", "/api/publishing/channels/Reels/defaults", {
			pinned_variant: "en",
		});
		await w.save({ title: "A short", pinned_template: "demo" });
		const review = async (channel: string) => {
			const worker = JSON.parse(
				JSON.stringify(
					publishWorkerParams(w.project, { channel }, w.publisher, false),
				),
			);
			const { request, file } = requestOf(w.publisher, worker);
			expect(request.pinnedTemplates?.map((t) => t.name)).toEqual(["demo"]);
			return (await w.publisher.review(request, file)).review;
		};
		const main = await review("Main");
		const reels = await review("Reels");
		// the same video, two channels, two variants: each gets its own words
		expect(main.pinned).toMatchObject({ source: "variant", variant: "ko" });
		expect(main.pinned.text).toBe(KO);
		expect(reels.pinned).toMatchObject({ source: "variant", variant: "en" });
		expect(reels.pinned.text).toBe(EN);
		expect(main.problems).toEqual([]);
		// the pinned comment is no input of the hash: another variant or no template gives the same hash for the same channel
		await w.route("POST", "/api/publishing/channels/Main/defaults", {
			pinned_variant: "en",
		});
		const sameChannel = await review("Main");
		expect(sameChannel.pinned.text).toBe(EN);
		expect(sameChannel.hash).toBe(main.hash);
		await w.save({ pinned_template: "" });
		expect((await review("Main")).hash).toBe(main.hash);
		expect((await review("Main")).lines).toContain("pinned comment: none");
	});

	test("a template deleted or a variant missing at review time is a problem of the review", async () => {
		const w = world();
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "demo",
			variants: { en: EN },
		});
		await w.save({ title: "A short", pinned_template: "demo" });
		const problems = async () => {
			const worker = JSON.parse(
				JSON.stringify(
					publishWorkerParams(
						w.project,
						{ channel: "Main" },
						w.publisher,
						false,
					),
				),
			);
			const { request, file } = requestOf(w.publisher, worker);
			return (await w.publisher.review(request, file)).review.problems;
		};
		expect((await problems()).join()).toContain(
			"has no pinned comment variant",
		);
		await w.route("POST", "/api/publishing/channels/Main/defaults", {
			pinned_variant: "ko",
		});
		expect((await problems()).join()).toContain('has no "ko" variant');
		await w.route("DELETE", "/api/publishing/pinned-templates/demo");
		expect((await problems()).join()).toContain('"demo" does not exist');
	});

	test("a setting that is sent and is changed through the port after the review is a new approval: category, privacy, description and tags; the pinned comment's settings are not", async () => {
		const w = world();
		await w.save({ title: "A short", description: "Words.", tags: ["a"] });
		const hash = async () => {
			const worker = JSON.parse(
				JSON.stringify(
					publishWorkerParams(
						w.project,
						{ channel: "Main" },
						w.publisher,
						false,
					),
				),
			);
			const { request, file } = requestOf(w.publisher, worker);
			return (await w.publisher.review(request, file)).review.hash;
		};
		const defaults = (body: { [k: string]: Json }) =>
			w.route("POST", "/api/publishing/channels/Main/defaults", body, false);
		const base = await hash();
		const seen = new Set([base]);
		for (const [field, value, clear] of [
			["category_id", "10", null],
			["privacy_status", "unlisted", null],
			["description", "Footer words.", null],
			["tags", ["demo"], null],
		] as const) {
			await defaults({ [field]: value });
			const changed = await hash();
			expect(changed).not.toBe(base);
			seen.add(changed);
			await defaults({ [field]: clear });
			// back to the first state: the first approval is the one that fits again
			expect(await hash()).toBe(base);
		}
		expect(seen.size).toBe(5);
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "demo",
			variants: { en: EN },
		});
		await defaults({
			pinned_variant: "en",
			pinned_overrides: { demo: "Own words." },
		});
		expect(await hash()).toBe(base);
	});
});

describe("a schedule", () => {
	test("is refused while the template cannot be resolved and made once it can; its approval is the same hash", async () => {
		const w = world();
		const T0 = Date.parse("2026-11-26T00:00:00Z");
		const scheduler = new PublishScheduler({
			publisher: w.publisher,
			run: async () => ({ kind: "failed", error: "not run in this test" }),
			hold: { held: false, acquire() {}, release() {} },
			now: () => T0,
		});
		const at = new Date(T0 + 3_600_000).toISOString();
		await w.route("POST", "/api/publishing/pinned-templates", {
			name: "demo",
			variants: { en: EN },
		});
		await w.save({ title: "A short", pinned_template: "demo" });
		const reviewed = async () => {
			const worker = JSON.parse(
				JSON.stringify(
					publishWorkerParams(
						w.project,
						{ channel: "Main" },
						w.publisher,
						false,
					),
				),
			);
			const { request, file } = requestOf(w.publisher, worker);
			return (await w.publisher.review(request, file)).review;
		};
		// no variant for the channel: the review has a problem, and the schedule is not made
		const blocked = await reviewed();
		expect(blocked.problems.join()).toContain("has no pinned comment variant");
		const refused = await errorOf(() =>
			scheduler.create(
				w.project,
				{ channel: "Main", approval: blocked.hash },
				at,
			),
		);
		expect(refused?.body.code).toBe("bad_params");
		expect(refused?.body.message).toContain("not scheduled:");
		expect(scheduler.list()).toHaveLength(0);
		// with the variant chosen the hash is the same one, and the schedule is made
		await w.route("POST", "/api/publishing/channels/Main/defaults", {
			pinned_variant: "en",
		});
		const ok = await reviewed();
		expect(ok.problems).toEqual([]);
		expect(ok.hash).toBe(blocked.hash);
		const made = await scheduler.create(
			w.project,
			{ channel: "Main", approval: ok.hash },
			at,
		);
		expect(made.approval).toBe(ok.hash);
		scheduler.stop();
	});
});

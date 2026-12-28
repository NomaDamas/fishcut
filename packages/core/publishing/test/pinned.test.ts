// Pinned comment templates (glossary 고정 댓글 템플릿, #1867): the resolution for one channel, the review that shows it, the
// templates in the store, and the channel settings patch. Every text here is made up; nothing calls a service.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applyDefaultsPatch,
	type Channel,
	MemoryVault,
	type PinnedTemplate,
	type PublishCopy,
	Publisher,
	type PublishRequest,
	parseVariants,
	pinnedLines,
	pinnedOf,
	problems,
	resolvePinned,
	review,
	templateName,
	variantKey,
} from "../index.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const TWO_LINES_EN = "We build things.\n\n- Site: https://example.test/a";
const TEMPLATES: PinnedTemplate[] = [
	{
		name: "demo",
		variants: {
			ko: "우리가 만듭니다.\n\n- 사이트: https://example.test/a",
			en: TWO_LINES_EN,
		},
	},
	{ name: "solo", variants: { en: "Only English." } },
];

const channel = (
	defaults?: Channel["defaults"],
	platform = "youtube",
): Channel => ({
	id: "ch_1",
	platform: platform as Channel["platform"],
	name: "Main",
	createdAt: "2026-11-26T00:00:00Z",
	...(defaults ? { defaults } : {}),
});

const copyOf = (extra: Partial<PublishCopy> = {}): PublishCopy => ({
	title: "A test short",
	description: "Words that go out.",
	tags: ["a"],
	pinnedComment: "",
	...extra,
});

const FILE = { name: "short.mp4", bytes: 10, sha256: "ab".repeat(32) };

function requestOf(
	extra: Partial<PublishRequest> & { channel: Channel; copy: PublishCopy },
): PublishRequest {
	return {
		privacy: "private",
		madeForKids: false,
		containsSyntheticMedia: false,
		pinnedTemplates: TEMPLATES,
		...extra,
	};
}

describe("resolvePinned", () => {
	const resolve = (c: Channel, copy: Partial<PublishCopy>) =>
		resolvePinned({ copy: copyOf(copy), channel: c, templates: TEMPLATES });

	test("a video that names no template and writes no words has none", () => {
		expect(resolve(channel(), {})).toEqual({
			source: "none",
			text: null,
			problems: [],
		});
	});

	test("the template's variant for the channel's variant key", () => {
		const en = resolve(channel({ pinnedVariant: "en" }), {
			pinnedTemplate: "demo",
		});
		expect(en).toMatchObject({
			source: "variant",
			text: TWO_LINES_EN,
			variant: "en",
			named: "demo",
		});
		const ko = resolve(channel({ pinnedVariant: "ko" }), {
			pinnedTemplate: "demo",
		});
		expect(ko.text).toContain("우리가 만듭니다.");
		expect(ko.problems).toEqual([]);
	});

	test("the channel's own text for the template wins over its variant, and needs no variant key", () => {
		const r = resolve(
			channel({ pinnedOverrides: { demo: "  Only on this channel.  " } }),
			{ pinnedTemplate: "demo" },
		);
		expect(r).toMatchObject({
			source: "channel",
			text: "Only on this channel.",
			named: "demo",
		});
		const both = resolve(
			channel({ pinnedVariant: "en", pinnedOverrides: { demo: "Own." } }),
			{ pinnedTemplate: "demo" },
		);
		expect(both.text).toBe("Own.");
		// the override is for one template only
		expect(
			resolve(
				channel({ pinnedVariant: "en", pinnedOverrides: { demo: "Own." } }),
				{
					pinnedTemplate: "solo",
				},
			).text,
		).toBe("Only English.");
	});

	test("words written for the video win over the template, even a missing one", () => {
		const r = resolve(channel({ pinnedVariant: "en" }), {
			pinnedComment: "  Written by hand.  ",
			pinnedTemplate: "demo",
		});
		expect(r).toMatchObject({
			source: "copy",
			text: "Written by hand.",
			named: "demo",
			problems: [],
		});
		expect(
			resolve(channel(), { pinnedComment: "x", pinnedTemplate: "gone" })
				.problems,
		).toEqual([]);
	});

	test("a template that is not saved is a problem, not a silent none", () => {
		const r = resolve(channel({ pinnedVariant: "en" }), {
			pinnedTemplate: "gone",
		});
		expect(r.source).toBe("unresolved");
		expect(r.text).toBeNull();
		expect(r.problems.join()).toContain('"gone" does not exist');
		// a channel's own text for a template that does not exist is not read either
		expect(
			resolve(channel({ pinnedOverrides: { gone: "x" } }), {
				pinnedTemplate: "gone",
			}).source,
		).toBe("unresolved");
	});

	test("a channel with no variant is a problem; the only variant of a template is not picked for it", () => {
		const r = resolve(channel(), { pinnedTemplate: "solo" });
		expect(r.source).toBe("unresolved");
		expect(r.text).toBeNull();
		expect(r.problems[0]).toContain("has no pinned comment variant");
		expect(r.problems[0]).toContain("not guessed from the language");
		const empty = resolve(channel({ description: "x" }), {
			pinnedTemplate: "demo",
		});
		expect(empty.source).toBe("unresolved");
	});

	test("a variant the template lacks is a problem that says what it has; no other variant stands in", () => {
		const r = resolve(channel({ pinnedVariant: "ko" }), {
			pinnedTemplate: "solo",
		});
		expect(r.source).toBe("unresolved");
		expect(r.text).toBeNull();
		expect(r.variant).toBe("ko");
		expect(r.problems[0]).toContain('has no "ko" variant');
		expect(r.problems[0]).toContain("the template has en");
		// a variant that is only blank in the file is missing too
		const blank = resolvePinned({
			copy: copyOf({ pinnedTemplate: "x" }),
			channel: channel({ pinnedVariant: "en" }),
			templates: [{ name: "x", variants: { en: "  " } }],
		});
		expect(blank.source).toBe("unresolved");
	});

	test("names that are also Object.prototype keys are not read as saved words", () => {
		const t: PinnedTemplate[] = [
			{ name: "constructor", variants: { en: "ok" } },
		];
		const r = resolvePinned({
			copy: copyOf({ pinnedTemplate: "constructor" }),
			channel: channel({ pinnedVariant: "toString" }),
			templates: t,
		});
		expect(r.source).toBe("unresolved");
		const o = resolvePinned({
			copy: copyOf({ pinnedTemplate: "demo" }),
			channel: channel({ pinnedVariant: "en" }),
			templates: [{ name: "demo", variants: { en: "x" } }],
		});
		expect(o.text).toBe("x");
		// a channel with overrides = {} does not find "constructor" there
		expect(
			resolvePinned({
				copy: copyOf({ pinnedTemplate: "constructor" }),
				channel: channel({ pinnedVariant: "en", pinnedOverrides: {} }),
				templates: t,
			}).text,
		).toBe("ok");
	});
});

describe("the review of a channel", () => {
	test("shows the words one line each and says the person posts and pins them by hand", () => {
		const r = review(
			requestOf({
				channel: channel({ pinnedVariant: "en" }),
				copy: copyOf({ pinnedTemplate: "demo" }),
			}),
			FILE,
		);
		expect(r.problems).toEqual([]);
		expect(r.pinned).toMatchObject({ source: "variant", variant: "en" });
		const at = r.lines.findIndex((l) => l.startsWith("pinned comment ("));
		expect(at).toBeGreaterThan(0);
		expect(r.lines[at]).toContain('template "demo", variant "en"');
		expect(r.lines[at]).toContain(
			"post it and pin it by hand after the upload",
		);
		expect(r.lines.slice(at + 1, at + 4)).toEqual([
			"  We build things.",
			"  ",
			"  - Site: https://example.test/a",
		]);
		// every line is one line: a terminal listing prints each as it is
		expect(r.lines.every((l) => !l.includes("\n"))).toBe(true);
		expect(r.lines.at(-1)).toMatch(/^approval: [0-9a-f]{64}$/);
	});

	test("says none when the video has none", () => {
		const r = review(requestOf({ channel: channel(), copy: copyOf() }), FILE);
		expect(r.lines).toContain("pinned comment: none");
		expect(r.problems).toEqual([]);
	});

	test("words written for the video are shown as such and win over the template", () => {
		const r = review(
			requestOf({
				channel: channel({ pinnedVariant: "en" }),
				copy: copyOf({ pinnedComment: "By hand.", pinnedTemplate: "demo" }),
			}),
			FILE,
		);
		expect(r.lines.join("\n")).toContain(
			'pinned comment (written for this video; the template "demo" is not used;',
		);
		expect(r.lines).toContain("  By hand.");
		expect(r.problems).toEqual([]);
	});

	test("a missing template, variant or variant text is a problem; nothing falls back", () => {
		const cases: [Channel, Partial<PublishCopy>, string][] = [
			[
				channel({ pinnedVariant: "en" }),
				{ pinnedTemplate: "gone" },
				"does not exist",
			],
			[channel(), { pinnedTemplate: "demo" }, "has no pinned comment variant"],
			[
				channel({ pinnedVariant: "fr" }),
				{ pinnedTemplate: "demo" },
				'has no "fr" variant',
			],
		];
		for (const [c, copy, why] of cases) {
			const r = review(requestOf({ channel: c, copy: copyOf(copy) }), FILE);
			expect(r.problems.some((p) => p.includes(why))).toBe(true);
			expect(r.pinned.text).toBeNull();
			expect(r.lines.join("\n")).toContain(
				"has no words for this channel (see problems)",
			);
		}
		// a request built without the templates (an old caller) cannot resolve a named one
		const none = problems(
			{
				...requestOf({
					channel: channel({ pinnedVariant: "en" }),
					copy: copyOf({ pinnedTemplate: "demo" }),
				}),
				pinnedTemplates: undefined,
			},
			FILE,
		);
		expect(none.join()).toContain("does not exist");
	});

	test("the pinned comment is not part of the approval hash", () => {
		const base = requestOf({
			channel: channel({ pinnedVariant: "en" }),
			copy: copyOf(),
		});
		const plain = review(base, FILE).hash;
		const withTemplate = review(
			{ ...base, copy: copyOf({ pinnedTemplate: "demo" }) },
			FILE,
		).hash;
		const changedText = review(
			{
				...base,
				copy: copyOf({ pinnedTemplate: "demo" }),
				pinnedTemplates: [{ name: "demo", variants: { en: "Changed." } }],
			},
			FILE,
		).hash;
		const written = review(
			{ ...base, copy: copyOf({ pinnedComment: "Hand." }) },
			FILE,
		).hash;
		const unresolved = review(
			{ ...base, copy: copyOf({ pinnedTemplate: "gone" }) },
			FILE,
		).hash;
		expect(withTemplate).toBe(plain);
		expect(changedText).toBe(plain);
		expect(written).toBe(plain);
		expect(unresolved).toBe(plain);
		// a word that is sent still changes it
		expect(
			review({ ...base, copy: copyOf({ title: "Another" }) }, FILE).hash,
		).not.toBe(plain);
	});

	test("the same words come for Instagram and TikTok channels", () => {
		for (const platform of ["instagram", "tiktok"]) {
			const r = review(
				requestOf({
					channel: channel({ pinnedVariant: "ko" }, platform),
					copy: copyOf({ pinnedTemplate: "demo" }),
				}),
				FILE,
			);
			expect(r.pinned.text).toContain("우리가 만듭니다.");
			expect(r.problems).toEqual([]);
		}
	});

	test("pinnedOf and pinnedLines agree with the review", () => {
		const request = requestOf({
			channel: channel({ pinnedVariant: "en" }),
			copy: copyOf({ pinnedTemplate: "solo" }),
		});
		expect(pinnedLines(pinnedOf(request))).toEqual(
			review(request, FILE).lines.filter(
				(l) => l.startsWith("pinned comment") || l === "  Only English.",
			),
		);
	});
});

describe("names, keys and texts", () => {
	test("a template name has no spaces and does not start with punctuation", () => {
		for (const ok of [
			"sample",
			"demo-2",
			"한글 이름".replace(" ", ""),
			"a.b_c",
		])
			expect(templateName(ok)).toBe(ok);
		for (const bad of [
			"",
			" a",
			"a b",
			"-a",
			"__proto__",
			"a/b",
			"x".repeat(65),
			3,
			null,
		])
			expect(() => templateName(bad)).toThrow();
	});

	test("a variant key is a short lowercase slug, free text, not a language code", () => {
		for (const ok of ["ko", "en", "en-gb", "casual", "v2"])
			expect(variantKey(ok)).toBe(ok);
		for (const bad of [
			"",
			"KO",
			"1a",
			"a b",
			"__proto__",
			"x".repeat(17),
			1,
			null,
		])
			expect(() => variantKey(bad)).toThrow();
	});

	test("variants are an object of at least one key and text; texts are trimmed and checked", () => {
		expect(parseVariants({ en: " hi \n", ko: "안녕" })).toEqual({
			en: "hi",
			ko: "안녕",
		});
		for (const bad of [
			{},
			[],
			"x",
			null,
			{ en: "" },
			{ en: "  " },
			{ EN: "x" },
			{ en: 1 },
			{ en: "a\u0000b" },
			{ en: "x".repeat(10_001) },
		])
			expect(() => parseVariants(bad as never)).toThrow();
		// tab and line breaks are fine
		expect(parseVariants({ en: "a\tb\r\nc" }).en).toBe("a\tb\r\nc");
	});
});

describe("templates in the store", () => {
	function world() {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-pinned-"));
		dirs.push(dir);
		const publisher = new Publisher({
			dir: join(dir, "publishing"),
			vault: new MemoryVault(),
			fetch: (() => {
				throw new Error("no network in this test");
			}) as unknown as typeof fetch,
		});
		for (const [id, name, platform] of [
			["ch_yt", "Main", "youtube"],
			["ch_ig", "Reels", "instagram"],
		] as const)
			publisher.store.saveChannel({
				id,
				platform,
				name,
				createdAt: "2026-11-26T00:00:00Z",
			});
		return { publisher, dir };
	}

	test("creates, lists, replaces in place and removes", () => {
		const { publisher } = world();
		expect(publisher.pinnedTemplates()).toEqual([]);
		expect(publisher.setPinnedTemplate("demo", { en: "One" })).toMatchObject({
			created: true,
		});
		expect(publisher.setPinnedTemplate("other", { en: "Two" }).created).toBe(
			true,
		);
		// replacing keeps the place and replaces ALL variants
		const r = publisher.setPinnedTemplate("demo", { ko: "하나" });
		expect(r.created).toBe(false);
		expect(publisher.pinnedTemplates()).toEqual([
			{ name: "demo", variants: { ko: "하나" } },
			{ name: "other", variants: { en: "Two" } },
		]);
		expect(publisher.removePinnedTemplate("demo")).toEqual({
			removed: true,
			channels: 0,
			copies: 0,
		});
		expect(publisher.removePinnedTemplate("demo").removed).toBe(false);
		expect(publisher.pinnedTemplates().map((t) => t.name)).toEqual(["other"]);
	});

	test("a wrong name or text saves nothing", () => {
		const { publisher } = world();
		publisher.setPinnedTemplate("demo", { en: "One" });
		for (const [name, variants] of [
			["bad name", { en: "x" }],
			["demo", {}],
			["demo", { EN: "x" }],
			["demo", { en: "" }],
		] as const)
			expect(() => publisher.setPinnedTemplate(name, variants)).toThrow();
		expect(publisher.pinnedTemplates()).toEqual([
			{ name: "demo", variants: { en: "One" } },
		]);
	});

	test("removing a template clears every channel's own text for it and counts the saved words that still name it", () => {
		const { publisher } = world();
		publisher.setPinnedTemplate("demo", { en: "One" });
		publisher.setPinnedTemplate("keep", { en: "Two" });
		publisher.setChannelDefaults("Main", {
			pinned_variant: "en",
			pinned_overrides: { demo: "Own demo", keep: "Own keep" },
		});
		publisher.setChannelDefaults("Reels", {
			pinned_overrides: { demo: "Only demo" },
		});
		publisher.saveCopy("/p/one", copyOf({ pinnedTemplate: "demo" }), "x");
		publisher.saveCopy("/p/two", copyOf({ pinnedTemplate: "keep" }), "x");
		expect(publisher.removePinnedTemplate("demo")).toEqual({
			removed: true,
			channels: 2,
			copies: 1,
		});
		expect(publisher.store.channel("ch_yt")?.defaults).toEqual({
			pinnedVariant: "en",
			pinnedOverrides: { keep: "Own keep" },
		});
		// a channel left with nothing keeps no empty defaults
		expect(publisher.store.channel("ch_ig")).not.toHaveProperty("defaults");
		// the saved words still name it: their review will say so
		expect(publisher.store.state().copies["/p/one"]?.pinnedTemplate).toBe(
			"demo",
		);
	});

	test("a state file written before this change has no templates and reads as none", () => {
		const { publisher } = world();
		expect(publisher.store.state().pinnedTemplates).toBeUndefined();
		expect(publisher.store.pinnedTemplates()).toEqual([]);
	});
});

describe("applyDefaultsPatch", () => {
	test("sets what is given and leaves the rest", () => {
		const first = applyDefaultsPatch(
			undefined,
			{
				description: "d",
				tags: ["a", " b "],
				privacy_status: "unlisted",
				category_id: "28",
			},
			TEMPLATES,
		);
		expect(first).toEqual({
			description: "d",
			tags: ["a", "b"],
			privacyStatus: "unlisted",
			categoryId: "28",
		});
		const second = applyDefaultsPatch(
			first,
			{ pinned_variant: "en" },
			TEMPLATES,
		);
		expect(second).toEqual({ ...first, pinnedVariant: "en" });
	});

	test("null clears, an empty text clears, and a channel with nothing left has no defaults", () => {
		const d = {
			description: "d",
			tags: ["a"],
			pinnedVariant: "en",
			categoryId: "22",
			privacyStatus: "public" as const,
		};
		expect(
			applyDefaultsPatch(
				d,
				{
					description: null,
					tags: [],
					category_id: "",
					privacy_status: null,
					pinned_variant: null,
				},
				TEMPLATES,
			),
		).toBeUndefined();
		expect(
			applyDefaultsPatch(d, { description: "" }, TEMPLATES),
		).not.toHaveProperty("description");
	});

	test("settings stored that this version does not know are carried over untouched", () => {
		const stored = { description: "d", futureSetting: { a: 1 } } as never;
		const out = applyDefaultsPatch(
			stored,
			{ pinned_variant: "ko" },
			TEMPLATES,
		) as Record<string, unknown>;
		expect(out.futureSetting).toEqual({ a: 1 });
		expect(out.pinnedVariant).toBe("ko");
	});

	test("own texts merge by template name: set, remove one, clear all", () => {
		const a = applyDefaultsPatch(
			undefined,
			{ pinned_overrides: { demo: " One " } },
			TEMPLATES,
		);
		expect(a?.pinnedOverrides).toEqual({ demo: "One" });
		const b = applyDefaultsPatch(
			a,
			{ pinned_overrides: { solo: "Two" } },
			TEMPLATES,
		);
		expect(b?.pinnedOverrides).toEqual({ demo: "One", solo: "Two" });
		const c = applyDefaultsPatch(
			b,
			{ pinned_overrides: { demo: null } },
			TEMPLATES,
		);
		expect(c?.pinnedOverrides).toEqual({ solo: "Two" });
		expect(
			applyDefaultsPatch(c, { pinned_overrides: { solo: null } }, TEMPLATES),
		).toBeUndefined();
		expect(
			applyDefaultsPatch(b, { pinned_overrides: null }, TEMPLATES),
		).toBeUndefined();
		// an empty patch object changes nothing
		expect(applyDefaultsPatch(b, { pinned_overrides: {} }, TEMPLATES)).toEqual(
			b,
		);
	});

	test("refuses a wrong patch and says why; nothing is applied half way", () => {
		const stored = { description: "d" };
		const bad: unknown[] = [
			null,
			[],
			"x",
			{},
			{ unknown: 1 },
			{ description: 1 },
			{ description: "  " },
			{ description: "x".repeat(5001) },
			{ tags: "a" },
			{ tags: [1] },
			{ tags: [""] },
			{ tags: Array.from({ length: 51 }, () => "t") },
			{ category_id: "abc" },
			{ category_id: 22 },
			{ category_id: "1234" },
			{ privacy_status: "open" },
			{ privacy_status: "" },
			{ pinned_variant: "KO" },
			{ pinned_variant: 3 },
			{ pinned_overrides: "x" },
			{ pinned_overrides: [] },
			{ pinned_overrides: { demo: "" } },
			{ pinned_overrides: { "bad name": "x" } },
			// a template that does not exist
			{ pinned_overrides: { missing: "x" } },
			// one wrong field spoils the whole patch
			{ pinned_variant: "en", description: 1 },
		];
		for (const patch of bad)
			expect(() => applyDefaultsPatch(stored, patch, TEMPLATES)).toThrow();
		expect(stored).toEqual({ description: "d" });
	});
});

describe("Publisher.setChannelDefaults", () => {
	function world() {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-defaults-"));
		dirs.push(dir);
		const publisher = new Publisher({
			dir: join(dir, "publishing"),
			vault: new MemoryVault(),
			fetch: (() => {
				throw new Error("no network in this test");
			}) as unknown as typeof fetch,
		});
		publisher.store.saveChannel({
			id: "ch_yt",
			platform: "youtube",
			name: "Main",
			createdAt: "2026-11-26T00:00:00Z",
			defaults: { description: "Common words", futureSetting: 1 } as never,
		});
		return publisher;
	}

	test("by id or name; keeps the other fields and the other channel fields", () => {
		const publisher = world();
		publisher.setPinnedTemplate("demo", { en: "One", ko: "하나" });
		const saved = publisher.setChannelDefaults("Main", {
			pinned_variant: "ko",
			pinned_overrides: { demo: "Own" },
			tags: ["x"],
		});
		expect(saved.defaults).toEqual({
			description: "Common words",
			futureSetting: 1,
			pinnedVariant: "ko",
			pinnedOverrides: { demo: "Own" },
			tags: ["x"],
		} as never);
		const again = publisher.setChannelDefaults("ch_yt", {
			pinned_variant: null,
		});
		expect(again.defaults).not.toHaveProperty("pinnedVariant");
		expect(again.defaults?.pinnedOverrides).toEqual({ demo: "Own" });
		expect(publisher.store.channel("ch_yt")).toMatchObject({
			id: "ch_yt",
			name: "Main",
			platform: "youtube",
		});
	});

	test("an unknown channel and a wrong patch throw and change nothing", () => {
		const publisher = world();
		const before = JSON.stringify(publisher.store.state());
		expect(() =>
			publisher.setChannelDefaults("nope", { pinned_variant: "en" }),
		).toThrow(/no channel/);
		expect(() =>
			publisher.setChannelDefaults("Main", { pinned_variant: "EN" }),
		).toThrow();
		expect(() =>
			publisher.setChannelDefaults("Main", {
				pinned_overrides: { missing: "x" },
			}),
		).toThrow(/no pinned comment template/);
		expect(JSON.stringify(publisher.store.state())).toBe(before);
	});
});

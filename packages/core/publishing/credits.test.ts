// 출처 표기 from 출처 기록 (the words and the list: credits.ts; reading the document: document-credits.ts): which lines a
// publish must carry, how they join the saved words, and that a fetched file stays in the media bin like any imported file.
import { describe, expect, test } from "bun:test";
import { dropUnusedAssets, isImportedFile } from "../commands/edit.ts";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import {
	type Asset,
	CAPTURE_PROVIDER,
	createDocument,
	originParams,
	type Segment,
	type VideoDocument,
} from "../document/index.ts";
import { licenseInfoOf } from "../kernel/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import {
	CREDIT_WORDS,
	creditLine,
	creditWords,
	licenseLabel,
	withCredits,
} from "./credits.ts";
import { creditsOf } from "./document-credits.ts";
import { compose, review } from "./review.ts";
import type { Channel } from "./types.ts";

const record = (over: Record<string, unknown> = {}) => ({
	source: "openverse",
	source_id: "id-1",
	source_url: "https://freesound.org/people/a/sounds/1/",
	title: "Rain <loop>",
	author: "Ann\nB",
	author_url: null,
	license_id: "CC-BY-4.0",
	license_url: "https://creativecommons.org/licenses/by/4.0/",
	attribution_text: "x",
	fetched_at: "2026-11-15T00:00:00.000Z",
	via: "freesound",
	preview_only: true,
	...over,
});
const asset = (
	id: string,
	params: Record<string, unknown> | undefined,
	duration = 4_000_000,
): Asset => ({
	id,
	kind: "audio",
	props: { duration_us: duration },
	...(params
		? {
				provenance: {
					provider: "openverse",
					recipe_hash: "0".repeat(64),
					params: params as never,
				},
			}
		: {}),
});
const seg = (
	id: string,
	assetId: string,
	over: Partial<Segment> = {},
): Segment =>
	({
		id,
		kind: "audio",
		asset_id: assetId,
		at_us: 0,
		duration_us: 4_000_000,
		source: { in_us: 0, out_us: 4_000_000 },
		timing: "planned",
		props: {},
		...over,
	}) as unknown as Segment;
const doc = (
	assets: Asset[],
	segments: Segment[],
	language?: string,
): VideoDocument =>
	({
		assets,
		tracks: [{ id: "t", type: "audio", segments }],
		...(language ? { language } : {}),
	}) as unknown as VideoDocument;

describe("creditsOf", () => {
	test("site licenses and the Public Domain Mark (#1257): a credit only where the license asks for one", () => {
		const one = (id: string, license: string, url: string) =>
			asset(
				id,
				record({
					source: "pexels",
					source_url: `https://example.org/${id}`,
					license_id: license,
					license_url: url,
					via: null,
				}),
			);
		const d = doc(
			[
				one("pexels", "LicenseRef-Pexels", "https://www.pexels.com/license/"),
				one(
					"pixabay",
					"LicenseRef-Pixabay",
					"https://pixabay.com/service/license-summary/",
				),
				one(
					"pdm",
					"LicenseRef-PDM-1.0",
					"https://creativecommons.org/publicdomain/mark/1.0/",
				),
				one(
					"sa",
					"CC-BY-SA-4.0",
					"https://creativecommons.org/licenses/by-sa/4.0/",
				),
			],
			["pexels", "pixabay", "pdm", "sa"].map((x) => seg(x, x)),
		);
		const c = creditsOf(d);
		// every site license allowed so far asks no credit line; CC BY-SA does, and states its share-alike condition
		expect(c.optional.map((l) => l.split(", ")[2])).toEqual([
			"Pexels License (https://www.pexels.com/license/)",
			"Pixabay Content License (https://pixabay.com/service/license-summary/)",
			"Public Domain Mark 1.0 (https://creativecommons.org/publicdomain/mark/1.0/)",
		]);
		expect(c.required).toEqual([
			'"Rain loop", Ann B, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/), 동일조건변경허락(CC BY-SA), https://example.org/sa',
		]);
		expect(licenseLabel("LicenseRef-Pexels")).toBe("Pexels License");
		expect(licenseLabel("CC-BY-SA-4.0")).toBe("CC BY-SA 4.0");
	});

	test("NASA media and the Coverr API (#1257): required lines that state NASA and 비상업 이용만", () => {
		const one = (id: string, license: string, url: string, author: string) =>
			asset(
				id,
				record({
					source: id,
					source_url: `https://example.org/${id}`,
					author,
					license_id: license,
					license_url: url,
					via: null,
				}),
			);
		const c = creditsOf(
			doc(
				[
					one(
						"nasa",
						"LicenseRef-NASA-Media",
						"https://www.nasa.gov/nasa-brand-center/images-and-media/",
						"NASA",
					),
					one(
						"coverr",
						"LicenseRef-Coverr-API",
						"https://api.coverr.co/docs/",
						"Coverr",
					),
				],
				["nasa", "coverr"].map((x) => seg(x, x)),
			),
		);
		expect(c.optional).toEqual([]);
		expect(c.required).toEqual([
			'"Rain loop", NASA, NASA Images and Media Usage Guidelines (https://www.nasa.gov/nasa-brand-center/images-and-media/), NASA 제공, NASA가 보증하지 않음, https://example.org/nasa',
			'"Rain loop", Coverr, Coverr API (non-commercial) (https://api.coverr.co/docs/), 비상업 이용만, https://example.org/coverr',
		]);
		expect(licenseInfoOf("LicenseRef-Coverr-API")?.commercial).toBe(false);
		expect(licenseInfoOf("CC-BY-SA-4.0")?.commercial).toBe(true);
	});

	test("CC BY is required, CC0 optional; only playing segments count; one line per source page", () => {
		const d = doc(
			[
				asset("by", record()),
				asset(
					"cc0",
					record({
						source_url: "https://freesound.org/people/a/sounds/2/",
						license_id: "CC0-1.0",
						license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
						title: "Hit",
					}),
				),
				asset("same", record()),
				asset(
					"unused",
					record({ source_url: "https://freesound.org/people/a/sounds/3/" }),
				),
				asset(
					"off",
					record({ source_url: "https://freesound.org/people/a/sounds/4/" }),
				),
				asset(
					"nc",
					record({
						source_url: "https://freesound.org/people/a/sounds/5/",
						license_id: "CC-BY-NC-4.0",
					}),
				),
				asset("made", { model: "x", prompt: "y" }),
				asset("plain", undefined),
			],
			[
				seg("s1", "by"),
				seg("s2", "cc0"),
				seg("s3", "same"),
				seg("s4", "off", { disabled: true }),
				seg("s5", "nc"),
				seg("s6", "made"),
				seg("s7", "plain"),
			],
		);
		const c = creditsOf(d);
		expect(c.required).toEqual([
			'"Rain loop", Ann B, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), https://freesound.org/people/a/sounds/1/',
		]);
		expect(c.optional).toEqual([
			'"Hit", Ann B, CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/), https://freesound.org/people/a/sounds/2/',
		]);
	});

	test("a segment that plays part of the file says 잘라 씀", () => {
		const d = doc(
			[asset("by", record())],
			[
				seg("s", "by", {
					source: { in_us: 500_000, out_us: 4_000_000 },
				} as Partial<Segment>),
			],
		);
		expect(creditsOf(d).required[0]?.endsWith(", 잘라 씀")).toBe(true);
		const tail = doc(
			[asset("by", record())],
			[
				seg("s", "by", {
					source: { in_us: 0, out_us: 2_000_000 },
				} as Partial<Segment>),
			],
		);
		expect(creditsOf(tail).required[0]?.endsWith(", 잘라 씀")).toBe(true);
		const whole = doc(
			[asset("by", record())],
			[
				seg("s", "by", {
					source: { in_us: 20_000, out_us: 3_990_000 },
				} as Partial<Segment>),
			],
		);
		expect(creditsOf(whole).required[0]?.endsWith(", 잘라 씀")).toBe(false);
	});

	test("labels", () => {
		expect(licenseLabel("CC-BY-3.0")).toBe("CC BY 3.0");
		expect(licenseLabel("CC0-1.0")).toBe("CC0 1.0");
		expect(creditLine(record() as never, "trimmed")).toContain("잘라 씀");
	});
});

describe("withCredits and compose", () => {
	const line =
		'"Rain", Ann, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), https://x.example/1';
	test("adds a 출처 list, joins an existing one, never twice", () => {
		expect(withCredits("", [line])).toBe(`출처:\n- ${line}`);
		expect(withCredits("Fact.", [line])).toBe(`Fact.\n\n출처:\n- ${line}`);
		expect(
			withCredits("Fact.\n\n출처:\n- Docs: https://d.example\n", [line]),
		).toBe(`Fact.\n\n출처:\n- Docs: https://d.example\n- ${line}`);
		expect(withCredits(`Fact.\n\n출처:\n- ${line}`, [line])).toBe(
			`Fact.\n\n출처:\n- ${line}`,
		);
		expect(withCredits("Fact.", [])).toBe("Fact.");
	});

	test("what goes out carries the required lines before the channel's own description, and the approval covers them", () => {
		const channel = {
			id: "c",
			name: "mine",
			platform: "youtube",
			defaults: { description: "Channel footer" },
		} as unknown as Channel;
		const base = {
			channel,
			copy: { title: "T", description: "Fact.", tags: [], pinnedComment: "" },
			privacy: "private" as const,
			madeForKids: false,
			containsSyntheticMedia: false,
		};
		const withLine = { ...base, credits: [line] };
		expect(compose(withLine).description).toBe(
			`Fact.\n\n출처:\n- ${line}\n\nChannel footer`,
		);
		const file = { name: "a.mp4", bytes: 1, sha256: "0".repeat(64) };
		const a = review(base, file);
		const b = review(withLine, file);
		expect(a.hash).not.toBe(b.hash);
		expect(b.lines).toContain("credits: 1 CC BY line(s) in the description");
		expect(b.problems).toEqual([]);
	});
});

// The header and the marker follow the document's language (#1726); the names below are invented.
describe("the document's language (#1726)", () => {
	const part = {
		source: { in_us: 500_000, out_us: 4_000_000 },
	} as Partial<Segment>;
	const sound = record({
		title: "Soft Whoosh",
		author: "Jane Example",
		source_url: "https://sounds.example.org/people/jane/sounds/7/",
	});
	const playedInPart = (language?: string) =>
		doc([asset("by", sound)], [seg("s", "by", part)], language);
	const channel = {
		id: "c",
		name: "mine",
		platform: "youtube",
	} as unknown as Channel;
	const request = (
		description: string,
		credits: string[],
		language?: string,
	) => ({
		channel,
		copy: { title: "T", description, tags: [], pinnedComment: "" },
		privacy: "private" as const,
		madeForKids: false,
		containsSyntheticMedia: false,
		credits,
		...(language ? { language } : {}),
	});

	test("one table of words; Korean or unset gives Korean, every other language English", () => {
		expect(CREDIT_WORDS.ko).toEqual({
			header: "출처:",
			trimmed: "잘라 씀",
			modified: "고쳐 씀",
		});
		expect(CREDIT_WORDS.en).toEqual({
			header: "Sources:",
			trimmed: "trimmed",
			modified: "modified",
		});
		for (const korean of [undefined, "ko", "ko-kr", "kor"])
			expect(creditWords(korean), String(korean)).toBe(CREDIT_WORDS.ko);
		for (const other of ["en", "en-us", "ja", "fr-ca", "es"])
			expect(creditWords(other), other).toBe(CREDIT_WORDS.en);
	});

	test("the marker of a line that plays part of the file follows the language", () => {
		const korean = creditsOf(playedInPart()).required[0] ?? "";
		const kr = creditsOf(playedInPart("ko-kr")).required[0] ?? "";
		const english = creditsOf(playedInPart("en")).required[0] ?? "";
		const regional = creditsOf(playedInPart("en-us")).required[0] ?? "";
		expect(korean.endsWith(", 잘라 씀")).toBe(true);
		expect(kr).toBe(korean);
		expect(english).toBe(korean.replace(", 잘라 씀", ", trimmed"));
		expect(regional).toBe(english);
		expect(english).not.toContain("잘라 씀");
		// a file the video plays whole has no marker in any language
		const whole = doc([asset("by", sound)], [seg("s", "by")], "en");
		expect(creditsOf(whole).required[0]?.endsWith(", trimmed")).toBe(false);
		expect(creditLine(record() as never, "trimmed", "en")).toEndWith(
			", trimmed",
		);
		expect(creditLine(record() as never, "trimmed")).toEndWith(", 잘라 씀");
	});

	test("a document with no language takes its script style's: hey-claude and diagram are English, a Korean style and no style stay Korean", () => {
		const styled = (style: string | undefined, language?: string) => ({
			...playedInPart(language),
			...(style ? { style } : {}),
		});
		const korean = creditsOf(playedInPart()).required[0] ?? "";
		const english = korean.replace(", 잘라 씀", ", trimmed");
		for (const style of ["hey-claude", "diagram"])
			expect(creditsOf(styled(style)).required, style).toEqual([english]);
		for (const style of ["dev-demo", "what-if", "no-such-style", undefined])
			expect(creditsOf(styled(style)).required, String(style)).toEqual([
				korean,
			]);
		// the document's own language still decides over the style's
		expect(creditsOf(styled("hey-claude", "ko")).required).toEqual([korean]);
		expect(creditsOf(styled("dev-demo", "en")).required).toEqual([english]);
	});

	test("an English description with a Sources list gets the line at the end of that list, no header and no Korean", () => {
		const description = [
			"Why a famous guess about prime numbers still stands, in one minute.",
			"",
			"Sources:",
			"- Example Notes: https://notes.example.org/zeta",
			"- Example Paper: https://papers.example.org/zeta-zeros",
		].join("\n");
		const [line = ""] = creditsOf(playedInPart("en")).required;
		const out = withCredits(description, [line], "en");
		expect(out).toBe(`${description}\n- ${line}`);
		expect(line.endsWith(", trimmed")).toBe(true);
		expect(out).not.toContain("출처");
		expect(out).not.toContain("잘라 씀");
		expect(out.match(/Sources:/g)?.length).toBe(1);
		// the same text however the description ends, and a second pass adds nothing
		expect(withCredits(`${description}\n\n`, [line], "en")).toBe(out);
		expect(withCredits(out, [line], "en")).toBe(out);
	});

	test("an English description with no Sources list gets a Sources header; Korean and unset get 출처:", () => {
		const [line = ""] = creditsOf(playedInPart("en")).required;
		expect(withCredits("A fact.", [line], "en")).toBe(
			`A fact.\n\nSources:\n- ${line}`,
		);
		expect(withCredits("", [line], "en-us")).toBe(`Sources:\n- ${line}`);
		expect(withCredits("A fact.", [line], "ja")).toBe(
			`A fact.\n\nSources:\n- ${line}`,
		);
		expect(withCredits("A fact.", [line], "ko")).toBe(
			`A fact.\n\n출처:\n- ${line}`,
		);
		expect(withCredits("A fact.", [line])).toBe(`A fact.\n\n출처:\n- ${line}`);
	});

	test("a list that already has a header joins it whichever language the header or the document is in", () => {
		const line =
			'"Rain", Ann, CC BY 4.0 (https://x.example/by), https://x.example/1';
		const list = (header: string) =>
			`Fact.\n\n${header}\n- Docs: https://d.example`;
		for (const [header, language] of [
			["Sources:", "ko"],
			["Sources:", undefined],
			["출처:", "en"],
			["출처:", "en-us"],
			["Sources:", "en"],
			["출처:", "ko"],
		] as const)
			expect(
				withCredits(list(header), [line], language),
				`${header} ${language}`,
			).toBe(`${list(header)}\n- ${line}`);
		// only the exact header line counts: a sentence that mentions sources is not a list
		expect(withCredits("Sources: see below.", [line], "en")).toBe(
			`Sources: see below.\n\nSources:\n- ${line}`,
		);
	});

	test("compose and review: the language reaches the description, and a Korean request keeps its approval", () => {
		const file = { name: "a.mp4", bytes: 1, sha256: "0".repeat(64) };
		const [line = ""] = creditsOf(playedInPart("en")).required;
		const en = request("A fact.", [line], "en");
		expect(compose(en).description).toBe(`A fact.\n\nSources:\n- ${line}`);
		expect(review(en, file).problems).toEqual([]);
		const [koLine = ""] = creditsOf(playedInPart()).required;
		const plain = request("A fact.", [koLine]);
		const ko = request("A fact.", [koLine], "ko");
		expect(compose(plain).description).toBe(`A fact.\n\n출처:\n- ${koLine}`);
		expect(compose(ko).description).toBe(compose(plain).description);
		// the language is no input of the hash by itself: the words it changes are
		expect(review(ko, file).hash).toBe(review(plain, file).hash);
		expect(review(en, file).hash).not.toBe(review(plain, file).hash);
	});
});

describe("the media bin keeps a fetched file", () => {
	test("isImportedFile: plain and fetched files yes, made files no", () => {
		expect(isImportedFile(asset("a", undefined))).toBe(true);
		expect(isImportedFile(asset("b", record()))).toBe(true);
		expect(isImportedFile(asset("c", { model: "x" }))).toBe(false);
	});
	test("a picture cut out of a capture (#1951) stays like an imported file; another provider's picture does not", () => {
		const picture = (id: string, provider: string): Asset =>
			({
				id,
				kind: "image",
				props: { width: 1080, height: 900 },
				provenance: { provider, recipe_hash: "0".repeat(64) },
			}) as unknown as Asset;
		const crop = picture("crop", CAPTURE_PROVIDER);
		const frozen = picture("frozen", "fishcut.freeze");
		expect(isImportedFile(crop)).toBe(true);
		expect(isImportedFile(frozen)).toBe(false);
		expect(
			dropUnusedAssets(doc([crop, frozen], []), ["crop", "frozen"]).assets.map(
				(a) => a.id,
			),
		).toEqual(["crop"]);
	});
	test("dropUnusedAssets keeps the fetched file and drops the made one", () => {
		const d = doc(
			[asset("fetched", record()), asset("made", { model: "x" })],
			[],
		);
		expect(
			dropUnusedAssets(d, ["fetched", "made"]).assets.map((a) => a.id),
		).toEqual(["fetched"]);
	});
});

test("creditsOf reads the files a 복합 조각's inner timeline plays (#1368)", () => {
	const inner = asset("fetched", record());
	const compound = {
		id: "compound",
		kind: "compound",
		props: { duration_us: 4_000_000, width: 640, height: 360 },
		timeline: {
			tracks: [
				{ id: "inner", type: "audio", segments: [seg("in", "fetched")] },
			],
		},
	} as unknown as Asset;
	const d = doc([inner, compound], [seg("outer", "compound")]);
	expect(creditsOf(d).required.length).toBe(1);
});

// A file made from a fetched one (거꾸로 재생, 배경 제거, ...) still shows the author's work, so its credit goes out too.
describe("a file made from a fetched file, and a 배경 채우기 picture (#2734)", () => {
	const line =
		'"Rain loop", Ann B, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), https://freesound.org/people/a/sounds/1/';
	/** What a job adds: a new file whose provenance names the job's own params and the origin of `from`. */
	const madeFrom = (id: string, from: Asset): Asset => ({
		id,
		kind: "video",
		props: { duration_us: 4_000_000 },
		provenance: {
			provider: "fishcut.reverse",
			recipe_hash: "1".repeat(64),
			params: { asset_id: from.id, ...originParams(from) },
		},
	});
	const fetched = asset("by", record());

	test("the line goes out and says the file was changed, in the document's language", () => {
		const d = doc([fetched, madeFrom("made", fetched)], [seg("s", "made")]);
		expect(creditsOf(d).required).toEqual([`${line}, 고쳐 씀`]);
		expect(creditsOf({ ...d, language: "en" }).required).toEqual([
			`${line}, modified`,
		]);
	});

	test("two edits in a row keep it, after the file between them and the original left the document", () => {
		const twice = madeFrom("twice", madeFrom("once", fetched));
		expect(creditsOf(doc([twice], [seg("s", "twice")])).required).toEqual([
			`${line}, 고쳐 씀`,
		]);
	});

	test("one line per source page: 고쳐 씀 when any use is a made file, else 잘라 씀 when any use is a part", () => {
		const part = {
			source: { in_us: 0, out_us: 1_000_000 },
		} as Partial<Segment>;
		const made = madeFrom("made", fetched);
		for (const assets of [
			[fetched, made],
			[made, fetched],
		])
			for (const use of [{}, part])
				expect(
					creditsOf(doc(assets, [seg("a", "by", use), seg("b", "made")]))
						.required,
				).toEqual([`${line}, 고쳐 씀`]);
		const again = asset("again", record());
		expect(
			creditsOf(
				doc([fetched, again], [seg("a", "by"), seg("b", "again", part)]),
			).required,
		).toEqual([`${line}, 잘라 씀`]);
	});

	test("a made file of nothing fetched carries nothing, and a broken record credits nobody", () => {
		expect(originParams(asset("mine", undefined))).toEqual({});
		expect(originParams(asset("generated", { model: "x" }))).toEqual({});
		const broken = asset("broken", {
			source_record: { ...record(), author: "" },
		});
		expect(creditsOf(doc([broken], [seg("s", "broken")])).required).toEqual([]);
	});

	test("a made file is still a made file: the media bin does not keep it", () => {
		expect(isImportedFile(madeFrom("made", fetched))).toBe(false);
	});

	test("the picture of an image backdrop counts; one the video does not show does not", () => {
		const mine = asset("mine", undefined);
		const over = (props: object, more: object = {}) =>
			creditsOf(
				doc(
					[fetched, mine],
					[seg("s", "mine", { props, ...more } as Partial<Segment>)],
				),
			).required;
		const picture = { backdrop: "image", backdrop_asset: "by" };
		expect(over(picture)).toEqual([line]);
		expect(over(picture, { disabled: true })).toEqual([]);
		// the picture's id stays on the segment after the fill becomes a colour or a blur, or goes away
		for (const props of [
			{ ...picture, backdrop: "color" },
			{ ...picture, backdrop: "blur" },
			{ backdrop_asset: "by" },
		])
			expect(over(props)).toEqual([]);
	});

	test("a record whose license is not allowed never hides the line of another file of its page", () => {
		const nc = asset("nc", record({ license_id: "CC-BY-NC-4.0" }));
		expect(
			creditsOf(doc([nc, fetched], [seg("a", "nc"), seg("b", "by")])).required,
		).toEqual([line]);
	});

	test("오디오 추출 keeps the origin of the video's sound after the video is gone", () => {
		const kinds = createDefaultKinds();
		const runner = new CommandRunner(kinds, createDefaultCommands());
		const file = {
			root: "project",
			path: "media/clip.mp4",
			sha256: "a".repeat(64),
		};
		const video = {
			...asset("by", record()),
			kind: "video",
			source: file,
			props: { duration_us: 4_000_000, width: 640, height: 360 },
		};
		const sound = (from: Record<string, unknown>, ...after: unknown[]) => {
			const commands = [
				{ type: "track.add", params: { id: "v", type: "visual" } },
				{
					type: "segment.add",
					params: {
						track_id: "v",
						id: "clip",
						asset: from,
						at_us: 0,
						duration_us: 4_000_000,
						source: { in_us: 0, out_us: 4_000_000 },
					},
				},
				{
					type: "segment.extract_audio",
					params: { segment_id: "clip", id: "heard", asset_id: "sound" },
				},
				{ type: "segment.delete", params: { segment_id: "clip" } },
				{ type: "asset.delete", params: { asset_id: from.id } },
				...after,
			];
			let d: VideoDocument = createDocument({ name: "x" });
			for (const command of commands) {
				const result = runner.apply(d, command as never);
				if (!result.ok) throw new Error(JSON.stringify(result.errors));
				d = result.doc;
			}
			return d;
		};
		// the same file: the same 출처 기록, and the bin keeps it as it kept it before
		const plain = sound(video);
		expect(creditsOf(plain).required).toEqual([line]);
		expect(
			isImportedFile(plain.assets.find((a) => a.id === "sound") as Asset),
		).toBe(true);
		// the sound of a made video: the original's credit, and not a second 거꾸로 재생 file
		const reversed = {
			...madeFrom("made", fetched),
			source: { ...file, sha256: "b".repeat(64) },
			props: video.props,
		};
		const made = sound(reversed);
		expect(made.assets.map((a) => a.id)).toEqual(["sound"]);
		expect(creditsOf(made).required).toEqual([`${line}, 고쳐 씀`]);
		expect(made.assets[0]?.provenance?.provider).not.toBe("fishcut.reverse");
		// the media bin keeps either sound when its segment takes another one, as it keeps the sound of any video
		const other = {
			id: "other",
			kind: "audio",
			source: { ...file, sha256: "c".repeat(64) },
			props: { duration_us: 4_000_000 },
		};
		const swap = {
			type: "asset.replace",
			params: { segment_id: "heard", asset: other },
		};
		for (const from of [video, reversed])
			expect(sound(from, swap).assets.map((a) => a.id)).toEqual([
				"sound",
				"other",
			]);
	});
});

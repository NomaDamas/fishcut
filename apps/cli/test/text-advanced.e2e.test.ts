// The text advanced features through the real daemon and CLI (#1162; command side of AC-5): 글자 조합 inserted with
// text.insert_combo, 내 프리셋 saved from a text's look in the daemon data folder and put on another text, the new
// 글자 서식 fields (글자 정렬, 그림자, 글자 발광) through text.set_style, and 이중 언어 자막 with a fake translation
// provider (no real translation model is registered). Every change is one history entry; undo brings back the hash.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	findAsset,
	hashDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-translate.ts");

let root: string;
let daemon: RunningDaemon;
let project: string;

beforeAll(async () => {
	root = tempDir("fc-text-advanced.");
	const dictionary = join(root, "translations.json");
	writeFileSync(
		dictionary,
		JSON.stringify({ "안녕하세요.": "Hello.", "다음 문장": "Next line" }),
	);
	daemon = await startDaemon(root, {
		FISHCUT_PROVIDER_MODULES: FAKE,
		FISHCUT_FAKE_TRANSLATIONS: dictionary,
	});
	project = join(root, "texts");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const readDoc = (): VideoDocument =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args, "--json"]);
const undoLength = async () =>
	(await run(["show"])).json.project.undo.length as number;
const textOf = (doc: VideoDocument, segmentId: string) => {
	const s = doc.tracks
		.flatMap((t) => t.segments)
		.find((x) => x.id === segmentId);
	return s ? findAsset(doc, s.asset_id) : undefined;
};
const apply = (commands: unknown) => run(["apply", JSON.stringify(commands)]);

describe("text advanced features from the CLI", () => {
	test("setup: a project", async () => {
		expect((await run(["create", project, "--name", "texts"])).code).toBe(0);
	});

	// covers(command): text-combos
	test("text-combos lists the combos; text.insert_combo puts each text on its own 글자 track as one history entry, numbered as one placement's 단락; undo restores", async () => {
		const listed = await run(["text-combos"]);
		expect(listed.code, listed.stderr).toBe(0);
		const ids = (listed.json.combos as { id: string }[]).map((c) => c.id);
		expect(ids).toContain("combo.headline");
		const hash = hashDocument(readDoc());
		const before = await undoLength();
		const r = await apply({
			type: "text.insert_combo",
			params: {
				combo_id: "combo.headline",
				at_us: 0,
				texts: ["속보", "새 기능이 나왔습니다"],
			},
		});
		expect(r.code, r.stderr + r.stdout).toBe(0);
		const doc = readDoc();
		const words = doc.tracks
			.filter((t) => t.name === "글자")
			.flatMap((t) => t.segments)
			.map((s) => findAsset(doc, s.asset_id)?.props.text);
		expect(words.sort()).toEqual(["새 기능이 나왔습니다", "속보"]);
		// one placement: the texts share combo_group and are its 단락 1 and 2
		const placed = doc.tracks
			.filter((t) => t.name === "글자")
			.flatMap((t) => t.segments)
			.map((s) => findAsset(doc, s.asset_id)?.props ?? {});
		expect(new Set(placed.map((p) => p.combo_group)).size).toBe(1);
		expect(placed.map((p) => p.combo_paragraph).sort()).toEqual([1, 2]);
		expect(await undoLength()).toBe(before + 1);
		expect((await run(["undo"])).code).toBe(0);
		expect(hashDocument(readDoc())).toBe(hash);
	});

	// covers(command): text-alignment
	// covers(command): text-effects
	test("text.set_style takes justify, vertical_align, shadow, glow and a box radius; a bad value is refused", async () => {
		const added = await apply({
			type: "segment.insert",
			params: {
				to: "new_overlay",
				id: "seg_a",
				asset: { id: "asset_a", kind: "text", props: { text: "첫 글자" } },
				at_us: 0,
				duration_us: 2_000_000,
			},
		});
		expect(added.code, added.stderr + added.stdout).toBe(0);
		const look = {
			align: "justify",
			vertical_align: "top",
			shadow_color: "#00000080",
			shadow_distance: 8,
			shadow_angle: -45,
			glow_color: "#4DD9FF",
			glow_size: 20,
			background: "#1A1A1A",
			background_radius: 16,
		};
		const set = await apply({
			type: "text.set_style",
			params: { segment_id: "seg_a", props: look },
		});
		expect(set.code, set.stderr + set.stdout).toBe(0);
		expect(textOf(readDoc(), "seg_a")?.props).toMatchObject(look);
		const bad = await apply({
			type: "text.set_style",
			params: { segment_id: "seg_a", props: { vertical_align: "centre" } },
		});
		expect(bad.code).toBe(1);
		// null takes an effect off
		const off = await apply({
			type: "text.set_style",
			params: { segment_id: "seg_a", props: { glow_color: null } },
		});
		expect(off.code).toBe(0);
		expect(textOf(readDoc(), "seg_a")?.props.glow_color).toBeUndefined();
	});

	// covers(command): my-presets
	test("text-styles save keeps a text's look in the data folder; apply puts it on another text as one history entry; remove deletes it", async () => {
		const saved = await run([
			"text-styles",
			"save",
			"--label",
			"내 강조",
			"--segment",
			"seg_a",
		]);
		expect(saved.code, saved.stderr + saved.stdout).toBe(0);
		const preset = saved.json.preset as {
			id: string;
			props: Record<string, unknown>;
		};
		expect(preset.id).toMatch(/^my\./);
		expect(preset.props.text).toBeUndefined();
		expect(preset.props.shadow_color).toBe("#00000080");
		const file = join(daemon.dataDir, "text-styles", `${preset.id}.json`);
		expect(existsSync(file)).toBe(true);
		// never into the project folder
		expect(existsSync(join(project, "text-styles"))).toBe(false);

		const listed = await run(["text-styles", "list"]);
		expect((listed.json.presets as { id: string }[]).map((p) => p.id)).toEqual([
			preset.id,
		]);

		const other = await apply({
			type: "segment.insert",
			params: {
				to: "new_overlay",
				id: "seg_b",
				asset: { id: "asset_b", kind: "text", props: { text: "둘째" } },
				at_us: 0,
				duration_us: 2_000_000,
			},
		});
		expect(other.code).toBe(0);
		const hash = hashDocument(readDoc());
		const before = await undoLength();
		const applied = await run([
			"text-styles",
			"apply",
			preset.id,
			"--segment",
			"seg_b",
		]);
		expect(applied.code, applied.stderr + applied.stdout).toBe(0);
		const b = textOf(readDoc(), "seg_b");
		expect(b?.props.text).toBe("둘째");
		expect(b?.props.style_preset).toBe(preset.id);
		expect(b?.props.glow_size).toBe(20);
		expect(await undoLength()).toBe(before + 1);
		expect((await run(["undo"])).code).toBe(0);
		expect(hashDocument(readDoc())).toBe(hash);

		const bad = await run([
			"text-styles",
			"save",
			"--label",
			"x",
			"--params",
			JSON.stringify({ font_size: -3 }),
		]);
		expect(bad.code).toBe(1);
		expect(bad.json.error.code).toBe("bad_params");
		// a 글자 조합 text's ties to its placement are not part of a look
		const tied = await run([
			"text-styles",
			"save",
			"--label",
			"단락",
			"--params",
			JSON.stringify({
				color: "#FFE14D",
				combo_id: "combo.headline",
				combo_group: "combo_x",
				combo_paragraph: 1,
			}),
		]);
		expect(tied.code, tied.stderr + tied.stdout).toBe(0);
		expect(tied.json.preset.props).toEqual({ color: "#FFE14D" });
		expect(
			(await run(["text-styles", "remove", tied.json.preset.id])).code,
		).toBe(0);

		expect((await run(["text-styles", "remove", preset.id])).code).toBe(0);
		expect(existsSync(file)).toBe(false);
		expect((await run(["text-styles", "remove", preset.id])).code).toBe(1);
	});

	// covers(command): online-font
	test("fonts lists the online fonts; fonts import puts one in the project's fonts/ (a file already there is not downloaded) and --segment names it on a text as one history entry", async () => {
		const listed = await run(["fonts"]);
		expect(listed.code, listed.stderr).toBe(0);
		const fonts = listed.json.fonts as { id: string; weights: number[] }[];
		expect(fonts).toHaveLength(101);
		expect(fonts.find((f) => f.id === "google-gowun-dodum")?.weights).toEqual([
			400,
		]);
		// the daemon is another process, so no fake network: the font is already in the project (a cache hit)
		mkdirSync(join(project, "fonts"), { recursive: true });
		copyFileSync(
			join(REPO, "apps/server/test/fixtures/fonts/GowunDodumSubset.ttf"),
			join(project, "fonts/Gowun Dodum-Regular.ttf"),
		);
		const before = await undoLength();
		const r = await run([
			"fonts",
			"import",
			"google-gowun-dodum",
			"--weight",
			"700",
			"--segment",
			"seg_a",
		]);
		expect(r.code, r.stderr + r.stdout).toBe(0);
		expect(r.json.font).toEqual({
			source_id: "google-gowun-dodum",
			family: "Gowun Dodum",
			weight: 400,
			downloaded: false,
		});
		expect(await undoLength()).toBe(before + 1);
		expect(textOf(readDoc(), "seg_a")?.props).toMatchObject({
			font_family: "Gowun Dodum",
			font_weight: 400,
		});
		const library = await run(["fonts", "import", "noonnu-pretendard"]);
		expect(library.code).toBe(1);
		expect(library.json.error.code).toBe("font_exists");
	});

	// covers(command): bilingual-subtitles
	test("job captions.translate puts the 자막 track's words in another language on 자막 en at the same times, one history entry; again replaces; undo restores", async () => {
		const sub = (id: string, text: string, at: number) => ({
			type: "segment.insert",
			params: {
				to: "trk_sub",
				id,
				asset: { kind: "text", props: { text, font_size: 58 } },
				at_us: at,
				duration_us: 1_000_000,
				props: { y: 0.6 },
			},
		});
		const made = await apply([
			{
				type: "track.add",
				params: { id: "trk_sub", type: "visual", name: "자막" },
			},
			sub("sub_1", "안녕하세요.", 0),
			sub("sub_2", "다음 문장", 1_000_000),
		]);
		expect(made.code, made.stderr + made.stdout).toBe(0);
		const hash = hashDocument(readDoc());
		const before = await undoLength();
		const job = await run([
			"job",
			"captions.translate",
			"--params",
			JSON.stringify({ language: "en", from: "ko" }),
			"--wait",
		]);
		expect(job.code, job.stderr + job.stdout).toBe(0);
		expect(job.json.job.status).toBe("done");
		expect(job.json.job.result).toMatchObject({
			model: "fake-translate-model",
			language: "en",
			track_id: "trk_sub",
			captions: 2,
		});
		const doc = readDoc();
		const translated = doc.tracks.find((t) => t.name === "자막 en");
		expect(
			translated?.segments.map((s) => [
				findAsset(doc, s.asset_id)?.props.text,
				s.at_us,
				s.duration_us,
			]),
		).toEqual([
			["Hello.", 0, 1_000_000],
			["Next line", 1_000_000, 1_000_000],
		]);
		// below the source
		expect(Number(translated?.segments[0]?.props.y)).toBeGreaterThan(0.6);
		expect(await undoLength()).toBe(before + 1);
		const show = await run(["show"]);
		expect(show.json.project.undo.at(-1).label).toBe("이중 언어 자막");

		const again = await run([
			"job",
			"captions.translate",
			"--params",
			JSON.stringify({ language: "en", from: "ko" }),
			"--wait",
		]);
		expect(again.json.job.result).toMatchObject({ captions: 2 });
		expect(
			readDoc()
				.tracks.find((t) => t.name === "자막 en")
				?.segments.map((s) => s.at_us),
		).toEqual([0, 1_000_000]);
		expect(readDoc().tracks.filter((t) => t.name === "자막 en").length).toBe(1);
		expect((await run(["undo"])).code).toBe(0);
		expect((await run(["undo"])).code).toBe(0);
		expect(hashDocument(readDoc())).toBe(hash);

		const same = await run([
			"job",
			"captions.translate",
			"--params",
			JSON.stringify({ language: "ko", from: "ko" }),
		]);
		expect(same.code).toBe(1);
		expect(same.json.error.code).toBe("bad_params");
	});
});

describe("이중 언어 자막 by an agent, without a translation provider", () => {
	// covers(command): bilingual-subtitles
	test("captions cues lists the words to translate; captions add-translation puts the agent's words on 자막 <language> as one history entry; undo restores", async () => {
		const bare = tempDir("fc-text-agent.");
		const d = await startDaemon(bare);
		try {
			const p = join(bare, "p");
			const go = (args: string[], stdin?: string) =>
				cli(d.dataDir, ["--project", p, ...args, "--json"], {
					...(stdin !== undefined ? { stdin } : {}),
				});
			const doc = (): VideoDocument =>
				JSON.parse(readFileSync(join(p, "document.json"), "utf8"));
			expect((await go(["create", p, "--name", "p"])).code).toBe(0);
			const sub = (id: string, text: string, at: number) => ({
				type: "segment.insert",
				params: {
					to: "trk_sub",
					id,
					asset: { kind: "text", props: { text } },
					at_us: at,
					duration_us: 1_500_000,
					props: { y: 0.6 },
				},
			});
			expect(
				(
					await go([
						"apply",
						JSON.stringify([
							{
								type: "track.add",
								params: { id: "trk_sub", type: "visual", name: "자막" },
							},
							sub("c1", "첫 줄", 0),
							sub("c2", "둘째 줄", 1_500_000),
						]),
					])
				).code,
			).toBe(0);
			const cues = await go(["captions", "cues"]);
			expect(cues.code, cues.stderr).toBe(0);
			expect(cues.json.track_id).toBe("trk_sub");
			expect(cues.json.cues).toEqual([
				{ segment_id: "c1", start_us: 0, end_us: 1_500_000, text: "첫 줄" },
				{
					segment_id: "c2",
					start_us: 1_500_000,
					end_us: 3_000_000,
					text: "둘째 줄",
				},
			]);
			const hash = hashDocument(doc());
			// the job is refused: no translation model on this daemon
			const job = await go(["captions", "translate", "--lang", "en"]);
			expect(job.code).toBe(1);
			expect(job.json.error.code).toBe("no_translation_model");
			// the agent translated the cues itself
			const added = await go(
				["captions", "add-translation", "--lang", "en"],
				JSON.stringify([
					{ segment_id: "c1", text: "First line" },
					{ segment_id: "c2", text: "Second line" },
				]),
			);
			expect(added.code, added.stderr + added.stdout).toBe(0);
			const after = doc();
			const track = after.tracks.find((t) => t.name === "자막 en");
			expect(
				track?.segments.map((s) => [
					findAsset(after, s.asset_id)?.props.text,
					s.at_us,
					s.duration_us,
				]),
			).toEqual([
				["First line", 0, 1_500_000],
				["Second line", 1_500_000, 1_500_000],
			]);
			const show = await go(["show"]);
			expect(show.json.project.undo.at(-1).label).toBe("이중 언어 자막");
			const bad = await go(
				["captions", "add-translation", "--lang", "en"],
				JSON.stringify([{ segment_id: "nope", text: "x" }]),
			);
			expect(bad.code).toBe(1);
			expect((await go(["undo"])).code).toBe(0);
			expect(hashDocument(doc())).toBe(hash);
		} finally {
			await d.stop();
			cleanup(bare);
		}
	});
});

describe("이중 언어 자막 without a translation provider", () => {
	test("the job is refused before it starts with no_translation_model", async () => {
		const bare = tempDir("fc-text-bare.");
		const d = await startDaemon(bare);
		try {
			const p = join(bare, "p");
			const go = (args: string[]) =>
				cli(d.dataDir, ["--project", p, ...args, "--json"]);
			expect((await go(["create", p, "--name", "p"])).code).toBe(0);
			const r = await go([
				"job",
				"captions.translate",
				"--params",
				JSON.stringify({ language: "en" }),
			]);
			expect(r.code).toBe(1);
			expect(r.json.error.code).toBe("no_translation_model");
		} finally {
			await d.stop();
			cleanup(bare);
		}
	});
});

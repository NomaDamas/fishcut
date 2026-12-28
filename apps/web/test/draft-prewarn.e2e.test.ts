// A CapCut draft project on the screen (#1534): the built app, a daemon on a temp data dir and a synthetic draft.
// The controls the daemon refuses are dimmed with the reason before they are pressed, a press sends nothing and the
// band shows the reason; a control it writes works and the draft changes; the next revision is asked again. Which
// settings are refused is the daemon's: the test reads the dimmed controls and the daemon's own answers, it holds
// no list. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
} from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	mediaByStat,
	startDraftProject,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import type { Page } from "playwright";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

setDefaultTimeout(300_000);

let root = "";
let web = "";
let daemon: DaemonSession | undefined;
let n = 0;

beforeAll(async () => {
	root = realpathSync(mkdtempSync("/tmp/fc-prewarn."));
	const media = join(root, "media");
	mkdirSync(media);
	for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, f), `fake ${f}`);
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const f = join(root, "src", rel);
		mkdirSync(dirname(f), { recursive: true });
		writeFileSync(f, text.replaceAll("/synthetic-media", media));
	}
	web = await buildWeb(join(root, "dist"));
	daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web, FISHCUT_PROJECTS_DIR: join(root, "fp") },
	});
});

afterAll(async () => {
	await daemon?.stop();
	if (root) rmSync(root, { recursive: true, force: true });
});

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());

/** A draft project of `synthetic-basic`; `start` changes its first document (a 조각 a build before #1482 placed). */
async function draftProject(
	start: (doc: VideoDocument, dir: string) => VideoDocument = (d) => d,
): Promise<{ id: string; draft: string; dir: string; doc: VideoDocument }> {
	const draft = join(root, "drafts", `fishcut-prewarn-${n}`);
	const dir = join(root, "projects", `p${n++}`);
	cpSync(join(root, "src", "synthetic-basic"), draft, { recursive: true });
	const folder = readDraftFolder(draft);
	const plain = JSON.parse(
		JSON.stringify(
			draftToDocument(folder, { media: mediaByStat, cache: thisMacCache() })
				.doc,
		),
	) as VideoDocument;
	mkdirSync(dir, { recursive: true });
	const doc = start({ ...plain, id: crypto.randomUUID() }, dir);
	startDraftProject(dir, { draft, source: folder, doc, documentId: plain.id });
	const opened = (await daemon?.socketJson("/api/projects/open", {
		method: "POST",
		body: JSON.stringify({ path: dir }),
	})) as { project: { id: string; draft_project: boolean } };
	expect(opened.project.draft_project).toBe(true);
	return { id: opened.project.id, draft, dir, doc };
}

/** The bytes of the draft's timeline files: they change when the draft is written. */
const timeline = (draft: string) =>
	["draft_info.json"].map((f) => readFileSync(join(draft, f), "utf8")).join();

/**
 * Whether the draft has been written since its timeline was `before`. The first write of a history puts a new folder in the
 * draft's place (`writeDraftFolder`), so for a moment there is no file: that write is not done yet.
 */
function rewritten(draft: string, before: string): boolean {
	try {
		return timeline(draft) !== before;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

/**
 * Opens the project in a fresh browser; counts the requests to `apply`, `draft/judge` (`judged`: those answered) and the
 * gesture routes.
 */
async function open(id: string, outDir: string) {
	const browser = await openBrowser({
		outDir,
		viewport: { width: 1600, height: 1000 },
	});
	const sent = { apply: 0, judge: 0, judged: 0, gesture: 0 };
	browser.page.on("request", (r) => {
		if (r.url().endsWith("/apply")) sent.apply++;
		if (r.url().endsWith("/draft/judge")) sent.judge++;
		if (r.url().includes("/gesture/")) sent.gesture++;
	});
	browser.page.on("requestfinished", (r) => {
		if (r.url().endsWith("/draft/judge")) sent.judged++;
	});
	const page = browser.page;
	await page.goto(await (daemon as DaemonSession).launchUrl());
	await page.goto(`${new URL(page.url()).origin}/#/p/${id}`);
	await page.locator(".tl-seg").first().waitFor();
	return { browser, page, sent };
}

/** Waits until `read()` passes (bun's expect has no poll). */
function poll<T>(read: () => T | Promise<T>, o: { timeout?: number } = {}) {
	const until = async (ok: (v: T) => boolean, what: string) => {
		const end = Date.now() + (o.timeout ?? 10_000);
		let v = await read();
		while (!ok(v)) {
			if (Date.now() > end)
				throw new Error(
					`timed out waiting for ${what}; last ${JSON.stringify(v)}`,
				);
			await new Promise((done) => setTimeout(done, 100));
			v = await read();
		}
		return v;
	};
	return {
		toBe: (x: T) => until((v) => v === x, String(x)),
		toContain: (x: string) =>
			until((v) => typeof v === "string" && v.includes(x), x),
		toBeDefined: () => until((v) => v !== undefined, "a value"),
		toBeGreaterThan: (x: number) => until((v) => Number(v) > x, `> ${x}`),
	};
}

/**
 * Waits until the screen has asked about its controls again (it had asked `asked` times) and has its answer. An edit that
 * lands before the answer ends the request with 409 `revision_changed`: the screen asks once more, as it should, but the
 * browser logs the 409 as an error (#2607).
 */
const judgedAgain = (sent: { judge: number; judged: number }, asked: number) =>
	poll(() => sent.judge > asked && sent.judged === sent.judge, {
		timeout: 10_000,
	}).toBe(true);

/** The motion blur the draft's fishcut.json holds for a 조각 (undefined when none). */
function namespaceBlur(draft: string, segment: string): unknown {
	const f = join(draft, "fishcut.json");
	if (!existsSync(f)) return undefined;
	const ns = JSON.parse(readFileSync(f, "utf8")) as {
		segments?: { [id: string]: { props?: { [k: string]: unknown } } };
	};
	return ns.segments?.[segment]?.props?.motion_blur;
}

/** What the draft's fishcut.json holds for a 조각 (undefined when nothing). */
function namespaceSegment(
	draft: string,
	segment: string,
): { [k: string]: unknown } | undefined {
	const f = join(draft, "fishcut.json");
	if (!existsSync(f)) return undefined;
	const ns = JSON.parse(readFileSync(f, "utf8")) as {
		segments?: { [id: string]: { [k: string]: unknown } };
	};
	return ns.segments?.[segment];
}

/** The ids of a document's 조각 of one kind. */
const segmentsOf = (doc: VideoDocument, kind: string) =>
	doc.tracks.flatMap((t) => t.segments).filter((s) => s.kind === kind);

describe("a CapCut draft project dims what the daemon refuses (#1534)", () => {
	browserTest(
		"refused: dimmed with the reason, a press sends nothing and shows it; written: works; asked again after",
		async () => {
			const p = await draftProject();
			const { browser, page, sent } = await open(p.id, join(root, "out-a"));
			try {
				// a track head button the daemon refuses (a Fishcut-only value of the track), dimmed before the press
				const track = p.doc.tracks[0]?.id as string;
				const hide = page.getByTestId(`track-hide-${track}`);
				await poll(() => hide.getAttribute("data-draft-refused"), {
					timeout: 10_000,
				}).toBe("draft_unsupported");
				const reason = (await hide.getAttribute("title")) ?? "";
				expect(reason).toContain("fishcut.json");
				const applies = sent.apply;
				await hide.click({ force: true });
				await page.getByTestId("edit-error").waitFor();
				expect(await page.getByTestId("edit-error").innerText()).toContain(
					reason.slice(0, 40),
				);
				expect(sent.apply).toBe(applies);

				// beside it, a value CapCut reads: the position of the video 조각 is written
				const video = segmentsOf(p.doc, "video")[0]?.id as string;
				const asked = sent.judge;
				await page
					.locator(`.tl-seg[data-segment-id="${video}"]`)
					.click({ force: true });
				await judgedAgain(sent, asked);
				// #1534 (a97326a9b, 1432d0458): writable native controls keep working across revisions
				// while the unrelated refused track toggle remains disabled.
				for (const [axis, value] of [
					["x", "12"],
					["y", "-8"],
					["x", "7"],
				] as const) {
					const field = page.getByTestId(`field-${axis}`);
					await field.waitFor();
					expect(await field.getAttribute("data-draft-refused")).toBeNull();
					const before = timeline(p.draft);
					const judged = sent.judge;
					await field.fill(value);
					await field.press("Enter");
					await poll(() => rewritten(p.draft, before), {
						timeout: 10_000,
					}).toBe(true);
					await judgedAgain(sent, judged);
					await poll(() => hide.getAttribute("data-draft-refused"), {
						timeout: 10_000,
					}).toBe("draft_unsupported");
				}
				expect(browser.errors.filter((e) => !e.includes("/peaks"))).toEqual([]);
			} finally {
				await browser.close();
			}
		},
	);

	browserTest(
		"a text the screen placed: a refused text setting shows the codec's reason, not the outside-draft one",
		async () => {
			const p = await draftProject();
			const { browser, page } = await open(p.id, join(root, "out-b"));
			try {
				const before = new Set(
					p.doc.tracks.flatMap((t) => t.segments.map((s) => s.id)),
				);
				await page.getByTestId("rail-text").click();
				await page.getByTestId("add-text").click();
				const placed = await poll(
					async () => {
						const doc = (
							(await (daemon as DaemonSession).socketJson(
								`/api/projects/${p.id}`,
							)) as {
								doc: VideoDocument;
							}
						).doc;
						return doc.tracks
							.flatMap((t) => t.segments)
							.find((s) => !before.has(s.id) && s.kind === "text")?.id;
					},
					{ timeout: 10_000 },
				).toBeDefined();
				void placed;
				// every control of the selected text that the daemon dims: none says the text is outside the draft
				await page.getByTestId("text-bold").waitFor();
				await poll(
					() =>
						page.evaluate(
							() => document.querySelectorAll("[data-draft-refused]").length,
						),
					{ timeout: 10_000 },
				).toBeGreaterThan(0);
				const reasons = await page.evaluate(() =>
					[...document.querySelectorAll("[data-draft-refused]")].map(
						(e) => e.getAttribute("title") ?? "",
					),
				);
				expect(
					reasons.filter((r) => r.includes("not in CapCut's draft")),
				).toEqual([]);
				// a dimmed text setting pressed: its own reason in the band, nothing about deleting the text
				const dimmed = page
					.locator("[data-testid^='text-'][data-draft-refused]")
					.first();
				const reason = (await dimmed.getAttribute("title")) ?? "";
				await dimmed.click({ force: true });
				const band = await page.getByTestId("edit-error").innerText();
				expect(band).toContain(reason.slice(0, 40));
				expect(band).not.toContain("not in CapCut's draft");
				expect(await page.getByTestId("draft-select-segments").count()).toBe(0);
			} finally {
				await browser.close();
			}
		},
	);

	browserTest(
		"a 조각 without CapCut 칸: the outside-draft reason, and the band selects that 조각",
		async () => {
			const p = await draftProject((doc, dir) => {
				mkdirSync(join(dir, "media", "imported"), { recursive: true });
				writeFileSync(join(dir, "media", "imported", "fake-new.png"), "png");
				const r = runner.apply(
					doc,
					[
						{
							type: "segment.set_mask",
							params: {
								segment_id: segmentsOf(doc, "video")[0]?.id,
								props: { mask: "text", mask_text: "원본" },
							},
						},
						{
							type: "segment.animate",
							params: {
								segment_id: segmentsOf(doc, "video")[0]?.id,
								slot: "in",
								preset: "fade_linear",
							},
						},
						{
							type: "asset.add",
							params: {
								id: "asset_pool",
								kind: "image",
								name: "fake-new.png",
								source: {
									root: "project",
									path: "media/imported/fake-new.png",
									sha256: "ab".repeat(32),
								},
								props: { width: 64, height: 36, has_alpha: false },
							},
						},
						{
							type: "segment.insert",
							params: {
								id: "seg_left",
								asset_id: "asset_pool",
								to: "new_overlay",
								new_track_id: "trk_left",
								at_us: 0,
								duration_us: 1_000_000,
							},
						},
					] as never,
					{ actor: "ai" },
				);
				if (!r.ok) throw new Error(JSON.stringify(r.errors));
				return r.doc;
			});
			const { browser, page, sent } = await open(p.id, join(root, "out-c"));
			try {
				const video = segmentsOf(p.doc, "video")[0]?.id as string;
				await page
					.locator(`.tl-seg[data-segment-id="${video}"]`)
					.click({ force: true });
				const field = page.getByTestId("field-x");

				await poll(() => field.getAttribute("title"), {
					timeout: 10_000,
				}).toContain("not in CapCut's draft: seg_left");
				// a dimmed button pressed: held back, the band names the 조각 and offers to select it
				const align = page.getByTestId("align-left");
				expect(await align.getAttribute("title")).toContain(
					"not in CapCut's draft: seg_left",
				);
				const applies = sent.apply;
				await align.click({ force: true });
				await page.getByTestId("draft-select-segments").waitFor();
				expect(sent.apply).toBe(applies);
				expect(await page.getByTestId("edit-error").innerText()).toContain(
					"not in CapCut's draft: seg_left",
				);
				await page.getByTestId("draft-select-segments").click();
				await page
					.getByTestId("inspector")
					.and(page.locator('[data-segment-id="seg_left"]'))
					.waitFor();
				// a value typed in a dimmed field was never asked: it is sent, and the commit guard's 409 names the same
				// 조각 (details.segments) for the same button
				await page
					.locator(`.tl-seg[data-segment-id="${video}"]`)
					.click({ force: true });
				// #1534 (a97326a9b): a dimmed step is advisory for a different typed value.
				// Each unjudged batch is sent exactly once and the real daemon's refusal preserves the draft.
				const saved = timeline(p.draft);
				for (const [attempt, value] of ["12", "24", "37"].entries()) {
					await field.focus();
					await field.evaluate((e) => (e as HTMLInputElement).select());
					await page.keyboard.type(value);
					await page.keyboard.press("Enter");
					await poll(() => sent.apply).toBe(applies + attempt + 1);
					await page.getByTestId("draft-select-segments").waitFor();
					expect(await page.getByTestId("edit-error").innerText()).toContain(
						"not in CapCut's draft: seg_left",
					);
					expect(timeline(p.draft)).toBe(saved);
				}
				// #1534, a97326a9b / 1432d0458. The advisory color field opens even when
				// its sampled color is refused; the guard decides each newly picked color.
				const text = segmentsOf(p.doc, "text")[0];
				if (!text) throw Error("missing synthetic text");
				await page
					.locator(`.tl-seg[data-segment-id="${text.id}"]`)
					.click({ force: true });
				const swatch = page.getByTestId("color-text");
				await poll(() => swatch.getAttribute("data-draft-refused")).toBe(
					"draft_unsupported",
				);
				const colors = ["#114477", "#336699", "#CC5577"];
				const sentColors: string[] = [];
				page.on("request", (request) => {
					if (request.method() !== "POST" || !request.url().endsWith("/apply"))
						return;
					const commands = request.postDataJSON().commands;
					for (const command of Array.isArray(commands) ? commands : [commands])
						if (command.type === "text.set_style" && command.params.props.color)
							sentColors.push(command.params.props.color);
				});
				for (const hex of colors) {
					await swatch.focus();
					await page.keyboard.press("Enter");
					const input = page.getByTestId("color-hex-text");
					await input.fill(hex);
					const answer = page.waitForResponse(
						(res) =>
							res.url().endsWith("/apply") &&
							res.request().postData()?.includes(hex) === true,
					);
					await input.press("Enter");
					const response = await answer;
					expect(response.status()).toBe(409);
					const commands = response.request().postDataJSON().commands;
					expect(Array.isArray(commands) ? commands : [commands]).toEqual([
						{
							type: "text.set_style",
							params: { segment_id: text.id, props: { color: hex } },
						},
					]);
					expect(timeline(p.draft)).toBe(saved);
				}
				expect(sentColors).toEqual(colors);
				// The text, speed, and animation controls keep both keyboard targets in their dimmed row.
				for (const [field, name] of [
					["props.font_size", "font_size"],
					["speed", "speed"],
					["props.animation_in_us", "animation_in_us"],
				] as const) {
					if (name === "speed") {
						await page
							.locator(`.tl-seg[data-segment-id="${video}"]`)
							.click({ force: true });
						await page.getByTestId("inspector-tab-speed").click();
					} else if (name === "animation_in_us")
						await page.getByTestId("inspector-tab-animation").click();
					const row = page.locator(`[data-field="${field}"]`);
					await poll(() => row.getAttribute("data-draft-refused")).toBe(
						"draft_unsupported",
					);
					for (const prefix of ["field", "slider"]) {
						const input = page.getByTestId(`${prefix}-${name}`);
						await input.focus();
						expect(
							await input.evaluate((el) => el === document.activeElement),
						).toBe(true);
					}
				}
				await page.getByTestId("inspector-tab-main").click();
				await page.getByTestId("inspector-subtab-mask").click();
				const maskText = page.getByRole("textbox", {
					name: "글자",
					exact: true,
				});
				await poll(() => maskText.getAttribute("data-draft-refused")).toBe(
					"draft_unsupported",
				);
				for (const value of ["첫 번째", "두 번째"]) {
					await maskText.focus();
					await page.keyboard.press("ControlOrMeta+A");
					await page.keyboard.insertText(value);
					expect(await maskText.inputValue()).toBe(value);
					const answer = page.waitForResponse(
						(res) =>
							res.url().endsWith("/apply") &&
							res.request().postData()?.includes(value) === true,
					);
					await page.keyboard.press("Enter");
					const response = await answer;
					expect(response.status()).toBe(409);
					expect(timeline(p.draft)).toBe(saved);
				}
			} finally {
				await browser.close();
			}
		},
	);

	/**
	 * A draft project whose video 조각 holds a leftover motion blur of 0.4 in the draft's fishcut.json: an edit that
	 * changes CapCut's own files too (opacity) carries it there, written with its warning (as the server tests do).
	 */
	async function leftover(amount = 0.4) {
		const p = await draftProject();
		const v = segmentsOf(p.doc, "video")[0]?.id as string;
		await (daemon as DaemonSession).socketJson(`/api/projects/${p.id}/apply`, {
			method: "POST",
			body: JSON.stringify({
				commands: [
					{
						type: "segment.set_transform",
						params: { segment_id: v, props: { opacity: 0.5 } },
					},
					{
						type: "segment.set_motion_blur",
						params: { segment_id: v, props: { motion_blur: amount } },
					},
				],
			}),
		});
		expect(namespaceBlur(p.draft, v)).toBe(amount);
		const video = segmentsOf(p.doc, "video")[0]?.id as string;
		const motionBlur = async () =>
			segmentsOf(
				(
					(await (daemon as DaemonSession).socketJson(
						`/api/projects/${p.id}`,
					)) as { doc: VideoDocument }
				).doc,
				"video",
			).find((s) => s.id === video)?.props.motion_blur;
		expect(await motionBlur()).toBe(amount);
		return { ...p, video, motionBlur };
	}

	/** Selects the video 조각 and shows its motion blur; waits until the row is judged (one step up is refused). */
	async function motionRow(page: Page, video: string) {
		await page
			.locator(`.tl-seg[data-segment-id="${video}"]`)
			.click({ force: true });
		await page.getByTestId("inspector-tab-main").click();
		await page.getByTestId("inspector-subtab-basic").click();
		const row = page.locator('[data-field="props.motion_blur"]');
		await poll(() => row.getAttribute("data-draft-refused"), {
			timeout: 10_000,
		}).toBe("draft_unsupported");
		return row;
	}

	browserTest(
		"a leftover Fishcut-only value (motion blur 0.4): the daemon writes only off; the reset is not dimmed and is written",
		async () => {
			const p = await leftover();
			// the field's own steps at 0.4: both refused, only off (0) is written (#1482)
			const step = (motion_blur: number) => [
				{
					type: "segment.set_motion_blur",
					params: { segment_id: p.video, props: { motion_blur } },
				},
			];
			const judged = (await (daemon as DaemonSession).socketJson(
				`/api/projects/${p.id}/draft/judge`,
				{
					method: "POST",
					body: JSON.stringify({
						cases: { down: step(0.39), up: step(0.41), off: step(0) },
					}),
				},
			)) as { verdicts: Record<string, { refused?: { code: string } }> };
			expect(judged.verdicts.down?.refused?.code).toBe("draft_unsupported");
			expect(judged.verdicts.up?.refused?.code).toBe("draft_unsupported");
			expect(judged.verdicts.off?.refused).toBeUndefined();

			const { browser, page, sent } = await open(p.id, join(root, "out-d"));
			try {
				await motionRow(page, p.video);
				const reset = page.getByTestId("reset-motion");
				expect(await reset.getAttribute("data-draft-refused")).toBeNull();
				// back from CapCut: the window's focus drops the answers and asks again (EditorPage's watchWindowReturns)
				const judged = sent.judge;
				await page.evaluate(() => window.dispatchEvent(new Event("focus")));
				await judgedAgain(sent, judged);
				await poll(() => reset.getAttribute("data-draft-refused"), {
					timeout: 10_000,
				}).toBe(null);
				const applies = sent.apply;
				await reset.click();
				await poll(() => sent.apply > applies, { timeout: 10_000 }).toBe(true);
				await poll(async () => (await p.motionBlur()) === undefined, {
					timeout: 10_000,
				}).toBe(true);
				// written: the draft's fishcut.json no longer holds it
				await poll(() => (namespaceBlur(p.draft, p.video) ?? 0) === 0, {
					timeout: 10_000,
				}).toBe(true);
				expect(await page.getByTestId("edit-error").count()).toBe(0);
				expect(browser.errors.filter((e) => !e.includes("/peaks"))).toEqual([]);
			} finally {
				await browser.close();
			}
		},
	);

	// #1534, 1432d0458. Clearing an unsupported effect remains possible across its native range.
	for (const amount of [0.01, 0.4, 0.99])
		browserTest(
			`with leftover blur ${amount}, 0 typed into a dimmed row is sent and written`,
			async () => {
				const p = await leftover(amount);
				const { browser, page, sent } = await open(
					p.id,
					join(root, `out-e-${amount}`),
				);
				try {
					await motionRow(page, p.video);
					const applies = sent.apply;
					await page.getByTestId("field-motion_blur").focus();
					await page.keyboard.press("ControlOrMeta+A");
					await page.keyboard.type("0");
					await page.keyboard.press("Enter");
					await poll(() => sent.apply > applies, { timeout: 10_000 }).toBe(
						true,
					);
					await poll(async () => ((await p.motionBlur()) ?? 0) === 0, {
						timeout: 10_000,
					}).toBe(true);
					// written: the draft's fishcut.json no longer holds it
					await poll(() => (namespaceBlur(p.draft, p.video) ?? 0) === 0, {
						timeout: 10_000,
					}).toBe(true);
					expect(await page.getByTestId("edit-error").count()).toBe(0);
					expect(browser.errors.filter((e) => !e.includes("/peaks"))).toEqual(
						[],
					);
				} finally {
					await browser.close();
				}
			},
		);

	browserTest(
		"a leftover in a dimmed slider row: dimming is a sign; only the asked step (arrow up) is held back",
		async () => {
			const p = await leftover();
			const { browser, page, sent } = await open(p.id, join(root, "out-f"));
			try {
				const row = await motionRow(page, p.video);
				const reason = (await row.getAttribute("title")) ?? "";
				const slider = page.getByTestId("slider-motion_blur");
				// the arrow key up sends the asked case (0.41): held back, the row's reason in the band
				const applies = sent.apply;
				await slider.focus();
				await page.keyboard.press("ArrowUp");
				await page.getByTestId("edit-error").waitFor();
				expect(await page.getByTestId("edit-error").innerText()).toContain(
					reason.slice(0, 40),
				);
				await new Promise((done) => setTimeout(done, 500));
				expect(sent.apply).toBe(applies);
				// the arrow key down (0.39) is another batch: sent, and the daemon answers (it refuses it too)
				await page.getByTestId("field-motion_blur").focus();
				await slider.focus();
				await page.keyboard.press("ArrowDown");
				await poll(() => sent.apply > applies, { timeout: 10_000 }).toBe(true);
				// a drag to the left end is not held back: its gesture goes out and 0 is written
				await page.getByTestId("field-motion_blur").focus();
				const gestures = sent.gesture;
				const box = await slider.boundingBox();
				if (!box) throw new Error("the slider has no box");
				const y = box.y + box.height / 2;
				await page.mouse.move(box.x + box.width * 0.4, y);
				await page.mouse.down();
				await page.mouse.move(box.x - 20, y, { steps: 12 });
				await page.mouse.up();
				await poll(() => sent.gesture > gestures, { timeout: 10_000 }).toBe(
					true,
				);
				await poll(async () => ((await p.motionBlur()) ?? 0) === 0, {
					timeout: 10_000,
				}).toBe(true);
				await poll(() => (namespaceBlur(p.draft, p.video) ?? 0) === 0, {
					timeout: 10_000,
				}).toBe(true);
				// the only failed request is the daemon's 409 to the arrow key down (0.39 is refused, as judged above)
				expect(
					browser.errors.filter(
						(e) => !e.includes("/peaks") && !e.includes("409"),
					),
				).toEqual([]);
				expect(browser.errors.some((e) => e.includes("http 409"))).toBe(true);
			} finally {
				await browser.close();
			}
		},
	);

	/** Sends `commands` over the socket as one edit (written, with its warning, when it changes CapCut's files too). */
	const seed = (id: string, commands: unknown[]) =>
		(daemon as DaemonSession).socketJson(`/api/projects/${id}/apply`, {
			method: "POST",
			body: JSON.stringify({ commands, label: "seed" }),
		});
	const docOf = async (id: string) =>
		(
			(await (daemon as DaemonSession).socketJson(`/api/projects/${id}`)) as {
				doc: VideoDocument;
			}
		).doc;

	browserTest(
		"segment menu: 조각 끄기 is switched off with the daemon's reason and sends nothing; 조각 켜기 on an off 조각 is written",
		async () => {
			// a 조각 that is on: turning it off is a Fishcut-only value, refused
			const p = await draftProject();
			const video = segmentsOf(p.doc, "video")[0]?.id as string;
			const a = await open(p.id, join(root, "out-g"));
			try {
				await a.page
					.locator(`.tl-seg[data-segment-id="${video}"]`)
					.click({ force: true, button: "right" });
				const off = a.page.getByTestId("menu-item-disable");
				expect(await off.innerText()).toContain("조각 끄기");
				await poll(() => off.getAttribute("aria-disabled"), {
					timeout: 10_000,
				}).toBe("true");
				const reason = (await off.getAttribute("title")) ?? "";
				expect(reason.length).toBeGreaterThan(0);
				const applies = a.sent.apply;
				await off.click({ force: true });
				await new Promise((done) => setTimeout(done, 500));
				expect(a.sent.apply).toBe(applies);
				expect(
					(await docOf(p.id)).tracks
						.flatMap((t) => t.segments)
						.find((s) => s.id === video)?.disabled,
				).not.toBe(true);
			} finally {
				await a.browser.close();
			}

			// a 조각 already off (the value reached fishcut.json with an edit that changed CapCut's files too)
			const q = await draftProject();
			const video2 = segmentsOf(q.doc, "video")[0]?.id as string;
			await seed(q.id, [
				{
					type: "segment.set_disabled",
					params: { segment_id: video2, disabled: true },
				},
				{
					type: "segment.set_transform",
					params: { segment_id: video2, props: { opacity: 0.5 } },
				},
			]);
			expect(namespaceSegment(q.draft, video2)?.disabled).toBe(true);
			const b = await open(q.id, join(root, "out-h"));
			try {
				const judged = b.sent.judge;
				await b.page
					.locator(`.tl-seg[data-segment-id="${video2}"]`)
					.click({ force: true, button: "right" });
				const on = b.page.getByTestId("menu-item-disable");
				expect(await on.innerText()).toContain("조각 켜기");
				// asked, answered, and not switched off
				await poll(() => b.sent.judge > judged, { timeout: 10_000 }).toBe(true);
				await new Promise((done) => setTimeout(done, 500));
				expect(await on.getAttribute("aria-disabled")).toBeNull();
				const applies = b.sent.apply;
				await on.click();
				await poll(() => b.sent.apply > applies, { timeout: 10_000 }).toBe(
					true,
				);
				await poll(
					async () =>
						(await docOf(q.id)).tracks
							.flatMap((t) => t.segments)
							.find((s) => s.id === video2)?.disabled !== true,
					{ timeout: 10_000 },
				).toBe(true);
				await poll(
					() => namespaceSegment(q.draft, video2)?.disabled === undefined,
					{
						timeout: 10_000,
					},
				).toBe(true);
				expect(await b.page.getByTestId("edit-error").count()).toBe(0);
			} finally {
				await b.browser.close();
			}
		},
	);

	browserTest(
		"keyframe menu: a leftover volume keyframe's 삭제 is switched off; '키프레임 모두 삭제' is offered, sent and written",
		async () => {
			const p = await draftProject();
			const audio = segmentsOf(p.doc, "audio")[0]?.id as string;
			const video = segmentsOf(p.doc, "video")[0]?.id as string;
			const key = (at_us: number, value: number) => ({
				type: "keyframe.set",
				params: { segment_id: audio, prop: "volume", at_us, value },
			});
			await seed(p.id, [
				key(0, 0.5),
				key(500_000, 0.8),
				{
					type: "segment.set_transform",
					params: { segment_id: video, props: { opacity: 0.5 } },
				},
			]);
			const keyed = () =>
				(
					namespaceSegment(p.draft, audio)?.keyframes as
						| { volume?: unknown[] }
						| undefined
				)?.volume?.length ?? 0;
			expect(keyed()).toBe(2);
			const { browser, page, sent } = await open(p.id, join(root, "out-i"));
			try {
				await page
					.locator(`.tl-seg[data-segment-id="${audio}"]`)
					.click({ force: true });
				const mark = page.getByTestId(`kf-mark-${audio}-0`);
				await mark.waitFor();
				await mark.click({ button: "right" });
				await page.getByTestId("kf-menu").waitFor();
				const one = page.getByTestId("menu-item-kf-delete");
				await poll(() => one.getAttribute("aria-disabled"), {
					timeout: 10_000,
				}).toBe("true");
				expect(
					((await one.getAttribute("title")) ?? "").length,
				).toBeGreaterThan(0);
				const all = page.getByTestId("menu-item-kf-delete-all");
				await all.waitFor();
				expect(await all.innerText()).toContain("키프레임 모두 삭제");
				expect(await all.getAttribute("aria-disabled")).toBeNull();
				// the switched-off one sends nothing
				const applies = sent.apply;
				await one.click({ force: true });
				await new Promise((done) => setTimeout(done, 500));
				expect(sent.apply).toBe(applies);
				// the way out: sent and written (the draft's fishcut.json no longer holds them)
				await all.click();
				await poll(() => sent.apply > applies, { timeout: 10_000 }).toBe(true);
				await poll(() => keyed(), { timeout: 10_000 }).toBe(0);
				const left = (await docOf(p.id)).tracks
					.flatMap((t) => t.segments)
					.find((s) => s.id === audio)?.keyframes?.volume;
				expect(left?.length ?? 0).toBe(0);
				expect(await page.getByTestId("edit-error").count()).toBe(0);
				expect(browser.errors.filter((e) => !e.includes("/peaks"))).toEqual([]);
			} finally {
				await browser.close();
			}
		},
	);
});

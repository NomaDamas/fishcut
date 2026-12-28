// The sound panel's 온라인 view and 기본 소리 묶음 (#1225) on a real daemon and a real headless Chromium. The daemon
// talks to the local fake Openverse (packages/core/providers/test/fake-audio-search.ts) with FISHCUT_API_FAKE_ONLY=1,
// keeps keys in memory (Freesound has none), its library folder is empty, and its pinned list is a test list whose
// pin hashes to the fake's bytes. Judgements read the daemon's document and routes.
//   starter-sounds: the one-time question in the 음악 list; 나중에 saves the answer and the question stays away; the
//     empty list's 기본 소리 받기 runs library.install_starter and the sound joins the list; + puts it on an audio
//     track and its asset keeps the 출처 기록
//   online-search-insert: the 온라인 tab of 효과음 (Openverse only, Freesound as a short status line, the Openverse
//     notice), a search (every allowed license, decided 2026-11-15) shows rows with title, author, length and
//     badge, a CC BY row marked as needing a credit line, no license toggle, a
//     preview plays through the daemon, + fetches the result and puts it at the playhead as one entry, selected
//   online-coverr-music (#1270): Coverr music is off without its key; once the key is saved, the 음악 list's Coverr source
//     shows its tracks as 비상업 rows and Coverr's clickable logo (the official file through the daemon, white on a dark
//     screen, dark on a light one) with the non-commercial line under the results
// online-sounds.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	type Snapshot,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface OnlineSoundsScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
	/** The test pinned list's one sound. */
	starterId: string;
}

/** The words Openverse's terms (section 4) ask for, as the page shows them. */
const NOTICE = "Made using Openverse; not endorsed or certified by Openverse";

const audioSegments = (doc: VideoDocument): Segment[] =>
	doc.tracks
		.filter((t) => t.type === "audio")
		.flatMap((t) => t.segments)
		.sort((a, b) => a.at_us - b.at_us);

export async function runOnlineSoundsScenario(
	o: OnlineSoundsScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	let heldNotifications: Array<() => void> | undefined;
	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (ctx: StepContext, ok: (s: Snapshot) => boolean, what: string) =>
		untilDaemon(ctx.daemon, id, ok, what, 20_000);
	const starter = () =>
		o.daemon.json("/api/library/starter") as Promise<{
			answer: string | null;
			installed: number;
			total: number;
		}>;

	return runScenario({
		name: "online-sounds",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1440, height: 900 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					await ctx.page
						.context()
						.routeWebSocket(/\/api\/projects\/[^/]+\/events$/, (client) => {
							const server = client.connectToServer();
							server.onMessage((message) => {
								const { event } = JSON.parse(message.toString());
								if (
									heldNotifications &&
									(event === "committed" || event === "updated")
								) {
									heldNotifications.push(() => client.send(message));
								} else {
									client.send(message);
								}
							});
						});
					id = (await createProject(ctx, "")).id;
					await ctx.page.getByTestId("rail-audio").click();
					return `blank project ${id}`;
				},
			},
			{
				id: "starter-sounds",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("category-audio-music").click();
					const list = page.getByTestId("library-music");
					const prompt = list.getByTestId("starter-prompt");
					await prompt.waitFor();
					assert.match(await prompt.innerText(), /기본 소리 1개를 받을까요\?/);
					await ctx.shot("01-starter-question.png");
					// one way to take them at a time: no 기본 소리 받기 under the question
					assert.equal(await list.getByTestId("starter-take-empty").count(), 0);
					// 나중에: the answer is kept and the question does not come back
					await prompt.getByTestId("starter-later").click();
					await until(
						async () => (await starter()).answer === "declined",
						"the answer saved",
					);
					await prompt.waitFor({ state: "detached" });
					await page.getByTestId("category-audio-sfx").click();
					await page.getByTestId("category-audio-music").click();
					assert.equal(await list.getByTestId("starter-prompt").count(), 0);
					// the empty list keeps a way to take them later
					await list.getByTestId("starter-take-empty").click();
					const row = list.getByTestId(`library-row-${o.starterId}`);
					await row.waitFor({ timeout: 20_000 });
					assert.deepEqual(await starter(), {
						...(await starter()),
						answer: "installed",
						installed: 1,
					});
					assert.equal(await list.getByTestId("starter-take-empty").count(), 0);
					await ctx.shot("02-starter-in-library.png");
					// + places it; the asset keeps where it came from
					await list.getByTestId(`library-add-${o.starterId}`).click();
					const s = await wait(
						ctx,
						(x) => audioSegments(x.doc).length === 1,
						"the starter sound on an audio track",
					);
					const seg = audioSegments(s.doc)[0];
					const asset = s.doc.assets.find((a) => a.id === seg?.asset_id);
					assert.equal(asset?.provenance?.params?.source, "openverse");
					assert.equal(asset?.provenance?.params?.license_id, "CC0-1.0");
					return `declined, then taken from the empty list: ${o.starterId} placed with its 출처 기록`;
				},
			},
			{
				id: "online-search-insert",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("category-audio-sfx").click();
					await page.getByTestId("audio-sfx-online").click();
					const view = page.getByTestId("online-sfx");
					await view.waitFor();
					// Openverse only: no source picker; Freesound has no key, so its 키 없음 줄 (name, 키 없음, the button)
					assert.equal(await view.getByTestId("online-sources").count(), 0);
					assert.equal(
						await view.getByTestId("online-source-off-freesound").textContent(),
						"Freesound 키 없음API 키 연결",
					);
					assert.equal(
						await view
							.getByTestId("online-source-off-freesound-keys")
							.textContent(),
						"API 키 연결",
					);
					assert.equal(
						(
							await view.getByTestId("online-openverse-notice").innerText()
						).trim(),
						NOTICE,
					);
					// every allowed license by default: no license toggle
					assert.equal(await view.locator('input[type="checkbox"]').count(), 0);
					// Coverr music (#1270) is off the same way: its own 키 없음 줄
					assert.equal(
						await view
							.getByTestId("online-source-off-coverr-audio")
							.textContent(),
						"Coverr 키 없음API 키 연결",
					);
					// #1156: no prose besides the notice (the two 키 없음 줄 are not paragraphs); no key name on the page
					assert.equal(await view.locator("p").count(), 0);
					assert.ok(
						!/_API_KEY/.test((await view.textContent()) ?? ""),
						"a key name is shown",
					);
					await ctx.shot("03-online-empty.png");

					await view.getByTestId("online-search").fill("whoosh");
					await view.getByTestId("online-search").press("Enter");
					const rows = view.locator('[data-testid^="online-row-"]');
					await until(
						async () => (await rows.count()) === 4,
						"three CC0 results and one CC BY",
					);
					assert.deepEqual(
						await rows.evaluateAll((els) =>
							els.map((e) => e.getAttribute("data-license")),
						),
						["cc0", "cc0", "cc0", "by"],
					);
					const first = rows.first();
					const text = await first.innerText();
					assert.match(text, /Deep Whoosh #1/);
					assert.match(text, /00:03/);
					assert.match(text, /CC0/);
					await ctx.shot("04-online-results.png");

					const by = view.locator('[data-license="by"]');
					assert.equal(await by.count(), 1);
					assert.match(await by.innerText(), /CC BY/);
					const badge = by.locator('[data-testid^="online-license-"]');
					assert.match(
						(await badge.getAttribute("title")) ?? "",
						/^CC BY 4\.0, 출처 표기 필요$/,
					);
					await ctx.shot("05-online-cc-by.png");

					// a preview is the daemon's route; the page never addresses the source
					const hit = (await first.getAttribute("data-testid"))?.replace(
						"online-row-",
						"",
					);
					assert.ok(hit);
					const preview = page.waitForResponse((r) =>
						r.url().includes(`/api/audio-search/preview/openverse/${hit}`),
					);
					await view.getByTestId(`online-listen-${hit}`).click();
					// <audio> asks with a Range
					assert.ok([200, 206].includes((await preview).status()));
					await view.getByTestId(`online-listen-${hit}`).click();

					const n0 = (await snap(ctx)).project.undo.length;
					await view.getByTestId(`online-add-${hit}`).click();
					const s = await wait(
						ctx,
						(x) =>
							audioSegments(x.doc).some(
								(seg) =>
									x.doc.assets.find((a) => a.id === seg.asset_id)?.provenance
										?.params?.source_id === hit,
							),
						"the fetched sound on an audio track",
					);
					const placed = audioSegments(s.doc).find(
						(seg) =>
							s.doc.assets.find((a) => a.id === seg.asset_id)?.provenance
								?.params?.source_id === hit,
					);
					assert.ok(placed);
					// the fetch's system entry and the insert's own entry
					assert.equal(s.project.undo.length, n0 + 2);
					await until(
						async () =>
							(await page
								.getByTestId("inspector")
								.getAttribute("data-segment-id")) === placed.id,
						"the new segment selected",
					);
					// 25cb28486: a fetched asset can already belong to the daemon document while the timeline still shows the old revision.
					const drawn = await page.locator(".tl-seg[data-segment-id]").count();
					assert.ok(drawn > 0);
					heldNotifications = [];
					try {
						for (const index of [1, 3]) {
							const next = (
								await rows.nth(index).getAttribute("data-testid")
							)?.slice("online-row-".length);
							assert.ok(next);
							const before = await snap(ctx);
							const isMatch = (doc: VideoDocument, seg: Segment) =>
								doc.assets.find((asset) => asset.id === seg.asset_id)
									?.provenance?.params?.source_id === next;
							assert.ok(
								!before.doc.assets.some(
									(asset) => asset.provenance?.params?.source_id === next,
								),
							);
							await view.getByTestId(`online-add-${next}`).click();
							const saved = await wait(
								ctx,
								(s) => audioSegments(s.doc).some((seg) => isMatch(s.doc, seg)),
								"a new sound is placed even while its import notification is delayed",
							);
							assert.equal(
								audioSegments(saved.doc).filter((seg) =>
									isMatch(saved.doc, seg),
								).length,
								1,
							);
							assert.equal(
								saved.project.undo.length,
								before.project.undo.length + 2,
							);
							assert.equal(
								await page.locator(".tl-seg[data-segment-id]").count(),
								drawn,
							);
						}
						assert.ok(heldNotifications.length > 0);
					} finally {
						for (const deliver of heldNotifications) deliver();
						heldNotifications = undefined;
					}
					return `3 CC0 results, 4 with CC BY, preview through the daemon, ${hit} placed as ${placed.id}; 2 further sounds inserted once each while the timeline still showed its earlier revision`;
				},
			},
			{
				id: "online-coverr-music",
				async run(ctx) {
					const { page } = ctx;
					// the key is saved the way the CLI does it, over the socket (the test daemon keeps keys in memory)
					await ctx.daemon.socketJson("/api/keys/COVERR_API_KEY", {
						method: "PUT",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ value: "test-coverr-key-0123456789" }),
					});
					await page.reload();
					await page.getByTestId("rail-audio").click();
					await page.getByTestId("category-audio-music").click();
					await page.getByTestId("audio-music-online").click();
					const view = page.getByTestId("online-music");
					await view.waitFor();
					await view.getByTestId("online-source-coverr-audio").click();
					await view.getByTestId("online-search").fill("ambient");
					await view.getByTestId("online-search").press("Enter");
					const rows = view.locator('[data-testid^="online-row-"]');
					await until(
						async () => ((await rows.count()) === 2 ? true : undefined),
						"two Coverr tracks",
					);
					assert.deepEqual(
						await rows.evaluateAll((els) =>
							els.map((e) => e.getAttribute("data-license")),
						),
						["nc", "nc"],
					);
					const first = rows.first();
					assert.match(await first.innerText(), /Zero Gravity/);
					assert.match(await first.innerText(), /비상업/);
					assert.match(
						(await first
							.locator('[data-testid^="online-license-"]')
							.getAttribute("title")) ?? "",
						/비상업 이용만/,
					);
					// Coverr's API documentation asks for its clickable logo: the official file, read by the daemon
					const brand = view.getByTestId("online-brand");
					const link = brand.getByTestId("online-brand-link");
					assert.equal(await link.getAttribute("href"), "https://coverr.co/");
					assert.match((await brand.innerText()) ?? "", /비상업 이용만/);
					const logo = () => link.locator("img");
					const loaded = (variant: string) =>
						until(
							async () =>
								(await logo().getAttribute("data-variant")) === variant &&
								(await logo().evaluate(
									(el) => (el as HTMLImageElement).naturalWidth > 0,
								))
									? true
									: undefined,
							`the ${variant} logo loaded from the daemon`,
						);
					assert.match(
						(await logo().getAttribute("src")) ?? "",
						/^\/api\/audio-search\/brand\/coverr-audio\/(white|dark)$/,
					);
					await page.emulateMedia({ colorScheme: "dark" });
					await loaded("white");
					await brand.scrollIntoViewIfNeeded();
					await ctx.shot("06-coverr-music-dark.png");
					await page.emulateMedia({ colorScheme: "light" });
					await loaded("dark");
					await brand.scrollIntoViewIfNeeded();
					await ctx.shot("07-coverr-music-light.png");
					return "Coverr music: key saved, two 비상업 tracks, the official logo linked to coverr.co in both colors";
				},
			},
		],
	});
}

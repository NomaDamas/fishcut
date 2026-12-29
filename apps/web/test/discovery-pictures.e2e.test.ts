import { expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { runScenario } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { cli } from "./edit-helpers.ts";
import { CLIP_SOURCE } from "./fixture-project.ts";

setDefaultTimeout(180_000);

// The pictures of kept links on 레퍼런스 찾기 in a real window (#2150, #2660), against a real daemon with its own data
// folder (no key, no network). The links are made up, the covers are generated here, and the one video is the
// repository's synthetic clip. An imported Instagram link has no picture unless its import gave a file; a downloaded
// reference gives its card the clip's first frame; imports that come one after another all stay in 둘러보기, with
// nothing pressed on the page.
const IG = (id: string) => `https://www.instagram.com/reel/${id}/`;
const TT = "https://www.tiktok.com/@fixture/video/7000000000000000001";
const YT = "https://www.youtube.com/shorts/aaaaaaaaaaa";

/** A solid-color-gradient PNG (truecolor), enough to tell two covers apart by eye. */
function png(width: number, height: number, rgb: [number, number, number]) {
	const crcTable = Array.from({ length: 256 }, (_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	const crc = (bytes: Buffer) => {
		let c = 0xffffffff;
		for (const b of bytes) c = (crcTable[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	};
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const out = Buffer.alloc(8 + data.length + 4);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(crc(body), 8 + data.length);
		return out;
	};
	const rows = Buffer.alloc((width * 3 + 1) * height);
	for (let y = 0; y < height; y++) {
		const row = (width * 3 + 1) * y;
		for (let x = 0; x < width; x++) {
			const shade = 0.35 + 0.65 * (y / height);
			rows[row + 1 + x * 3] = Math.round(rgb[0] * shade);
			rows[row + 2 + x * 3] = Math.round(rgb[1] * shade);
			rows[row + 3 + x * 3] = Math.round(rgb[2] * shade);
		}
	}
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 2, 0, 0, 0], 8);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(rows)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

browserTest(
	"candidate pictures: an import's own picture, a downloaded reference's first frame, earlier imports stay",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "discovery-pictures."));
		const web = await buildWeb(join(tmp, "dist"));
		const cover = (name: string, rgb: [number, number, number]) => {
			const path = join(tmp, name);
			writeFileSync(path, png(270, 480, rgb));
			return path;
		};
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
				YOUTUBE_DATA_API_KEY: "",
			},
		});
		const importLink = async (
			url: string,
			title: string,
			extra: string[] = [],
		) => {
			const r = await cli(daemon, [
				"discover",
				"import",
				url,
				...extra,
				"--params",
				JSON.stringify({ title }),
				"--json",
			]);
			expect(r.code, r.stderr || r.stdout).toBe(0);
			return r.json as {
				candidate: { id: string; preview?: { kind: string } };
			};
		};
		try {
			const report = await runScenario({
				name: "discovery-pictures",
				url: `${await daemon.launchUrl()}#/references`,
				daemon,
				outDir: process.env.FISHCUT_E2E_OUT ?? join(tmp, "shots"),
				viewport: { width: 1440, height: 960 },
				steps: [
					{
						id: "imports",
						async run({ page }) {
							// a link with a cover file, a link without one, and a link whose video was downloaded as a reference
							const withCover = await importLink(
								IG("Cover0001"),
								"가져온 Instagram 릴스 (그림 있음)",
								["--thumbnail", cover("cover-1.png", [210, 90, 120])],
							);
							expect(withCover.candidate.preview?.kind).toBe("image");
							const bare = await importLink(
								TT,
								"가져온 TikTok 영상 (그림 없음)",
							);
							expect(bare.candidate.preview).toBeUndefined();
							const made = (await daemon.socketJson("/api/projects/open", {
								method: "POST",
								headers: { "content-type": "application/json" },
								body: JSON.stringify({
									path: join(tmp, "analysis"),
									create: true,
									name: "분석용 프로젝트",
								}),
							})) as { project: { id: string } };
							const project = made.project.id;
							const upload = (await daemon.socketJson(
								`/api/projects/${project}/import?name=ref.mp4&as=reference`,
								{ method: "POST", body: readFileSync(CLIP_SOURCE) },
							)) as { asset: { props: object } };
							await daemon.socketJson(`/api/projects/${project}/apply`, {
								method: "POST",
								headers: { "content-type": "application/json" },
								body: JSON.stringify({
									commands: {
										type: "asset.add",
										params: {
											...upload.asset,
											props: { ...upload.asset.props, source_url: YT },
										},
									},
									actor: "system",
									label: "레퍼런스 넣기",
								}),
							});
							await importLink(YT, "내려받은 YouTube 쇼츠 (받은 자리)");
							await daemon.socketJson("/api/discover/link", {
								method: "POST",
								headers: { "content-type": "application/json" },
								body: JSON.stringify({ project_id: project }),
							});

							// an imported link has no publish day: only the whole period holds it
							await page.getByTestId("period-all").click();
							const cards = page.getByTestId("post-card");
							await until(
								async () => (await cards.count()) === 3,
								"three imported links in 둘러보기",
							);
							const card = (title: string) => cards.filter({ hasText: title });
							// the cover file: an image from the page's own origin that decoded
							const image = card("그림 있음").locator(
								'img[data-testid="card-picture"]',
							);
							await image.waitFor();
							expect(await image.getAttribute("src")).toMatch(
								/^\/api\/discover\/candidates\/.+\/thumbnail\?f=[0-9a-f]{32}\.png$/,
							);
							await until(
								async () =>
									(await image.evaluate(
										(el: HTMLImageElement) => el.naturalWidth,
									)) === 270,
								"the cover decoded",
							);
							// the downloaded reference: the first frame of its own media, drawn by the page
							const video = card("받은 자리").locator(
								'video[data-testid="card-picture"]',
							);
							await video.waitFor();
							expect(await video.getAttribute("src")).toMatch(
								new RegExp(`^/api/projects/${project}/media/[^/#]+#t=0\\.1$`),
							);
							await until(
								async () =>
									(await video.evaluate(
										(el: HTMLVideoElement) => el.videoWidth,
									)) > 0,
								"the first frame of the reference was decoded",
							);
							// no picture at all says so
							expect(
								await card("그림 없음").getByText("미리보기 없음").count(),
							).toBe(1);
							return "three imports in 둘러보기: the cover file as an image, the downloaded reference as its first frame, the bare link as 미리보기 없음";
						},
					},
					{
						id: "earlier-imports-stay",
						async run({ page }) {
							await importLink(
								IG("Cover0002"),
								"그 다음에 가져온 Instagram 릴스",
								["--thumbnail", cover("cover-2.png", [60, 150, 220])],
							);
							const cards = page.getByTestId("post-card");
							await until(
								async () => (await cards.count()) === 4,
								"the second import joins the first three",
								15_000,
							);
							for (const title of [
								"그 다음에 가져온 Instagram 릴스",
								"내려받은 YouTube 쇼츠 (받은 자리)",
								"가져온 TikTok 영상 (그림 없음)",
								"가져온 Instagram 릴스 (그림 있음)",
							])
								expect(await cards.filter({ hasText: title }).count()).toBe(1);
							// every picture is drawn before the step's picture is taken
							await until(
								async () =>
									(await page.evaluate(() =>
										[
											...document.querySelectorAll<HTMLElement>(
												'[data-testid="card-picture"]',
											),
										].every((el) =>
											el instanceof HTMLVideoElement
												? el.videoWidth > 0
												: (el as HTMLImageElement).naturalWidth > 0,
										),
									)) === true,
								"every picture decoded",
							);
							return "a second import joined the first three with nothing pressed";
						},
					},
					{
						id: "kept",
						async run({ page }) {
							const cards = page.getByTestId("post-card");
							// a video holds the downloaded one already, so it is in 보관함 and its bookmark has nothing to do
							const held = cards
								.filter({ hasText: "받은 자리" })
								.getByTestId("card-keep");
							expect(await held.getAttribute("aria-label")).toBe(
								"이걸로 만든 영상이 있어 보관함에 남습니다",
							);
							expect(await held.isDisabled()).toBe(true);
							await cards
								.filter({ hasText: "그림 있음" })
								.getByTestId("card-keep")
								.click();
							await page.getByTestId("references-shelf").click();
							const shelf = page.getByTestId("shelf-card");
							await until(
								async () => (await shelf.count()) === 2,
								"the held one and the kept one",
							);
							const savedFrame = shelf.locator(
								'video[data-testid="card-picture"]',
							);
							await savedFrame.waitFor();
							await until(
								async () =>
									(await savedFrame.evaluate(
										(el: HTMLVideoElement) => el.videoWidth,
									)) > 0,
								"the held card's first frame was decoded",
							);
							const cover = shelf.locator('img[data-testid="card-picture"]');
							await until(
								async () =>
									(await cover.evaluate(
										(el: HTMLImageElement) => el.naturalWidth,
									)) === 270,
								"the kept card's cover was decoded",
							);
							return "the kept links are in 보관함 with their pictures";
						},
					},
				],
			});
			expect(report.status, JSON.stringify(report.steps)).toBe("pass");
		} finally {
			await daemon.stop();
		}
	},
);

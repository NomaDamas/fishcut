// proof: heavy browser
// 내 메모 under an analysis' 출처 and the views of the videos made from it (#2859), on a real daemon. The memo is the
// candidate's: saved here it is the one 레퍼런스 찾기 shows, a draft goes both ways, one another window wrote is not
// written over, and the remote address only reads it. The videos, publish records and numbers are made up.
import { expect } from "bun:test";
import { dirname, join } from "node:path";
import { PublishingStore } from "@fishcut/core/publishing";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { analysisSetup, FACTS, REEL, unexpected } from "./analysis-scenario.ts";
import { remoteSetup, TAILNET, watchRefused } from "./remote-setup.ts";

const CANDIDATE = "instagram:SYNTHETIC01";
const READ = `/api/discover/candidates/${encodeURIComponent(CANDIDATE)}`;

interface Candidate {
	saved: boolean;
	user_notes: string;
	title: string;
	creator: string | null;
}

/** Views of made-up posts on one channel, so that one video stands above what it usually gets and one far below. */
function publish(dataDir: string, videos: [string, number][]) {
	const store = new PublishingStore(join(dataDir, "publishing"));
	const ago = (days: number) =>
		new Date(Date.now() - days * 86_400_000).toISOString();
	store.saveChannel({
		id: "ch_example",
		platform: "instagram",
		name: "example channel",
		createdAt: ago(200),
	});
	const posts: [string, number][] = [
		...videos,
		...[900, 1000, 1100, 1200, 1300].map((views, n): [string, number] => [
			`/nowhere/filler-${n}`,
			views,
		]),
	];
	for (const [n, [project, views]] of posts.entries()) {
		store.saveRecord({
			id: `record-${n}`,
			project,
			channelId: "ch_example",
			platform: "instagram",
			filename: "x.mp4",
			sha256: `${n}`,
			bytes: 1,
			title: `made up post ${n}`,
			privacy: "public",
			postId: `post-${n}`,
			status: "complete",
			approval: "a",
			createdAt: ago(20 + n),
		});
		store.saveSnapshot({
			recordId: `record-${n}`,
			platform: "instagram",
			fetchedAt: ago(1),
			values: { views },
			gaps: [],
		});
	}
}

browserTest(
	"영상 분석: 내 메모 is saved by keyboard as the candidate's, shared with 레퍼런스 찾기, never written over unseen",
	async () => {
		const t = await analysisSetup({ width: 1440, height: 900 });
		const { page, daemon, browser, post } = t;
		let shelfReads = 0;
		page.on("request", (request) => {
			if (new URL(request.url()).pathname === "/api/discover/shelf")
				shelfReads++;
		});
		try {
			const { project } = (await post("/api/projects", {
				analysis: { url: REEL },
			})) as { project: { id: string } };
			await t.addReference(project.id, FACTS);
			const made: Record<string, string> = {};
			for (const name of ["잘 된 영상", "안 된 영상", "올리기 전 영상"]) {
				const id = await t.add(name);
				await t.addReference(id, FACTS);
				made[name] = id;
			}
			const folder = async (name: string) =>
				(
					(await daemon.socketJson(`/api/projects/${made[name]}`)) as {
						project: { path: string };
					}
				).project.path;
			publish(join(dirname(daemon.socket), "data"), [
				[await folder("잘 된 영상"), 1_040_000],
				[await folder("안 된 영상"), 12],
			]);
			const stored = async () =>
				((await daemon.socketJson(READ)) as { candidate: Candidate }).candidate;

			await page.goto(await daemon.launchUrl());
			await page.goto(`${daemon.url}/#/analysis/${project.id}`);
			const rail = page.getByTestId("analysis-rail");
			const memo = rail.getByRole("textbox", { name: "내 메모" });
			const save = rail.getByTestId("analysis-memo-save");
			const unsaved = rail.getByTestId("analysis-memo-unsaved");
			const enabled = () => save.getAttribute("aria-disabled");

			// 1. no candidate yet: an empty memo that cannot be saved, and the views of what was made
			await memo.waitFor();
			expect(await memo.inputValue()).toBe("");
			expect(await enabled()).toBe("true");
			const row = (name: string) =>
				rail.locator(`button[data-project-id="${made[name]}"]`);
			const views = (name: string) =>
				row(name).getByTestId("analysis-video-views");
			await views("올리기 전 영상").getByText("아직 안 올림").waitFor();
			expect(await views("잘 된 영상").innerText()).toBe("104만회");
			expect(await views("잘 된 영상").getAttribute("data-tone")).toBe("high");
			expect(await views("안 된 영상").innerText()).toBe("12회");
			expect(await views("안 된 영상").getAttribute("data-tone")).toBe("low");

			// the list comes anew with every edit; the 보관함, an expensive read, is read again only when the rows are
			// other videos, or when the window comes back to the front
			const read = shelfReads;
			await post(`/api/projects/${made["올리기 전 영상"]}/apply`, {
				commands: [
					{ type: "document.set_name", params: { name: "이름을 바꾼 영상" } },
				],
				actor: "ai",
				label: "시험 준비",
			});
			await row("올리기 전 영상")
				.locator("strong", { hasText: "이름을 바꾼 영상" })
				.waitFor();
			await page.waitForTimeout(500);
			expect(shelfReads).toBe(read);
			await page.evaluate(() => window.dispatchEvent(new Event("focus")));
			await until(async () => shelfReads === read + 1, "a read on coming back");
			made["새 영상"] = await t.add("새 영상");
			await t.addReference(made["새 영상"], FACTS);
			await views("새 영상").getByText("아직 안 올림").waitFor();
			expect(shelfReads).toBe(read + 2);

			// 2. by keyboard: from the link above into the field, and ⌘Enter saves. The link is imported with its words
			await rail.getByTestId("analysis-source-link").focus();
			await page.keyboard.press("Tab");
			expect(await focused(page)).toBe("내 메모");
			await page.keyboard.type("첫 컷만 따라 하기");
			await unsaved.waitFor();
			// Enter in the middle of a Korean syllable is the input method's: nothing is saved
			await memo.dispatchEvent("keydown", {
				key: "Enter",
				metaKey: true,
				isComposing: true,
			});
			await page.waitForTimeout(300);
			expect(
				(await daemon.socketJson("/api/discover/saved")) as object,
			).toEqual(expect.objectContaining({ candidates: [] }));
			await page.keyboard.press("Meta+Enter");
			await until(
				async () => (await unsaved.count()) === 0,
				"the memo to be saved",
			);
			expect(await enabled()).toBe("true");
			expect(await focused(page)).toBe("내 메모");
			expect(await stored()).toMatchObject({
				saved: true,
				user_notes: "첫 컷만 따라 하기",
				title: "예시 릴스",
				creator: "@example_channel",
			});

			// 3. it is there after a reload, and in the candidate's detail of 레퍼런스 찾기
			await page.reload();
			await memo.waitFor();
			expect(await memo.inputValue()).toBe("첫 컷만 따라 하기");
			await page.getByTestId("nav-references").click();
			await page.getByTestId("discovery-tab-saved").click();
			await page.locator(".discovery-card").click();
			const there = page.getByLabel("후보 메모");
			expect(await there.inputValue()).toBe("첫 컷만 따라 하기");
			// a draft written there is the one here
			await there.fill("첫 컷만 따라 하기. 음악도");
			await page.getByTestId("discovery-memo-unsaved").waitFor();
			await page.getByTestId("nav-analysis").click();
			await page.goto(`${daemon.url}/#/analysis/${project.id}`);
			await unsaved.waitFor();
			expect(await memo.inputValue()).toBe("첫 컷만 따라 하기. 음악도");

			// 4. another window wrote in the meantime: nothing is written over, and the person picks
			const elsewhere = (user_notes: string) =>
				post(`${READ}/save`, { user_notes });
			await elsewhere("터미널에서 쓴 메모");
			await save.click();
			const changed = rail.getByTestId("analysis-memo-changed");
			await changed.getByText("터미널에서 쓴 메모").waitFor();
			expect((await stored()).user_notes).toBe("터미널에서 쓴 메모");
			await changed
				.getByRole("button", { name: "저장된 메모로 바꾸기" })
				.click();
			expect(await memo.inputValue()).toBe("터미널에서 쓴 메모");
			expect(await focused(page)).toBe("내 메모");
			expect(await unsaved.count()).toBe(0);
			await elsewhere("다시 바꾼 메모");
			await memo.fill("내가 고른 글");
			await save.click();
			await changed.getByRole("button", { name: "내 글로 저장" }).click();
			await until(
				async () => (await stored()).user_notes === "내가 고른 글",
				"my words to be stored",
			);
			await changed.waitFor({ state: "detached" });

			// 5. emptied and saved: no memo, and the reference stays in the 보관함
			await memo.fill("");
			await save.click();
			await until(
				async () => (await stored()).user_notes === "",
				"the memo to go",
			);
			expect((await stored()).saved).toBe(true);
			expect(unexpected(browser.errors)).toEqual([]);

			// 6. a memo that cannot be read is not written over: the reason, and reading again
			await page.route("**/api/discover/candidates/**", (route) =>
				route.fulfill({
					status: 500,
					json: { ok: false, error: { message: "저장 파일을 읽지 못함" } },
				}),
			);
			await page.reload();
			const part = rail.getByTestId("analysis-memo");
			await part
				.getByRole("alert")
				.getByText("저장 파일을 읽지 못함")
				.waitFor();
			expect(await memo.count()).toBe(0);
			expect(await save.count()).toBe(0);
			await page.unrouteAll({ behavior: "wait" });
			await part.getByRole("button", { name: "다시 읽기" }).click();
			await memo.waitFor();
		} finally {
			await t.close();
		}
	},
	120_000,
);

/** The accessible name of the focused field. */
const focused = (page: Page) =>
	page.evaluate(() => {
		const id = document.activeElement?.getAttribute("aria-labelledby");
		return id ? document.getElementById(id)?.textContent : null;
	});

browserTest(
	"영상 분석 on the remote address: a stored memo is shown and nothing can be written; without one there is no place",
	async () => {
		const { doc, origin, socket, daemon, browser, close } = await remoteSetup();
		const refused: string[] = [];
		try {
			const post = async (path: string, body: object) => {
				const answer = await fetch(`http://localhost${path}`, {
					unix: socket,
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
				expect(answer.status).toBe(200);
			};
			const context = await browser.browser.newContext({
				viewport: { width: 1280, height: 800 },
				extraHTTPHeaders: TAILNET,
			});
			watchRefused(context, refused);
			const page = await context.newPage();
			// the Mac's own list, with its one project said to be the reel's analysis
			await page.route("**/api/projects", (route) =>
				route.fulfill({
					json: {
						ok: true,
						projects: [
							{
								...(daemon.projects.get(doc.id).listSummary() as object),
								analysis: {
									url: REEL,
									video_id: CANDIDATE,
									reference_id: null,
									skill: null,
								},
							},
						],
					},
				}),
			);
			await page.goto(`${origin}/#/analysis/${doc.id}`);
			const rail = page.getByTestId("analysis-rail");
			await rail.getByTestId("analysis-videos").waitFor();
			await page.waitForLoadState("networkidle").catch(() => {});
			expect(await rail.getByTestId("analysis-memo").count()).toBe(0);

			await post("/api/discover/import", { url: REEL });
			await post(`${READ}/save`, { user_notes: "맥에서 쓴 메모" });
			await page.reload();
			const memo = rail.getByTestId("analysis-memo");
			await memo.getByText("맥에서 쓴 메모").waitFor();
			expect(await memo.getByRole("textbox").count()).toBe(0);
			expect(await memo.getByRole("button").count()).toBe(0);
			expect(refused).toEqual([]);
		} finally {
			await close();
		}
	},
	120_000,
);

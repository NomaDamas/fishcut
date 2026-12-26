// proof: heavy browser
// 영상 분석 (#2542): one prompt takes a link and everything said after it. A link makes the video's 분석 프로젝트 and goes on
// in its conversation with the 출처 beside it; the same link again opens it and says nothing twice; another site's link
// says so by the prompt and makes nothing; words alone are an ordinary conversation. The analysis is not one of the
// videos anywhere, a video leads back to it by its 출처, and its template starts the home's prompt.
import { expect } from "bun:test";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { analysisSetup, FACTS, REEL, unexpected } from "./analysis-scenario.ts";

const HOSTILE = '<img src=x onerror="document.title=1">\u202Egnp.exe';

browserTest(
	"영상 분석: a link becomes a conversation with its 출처 beside it, once; it is no video, and its videos lead back to it",
	async () => {
		const t = await analysisSetup({ width: 1280, height: 800 });
		const { page, daemon, opened, prompts } = t;
		try {
			// a video made with a template of that reel, which also refers to another video; one that only refers to a third
			await t.installTemplate("earlier-cut", FACTS);
			const made = await t.add("출처가 있는 영상");
			await t.applyTemplate(made, "earlier-cut");
			await t.addReference(made, { url: "https://youtu.be/AAAAAAAAAAA" });
			const other = await t.add("다른 출처의 영상");
			await t.addReference(other, {
				url: "https://www.youtube.com/shorts/BBBBBBBBBBB?si=tracking",
				title: HOSTILE,
			});
			const plain = await t.add("직접 만든 영상");
			const hash = () => page.evaluate(() => location.hash);
			const focused = (testId: string) =>
				page
					.getByTestId(testId)
					.evaluate((el) => el.contains(document.activeElement));

			// 1. before a link: the question, one prompt, no AI 작업실 column, and nothing analysed yet
			await page.goto(await daemon.launchUrl());
			await page.getByTestId("ai-permission-mode").waitFor();
			await page.getByTestId("nav-analysis").click();
			await page.getByTestId("analysis-page").waitFor();
			expect(await hash()).toBe("#/analysis");
			const view = page.getByTestId("ai-view");
			const rail = page.getByTestId("analysis-rail");
			await view.getByRole("heading", { name: "영상 분석" }).waitFor();
			await view
				.getByRole("heading", { name: "어떤 영상을 템플릿으로 만들까요?" })
				.waitFor();
			const field = view.getByRole("textbox", { name: "링크 또는 메시지" });
			// nothing is sent before the models are read: the button waits, and so does Enter
			const ready = () =>
				view.getByRole("combobox", { name: "모델" }).waitFor();
			await ready();
			expect(await page.getByRole("textbox").count()).toBe(1);
			expect(await page.getByTestId("ai-dock").count()).toBe(0);
			expect(await page.getByTestId("ai-dock-toggle").count()).toBe(0);
			// the home's prompt has the 권한 모드 with the same answers; here there is none, nor a place for its requests
			expect(await page.getByTestId("ai-permission-mode").count()).toBe(0);
			await rail.getByText("아직 없음").waitFor();
			const count = () => page.getByTestId("nav-videos").innerText();
			await until(async () => (await count()).includes("3"), "three videos");

			// 2. another site's link: said by the prompt, which keeps the words; nothing is made
			await field.fill("https://vimeo.com/123 이거 봐 줘");
			await field.press("Enter");
			const problem = view.getByRole("alert");
			await problem
				.getByText("지원하지 않는 링크입니다", { exact: false })
				.waitFor();
			expect(await field.inputValue()).toBe("https://vimeo.com/123 이거 봐 줘");
			expect(await field.getAttribute("aria-invalid")).toBe("true");
			expect(await field.getAttribute("aria-describedby")).toBe(
				await problem.getAttribute("id"),
			);
			expect([opened, prompts, await hash()]).toEqual([[], [], "#/analysis"]);
			// the sentence goes with the words it was about
			await field.fill("");
			await problem.waitFor({ state: "detached" });

			// 3. words alone: an ordinary conversation, here
			await field.fill("무엇을 할 수 있어?");
			await view.getByRole("button", { name: "전송", exact: true }).click();
			await view.getByRole("log").getByText("답 1").waitFor();
			expect(prompts).toEqual([
				{ id: "workspace", text: "무엇을 할 수 있어?", unattended: true },
			]);
			expect([opened, await hash()]).toEqual([[], "#/analysis"]);
			await page.getByTestId("analysis-new").click();
			await view
				.getByRole("heading", { name: "어떤 영상을 템플릿으로 만들까요?" })
				.waitFor();

			// 4. a link: its analysis, the words as the first of its conversation, and the 출처 beside it
			await ready();
			await field.fill(`${REEL}?igsh=tracking`);
			await view.getByRole("button", { name: "분석 시작" }).click();
			await page.waitForURL(/#\/analysis\/.+/);
			const analysisHash = await hash();
			const id = analysisHash.split("/")[2] as string;
			await view.getByRole("log").getByText("답 2").waitFor();
			expect(opened).toEqual([REEL]);
			expect(prompts[1]).toEqual({ id, text: `${REEL}?igsh=tracking` });
			expect(await rail.getAttribute("data-analysis")).toBe(id);
			const original = rail.getByTestId("analysis-source-link");
			expect(await original.getAttribute("href")).toBe(REEL);
			expect(await original.getAttribute("target")).toBe("_blank");
			expect(await original.getAttribute("rel")).toBe("noopener noreferrer");
			await rail
				.getByTestId("analysis-template")
				.getByText("아직 없음")
				.waitFor();
			expect(
				await rail
					.getByTestId("analysis-videos")
					.locator("button[data-project-id]")
					.evaluateAll((els) =>
						els.map((el) => el.getAttribute("data-project-id")),
					),
			).toEqual([made]);
			// the video is not downloaded yet: its link stands for its name, and its picture's place stays empty
			const sourceName = rail.getByTestId("analysis-source-name");
			expect(await sourceName.innerText()).toBe(
				"instagram.com/reel/SYNTHETIC01",
			);
			expect(await rail.getByTestId("analysis-picture").count()).toBe(0);
			// once it is, the rail has its title, channel, picture and length without a reload
			await t.addReference(id, FACTS);
			await sourceName.getByText("예시 릴스").waitFor();
			await rail.getByText("@example_channel").waitFor();
			await rail.getByText("3초").waitFor();
			expect(await rail.getByTestId("analysis-picture").count()).toBe(1);

			// 5. what is said next goes to the same conversation, from the same prompt
			await until(() => focused("ai-view"), "the prompt to keep the focus");
			await page.keyboard.type("마무리를 짧게");
			await page.keyboard.press("Enter");
			await view.getByRole("log").getByText("답 3").waitFor();
			expect(prompts[2]).toEqual({ id, text: "마무리를 짧게" });

			// 6. the same link again: the same analysis, and nothing is sent twice; new words beside it are
			await page.getByTestId("analysis-new").click();
			await rail.locator(`a[data-analysis="${id}"]`).waitFor();
			await ready();
			await field.fill(REEL);
			await field.press("Enter");
			await page.waitForURL(`**/${analysisHash}`);
			await view.getByRole("log").getByText("답 3").waitFor();
			expect([opened.length, prompts.length]).toEqual([2, 3]);
			await page.getByTestId("analysis-new").click();
			await ready();
			await field.fill(`${REEL} 자막만 다시`);
			await field.press("Enter");
			await view.getByRole("log").getByText("답 4").waitFor();
			expect(prompts[3]).toEqual({ id, text: `${REEL} 자막만 다시` });
			expect(
				((await daemon.json("/api/projects")) as { projects: unknown[] })
					.projects,
			).toHaveLength(4);

			// 7. it is not one of the videos: the count, 이어서 만들기, 모든 영상, the 찾기 창 and the dock's list
			expect(await count()).toContain("3");
			const ids = (selector: string, name: string) =>
				page
					.locator(selector)
					.evaluateAll((els, at) => els.map((el) => el.getAttribute(at)), name);
			await page.getByTestId("nav-home").click();
			await page.getByTestId("continue-row").waitFor();
			const recent = await ids(
				'[data-testid="continue-row"] button[data-project-id]',
				"data-project-id",
			);
			expect(recent.toSorted()).toEqual([made, other, plain].toSorted());
			await page.keyboard.press("Control+KeyK");
			await page.getByTestId("find-window").waitFor();
			expect(await page.getByTestId("find-view-analysis").count()).toBe(1);
			expect(await page.getByTestId(`find-project-${made}`).count()).toBe(1);
			expect(await page.getByTestId(`find-project-${id}`).count()).toBe(0);
			await page.keyboard.press("Escape");
			await page.getByTestId("nav-videos").click();
			await page.getByTestId("ai-dock").waitFor();
			const cards = await ids(
				".mac-page button[data-project-id]",
				"data-project-id",
			);
			expect(cards.toSorted()).toEqual([made, other, plain].toSorted());
			expect(
				await page
					.getByTestId("ai-dock")
					.getByRole("combobox", { name: "영상", exact: true })
					.locator(`option[value="${id}"]`)
					.count(),
			).toBe(0);

			// 8. a card says where the video comes from: its analysis here, else the original; another's words stay text
			const lines = page.getByTestId("project-source");
			expect(await lines.count()).toBe(2);
			const back = page.locator(
				'[data-testid="project-source"][data-to="analysis"]',
			);
			expect(await back.innerText()).toBe("출처 @example_channel 외 1");
			const away = page.locator(
				'[data-testid="project-source"][data-to="original"]',
			);
			expect(await away.getAttribute("href")).toBe(
				"https://www.youtube.com/shorts/BBBBBBBBBBB",
			);
			expect(await away.getAttribute("rel")).toBe("noopener noreferrer");
			expect(await away.innerText()).toContain("<img src=x");
			expect(await away.innerText()).not.toContain("\u202E");
			expect(await page.locator('img[src="x"]').count()).toBe(0);
			await back.focus();
			await page.keyboard.press("Enter");
			await page.waitForURL(`**/${analysisHash}`);
			await view.getByRole("log").getByText("답 4").waitFor();

			// 9. the 프로젝트 정보 of that video has the same way back
			await page.goto(`${daemon.url}/#/assistant/${made}`);
			const dock = page.getByTestId("ai-dock");
			await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
			await page.getByRole("button", { name: "프로젝트 정보" }).click();
			const facts = dock.getByTestId("project-sources");
			await facts.getByText("템플릿의 원본", { exact: false }).waitFor();
			await facts.getByRole("button", { name: "분석 대화 열기" }).click();
			await page.waitForURL(`**/${analysisHash}`);

			// 10. a template made from it is installed: its name, and a new video that starts in the home's prompt with it
			await t.installTemplate("made-cut", FACTS);
			const template = rail.getByTestId("analysis-template");
			await template.getByRole("button", { name: "@made-cut" }).waitFor();
			await template.getByTestId("analysis-use-template").click();
			await page.getByTestId("ai-hero").waitFor();
			expect(await hash()).toBe("#/");
			const start = page
				.getByTestId("ai-hero")
				.getByRole("textbox", { name: "프롬프트" });
			expect(await start.inputValue()).toBe("@made-cut ");
			await until(() => focused("ai-hero"), "the start prompt's focus");
			expect(prompts).toHaveLength(4);
			// removed since: the record stays on the analysis, the button does not
			await t.removeTemplate("made-cut");
			await page.evaluate((to) => {
				location.hash = to;
			}, analysisHash);
			await template.getByText("설치되어 있지 않음").waitFor();
			expect(await page.getByTestId("analysis-use-template").count()).toBe(0);
			await page.getByTestId("analysis-new").click();
			await rail
				.locator(`a[data-analysis="${id}"]`)
				.getByText("템플릿 없음, 영상 1개")
				.waitFor();

			// 11. an analysis made outside this window (`create --analysis`) is opened, not started: the link waits unsent
			const elsewhere = "https://www.youtube.com/watch?v=CCCCCCCCCCC";
			const { project } = (await t.post("/api/projects", {
				analysis: { url: elsewhere },
			})) as { project: { id: string } };
			await ready();
			await field.fill("https://youtu.be/CCCCCCCCCCC");
			await field.press("Enter");
			await page.waitForURL(`**/#/analysis/${project.id}`);
			await until(
				async () =>
					(await field.inputValue()) === "https://youtu.be/CCCCCCCCCCC",
				"the link in the analysis's own prompt",
			);
			expect(prompts).toHaveLength(4);

			// 12. an address of an analysis that is gone says so and leads to a new one
			await page.goto(`${daemon.url}/#/analysis/gone`);
			await page
				.getByTestId("analysis-state")
				.getByText("분석을 찾을 수 없습니다.")
				.waitFor();
			await page.getByTestId("analysis-new").click();
			await field.waitFor();
			expect(await hash()).toBe("#/analysis");

			// 13. while the list is read, an analysis's address has the shapes of its conversation and of the rail, not words
			// about waiting; then the conversation takes their place
			let answer!: () => void;
			const held = new Promise<void>((resolve) => {
				answer = resolve;
			});
			await page.route(/\/api\/projects$/, async (route) => {
				await held;
				await route.continue();
			});
			await page.evaluate((to) => {
				location.hash = to;
			}, analysisHash);
			await page.reload();
			const card = page.getByTestId("analysis-card");
			await until(
				async () => (await card.getByTestId("skeleton").count()) === 2,
				"the shapes of the conversation and the rail",
			);
			expect(await page.getByTestId("analysis-state").count()).toBe(0);
			answer();
			await view.getByRole("log").getByText("답 4").waitFor();
			await until(
				async () => (await card.getByTestId("skeleton").count()) === 0,
				"no shape left",
			);
			await page.unrouteAll({ behavior: "wait" });
			expect(unexpected(t.browser.errors)).toEqual([]);
		} finally {
			await t.close();
		}
	},
	120_000,
);

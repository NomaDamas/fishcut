// proof: heavy browser
// The 구성 제안 on the screen (#2542): the daemon's own Pi with a fake model proposes, the steps stand at the end of the
// conversation, and only the button makes the template. Nothing here is a canned state: the proposal, the refusals, the
// installed skill and the 옆줄 are the daemon's.
import { expect } from "bun:test";
import {
	BREAKDOWN,
	JUDGEMENT,
} from "../../../packages/core/test/synthetic-analysis-record.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { ModelAnswer } from "../../../scripts/proof/e2e/fake-model.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { analysisSetup, FACTS, REEL, unexpected } from "./analysis-scenario.ts";

browserTest(
	"구성 제안: the steps wait for 「템플릿 만들기」, which installs the template once and puts it in the 옆줄",
	async () => {
		const answers: (ModelAnswer | Promise<ModelAnswer>)[] = [
			"영상을 받겠습니다",
		];
		const t = await analysisSetup(
			{ width: 1280, height: 800 },
			() => answers.shift() ?? "네",
		);
		const { page, daemon } = t;
		try {
			await page.goto(await daemon.launchUrl());
			await page.getByTestId("nav-analysis").click();
			const view = page.getByTestId("ai-view");
			const rail = page.getByTestId("analysis-rail");
			const card = view.getByTestId("template-proposal");
			const make = card.getByRole("button", { name: "템플릿 만들기" });
			const field = view.getByRole("textbox", { name: "링크 또는 메시지" });
			const say = async (text: string) => {
				await until(
					async () => (await field.getAttribute("readonly")) === null,
					"the prompt takes words",
				);
				await field.fill(text);
				const send = view.getByRole("button", { name: /^(전송|분석 시작)$/ });
				await until(() => send.isEnabled(), "the prompt can be sent");
				await field.press("Enter");
			};
			await view.getByRole("combobox", { name: "모델" }).waitFor();
			await say(REEL);
			await view.getByText("영상을 받겠습니다").waitFor();
			const id = await page.evaluate(
				() => location.hash.split("/").at(-1) ?? "",
			);
			const reference = await t.addReference(id, FACTS);
			// the sheet of a cut is what the agent looks at, its first frame is what the person sees; cut 5 has none
			await t.analyse(id, reference, BREAKDOWN, [
				"shot_002.jpg",
				"shot_002_first.jpg",
				"shot_005.jpg",
			]);

			// 0. the 살펴본 컷 stand under the words they came after, by their own number
			answers.push(
				{
					name: "reference_look",
					args: {
						reference_id: reference,
						images: ["shots/shot_002.jpg", "shots/shot_005.jpg"],
					},
				},
				"두 컷을 봤습니다",
			);
			await say("컷을 살펴봐 줘");
			await view.getByText("두 컷을 봤습니다").waitFor();
			const cuts = view.getByRole("list", { name: "살펴본 컷" });
			const drawn = cuts.getByRole("img", { name: "컷 2", exact: true });
			await until(
				() =>
					drawn.evaluate(
						(node) => node instanceof HTMLImageElement && node.naturalWidth > 0,
					),
				"the picture of cut 2",
			);
			await cuts.getByRole("img", { name: "컷 5, 그림 없음" }).waitFor();
			expect(await cuts.getByRole("listitem").allInnerTexts()).toEqual([
				"실사",
				"실사",
			]);

			// an attachment would reach Pi as a name only and has no place in an analysis; a skill named with @ does reach it
			expect(await view.getByLabel("사진 또는 영상 첨부").count()).toBe(0);
			expect(await view.getByRole("button", { name: /스킬/ }).count()).toBe(1);

			// 1. while the agent is still speaking the steps are there and the button waits
			const propose = (name: string): ModelAnswer => ({
				name: "template_propose",
				args: {
					reference_id: reference,
					frame: "fullscreen",
					name,
					judgement: JUDGEMENT,
					cuts: [
						[1, 1],
						[2, 4],
						[5, 6],
					],
				},
			});
			const spoken = Promise.withResolvers<ModelAnswer>();
			answers.push(propose("question-twist"), spoken.promise);
			await say("구성을 제안해 줘");
			await card.waitFor();
			expect(await card.getByRole("listitem").allInnerTexts()).toEqual(
				[
					["0.0-5.0초", 0],
					["5.0-20.0초", 1],
					["20.0-30.0초", 2],
				].map(([time, i]) => {
					const step = JUDGEMENT.structure[Number(i)];
					return expect.stringMatching(
						new RegExp(`^${time}\\s+${step?.label}\\s+${step?.rule}$`),
					);
				}) as string[],
			);
			expect(await make.isDisabled()).toBe(true);
			// every other text it installs stands between the steps and the button, with nothing to open
			expect(await card.locator("dl > div").allInnerTexts()).toEqual(
				[
					["이름", JUDGEMENT.label],
					["소개", JUDGEMENT.summary, JUDGEMENT.card_summary],
					["말투", ...JUDGEMENT.tone],
					["자료", "근거 문장: 직접 만든 화면 녹화"],
					["화면 틀", "전체 화면, 한국어"],
					["출처", FACTS.title, FACTS.channel, REEL],
				].map((texts) => texts.join("\n")),
			);
			// words written meanwhile go to the running answer, as in every other conversation
			answers.push("짧게 하겠습니다");
			await field.fill("더 짧게");
			await view.getByTestId("ai-steer-send").click();
			await until(
				async () => (await field.inputValue()) === "",
				"the running answer took the words",
			);
			spoken.resolve("이 구성으로 만들까요?");
			await view.getByText("짧게 하겠습니다").waitFor();
			expect(await view.getByText("더 짧게", { exact: true }).count()).toBe(1);
			await until(() => make.isEnabled(), "the button once the turn is over");
			const template = rail.getByTestId("analysis-template");
			await template.getByText("아직 없음").waitFor();

			// 2. the analysis changed under the proposal: the reason is said and nothing is made
			await t.analyse(id, reference, {
				...BREAKDOWN,
				shots: BREAKDOWN.shots.slice(0, 5),
			});
			await make.click();
			await card
				.getByRole("alert")
				.getByText("제안한 뒤 분석 기록이 바뀌었습니다", { exact: false })
				.waitFor();
			expect(await template.getByText("아직 없음").count()).toBe(1);
			await t.analyse(id, reference, BREAKDOWN);

			// 3. the page read again shows the same proposal; the button makes it, and the 옆줄 has the template
			await page.reload();
			await card.waitFor();
			await until(() => make.isEnabled(), "the button after a reload");
			await make.focus();
			await page.keyboard.press("Enter");
			await card.getByRole("status").getByText("템플릿 만듦").waitFor();
			expect(await make.count()).toBe(0);
			// the button is gone, and the keyboard is still at the steps
			expect(
				await card.evaluate((node) => node === document.activeElement),
			).toBe(true);
			expect(await card.getByRole("listitem").count()).toBe(3);
			// the name comes from the template the press installed: the window reads the templates again by itself
			await template.getByText(JUDGEMENT.label).waitFor();
			await template.getByText("@question-twist").waitFor();
			await template.getByTestId("analysis-use-template").waitFor();

			await page.reload();
			await card.getByText("템플릿 만듦").waitFor();
			expect(await make.count()).toBe(0);

			// 4. a later proposal stands in the place of the made one
			answers.push(propose("second-look"), "이름을 바꿨습니다");
			await say("다른 이름으로 다시");
			await card.getByText("@second-look").waitFor();
			await until(() => make.isEnabled(), "the button of the new proposal");
			expect(await card.count()).toBe(1);
			await template.getByText("@question-twist").waitFor();

			// 5. the same project opened as a video: its conversation goes on there, still with nothing to attach to it
			await page.goto(`${daemon.url}/#/p/${id}`);
			const dock = page.getByTestId("ai-dock");
			await dock.getByTestId("template-proposal").waitFor();
			await dock.getByText("이름을 바꿨습니다").waitFor();
			expect(await dock.getByLabel("사진 또는 영상 첨부").count()).toBe(0);
			// the picture cut 5 does not have and the refused press of step 2 are the failures the page may have met
			expect(
				unexpected(t.browser.errors).filter(
					(error) => !/\b404\b.*\/cuts\/5$|\b409\b/.test(error),
				),
			).toEqual([]);
		} finally {
			await t.close();
		}
	},
	120_000,
);

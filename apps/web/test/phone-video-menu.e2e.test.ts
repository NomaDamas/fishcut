// proof: heavy browser
// What a phone on the Tailscale address does with a whole video (#2714): its name, 완료 and the lists, from the ⋯ menu of its
// page. Pi is faked, the daemon and its lists are real: every step is read back from the daemon, and no request of the page
// is refused.
import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { fakePi } from "./fake-pi.ts";
import {
	PHONE,
	remoteSetup,
	standInKeyboard,
	TAILNET,
	watchRefused,
} from "./remote-setup.ts";

browserTest(
	"a phone renames a video, moves it to 완료 and back, and takes it out of the lists",
	async () => {
		const pi = fakePi();
		const refused: string[] = [];
		let close = async () => {};
		try {
			const setup = await remoteSetup({
				videos: ["가을 산책", "겨울 바다", "봄 언덕"],
			});
			close = setup.close;
			const [walk, sea, hill] = setup.videos.map((doc) => doc.id);
			if (!walk || !sea || !hill) throw new Error("three videos");
			const { projects, projectDone } = setup.daemon;
			const project = (id: string) => projects.list().find((p) => p.id === id);
			const doneOf = (id: string) => projectDone.of(project(id)?.dir ?? "");

			const context = await setup.browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
			});
			watchRefused(context, refused);
			const keyboard = await standInKeyboard(context);
			const phone = await context.newPage();
			phone.setDefaultTimeout(15_000);
			await phone.goto(`${setup.origin}/`);
			const home = phone.getByTestId("phone-home");
			const page = phone.getByTestId("mobile-project");
			const row = (id: string) =>
				home.locator(`button[data-project-id="${id}"]`);
			const notice = phone.getByTestId("phone-notice");
			const press = (name: string) =>
				phone.getByRole("button", { name, exact: true }).tap();
			const menu = async (name: string) => {
				await press("AI 작업실 메뉴");
				await press(name);
			};

			// the name: the field has it already and what is typed takes its place, an empty one cannot be saved, and the page
			// and the daemon have the new one
			await row(walk).tap();
			await page.getByRole("heading", { name: "가을 산책" }).waitFor();
			await menu("이름 바꾸기");
			const field = phone.getByRole("textbox", { name: "영상 이름" });
			expect(await field.inputValue()).toBe("가을 산책");
			expect(await field.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			await phone.keyboard.press("Escape");
			await field.waitFor({ state: "detached" });
			await menu("이름 바꾸기");
			await phone.keyboard.type(" ");
			expect(await field.inputValue()).toBe(" ");
			expect(
				await phone.getByRole("button", { name: "저장" }).isEnabled(),
			).toBe(false);
			// the keyboard covers the foot of the window: the sheet with the field and its button stands on it
			const sheetFoot = async () => {
				const sheet = phone
					.getByTestId("phone-rename")
					.locator("> div")
					.first();
				const box = await sheet.boundingBox();
				return box ? Math.round(box.y + box.height) : undefined;
			};
			const { height } = PHONE.viewport;
			await until(async () => (await sheetFoot()) === height, "the sheet up");
			await keyboard(phone, 336);
			await until(
				async () => (await sheetFoot()) === height - 336,
				"the sheet on the keyboard",
			);
			await field.fill("가을 숲길");
			await keyboard(phone, 0);
			await until(
				async () => (await sheetFoot()) === height,
				"the sheet at the foot of the window again",
			);
			await press("저장");
			await notice.getByText("이름을 바꿨습니다").waitFor();
			await page.getByRole("heading", { name: "가을 숲길" }).waitFor();
			expect(project(walk)?.doc.name).toBe("가을 숲길");
			// it stands over the prompt, not on it
			const foot = await page
				.getByRole("textbox", { name: "프롬프트" })
				.boundingBox();
			const said = await notice.boundingBox();
			expect((said?.y ?? Number.NaN) + (said?.height ?? 0)).toBeLessThanOrEqual(
				foot?.y ?? 0,
			);

			// over the full screen nobody would see what was done: the menu there has none of the three
			await phone.getByTestId("preview-fullscreen").tap();
			await phone.getByTestId("platform-comment").tap();
			const over = phone.getByTestId("platform-ai");
			await over.getByRole("button", { name: "AI 작업실 메뉴" }).tap();
			const above = phone.getByRole("dialog");
			await above.getByRole("button", { name: "프로젝트 정보" }).waitFor();
			for (const name of ["이름 바꾸기", "완료로 옮기기", "목록에서 빼기"])
				expect(await above.getByRole("button", { name }).count(), name).toBe(0);
			await above.getByRole("button", { name: "닫기" }).tap();
			await press("AI 작업실 접기");
			await phone.getByTestId("platform-close").tap();

			// 완료 asks nothing; taking it back leaves no value of the person's behind
			await menu("완료로 옮기기");
			await notice.getByText("완료로 옮겼습니다").waitFor();
			expect(doneOf(walk)).toMatchObject({ done: true, override: "done" });
			await press("되돌리기");
			await notice.getByText("진행 중으로 되돌렸습니다").waitFor();
			expect(doneOf(walk)).toMatchObject({ done: false, override: null });

			// the way to where it went, and the way back from there
			await menu("완료로 옮기기");
			await press("완료 보기");
			const wall = phone.getByTestId("projects-page");
			await wall.getByRole("tab", { name: "완료 1" }).waitFor();
			expect(
				await wall.getByTestId("videos-tab-done").getAttribute("aria-selected"),
			).toBe("true");
			await wall.locator(`button[data-project-id="${walk}"]`).tap();
			await menu("진행 중으로 되돌리기");
			await notice.getByText("진행 중으로 되돌렸습니다").waitFor();
			expect(doneOf(walk)).toMatchObject({ done: false, override: "active" });
			// a value the person had set is what taking the move back restores
			await menu("완료로 옮기기");
			await press("되돌리기");
			await until(
				async () => doneOf(walk).override === "active",
				"the value there was is back",
			);

			// back the way the person came: the wall, the page 완료 보기 was pressed on, the home
			await page.getByRole("button", { name: "뒤로" }).tap();
			await wall.getByRole("button", { name: "뒤로" }).tap();
			await page.getByRole("button", { name: "뒤로" }).tap();

			// out of the lists: it asks, it waits for Pi, and then there is no page of the video to go back to
			await row(sea).tap();
			await page.getByRole("heading", { name: "겨울 바다" }).waitFor();
			await page
				.getByRole("textbox", { name: "프롬프트" })
				.fill("보내지 않은 말");
			await page.getByRole("button", { name: "전송", exact: true }).tap();
			await page.getByRole("button", { name: "중지" }).waitFor();
			await menu("목록에서 빼기");
			const ask = phone.getByTestId("phone-remove");
			const remove = ask.getByRole("button", { name: "목록에서 빼기" });
			await ask.getByText("Pi가 이 영상에서 작업 중입니다.").waitFor();
			expect(await remove.isEnabled()).toBe(false);
			pi.finish(sea, "다듬었습니다.");
			await until(() => remove.isEnabled(), "Pi is done");
			const { dir } = project(sea) ?? { dir: "" };
			await remove.tap();
			await home.waitFor();
			await notice.getByText("목록에서 뺐습니다").waitFor();
			expect(project(sea)).toBeUndefined();
			expect(existsSync(join(dir, "document.json"))).toBe(true);
			await until(async () => (await row(sea).count()) === 0, "it is gone");
			expect(await row(walk).count()).toBe(1);
			expect(await phone.evaluate(() => history.state?.fishcutPhone ?? 0)).toBe(
				0,
			);

			// the answer comes when the person has gone on to another video: it is said there, and the page stays
			const gone = notice.getByText("목록에서 뺐습니다");
			await gone.waitFor({ state: "detached" });
			const answer = Promise.withResolvers<void>();
			await phone.route("**/api/projects/*/close", async (route) => {
				await answer.promise;
				await route.continue();
			});
			await row(hill).tap();
			await page.getByRole("heading", { name: "봄 언덕" }).waitFor();
			await menu("목록에서 빼기");
			await remove.tap();
			await until(
				async () =>
					!(await ask.getByRole("button", { name: "취소" }).isEnabled()),
				"it is on its way to the Mac",
			);
			await ask.getByRole("button", { name: "닫기" }).tap();
			await page.getByRole("button", { name: "뒤로" }).tap();
			await row(walk).tap();
			const other = page.getByRole("heading", { name: "가을 숲길" });
			await other.waitFor();
			answer.resolve();
			await gone.waitFor();
			expect(project(hill)).toBeUndefined();
			expect(await other.count()).toBe(1);
			expect(refused).toEqual([]);
		} finally {
			pi.restore();
			await close();
		}
	},
	90_000,
);

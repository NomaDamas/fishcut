// proof: heavy browser
// The photos and videos of a phone's prompt (#2718), against a real daemon with a faked Pi: they wait beside the words
// without a request of any kind, go before the words into the video that was chosen last or to the daemon for a new one,
// and come back with them when one cannot be read or the person stops it. While they go, only the next prompt waits: what
// another new video says is there to read. A project taking them is in phone-home.e2e.test.ts, with the real Pi.
import { expect } from "bun:test";
import { splitRequest } from "@fishcut/core/agent";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { fakePi } from "./fake-pi.ts";
import { PHONE, remoteSetup, TAILNET, watchRefused } from "./remote-setup.ts";

const VIDEO = "조용한 영상";
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbY98AAAAASUVORK5CYII=",
	"base64",
);
const picture = (name: string, buffer = PNG) => ({
	name,
	mimeType: "image/png",
	buffer,
});

browserTest(
	"photos wait beside a phone's words, go before them, and come back with them when they do not arrive",
	async () => {
		const pi = fakePi();
		const refused: string[] = [];
		let close = async () => {};
		try {
			const setup = await remoteSetup({ videos: [VIDEO] });
			close = setup.close;
			const { origin, daemon, browser } = setup;
			const [video] = setup.videos;
			if (!video) throw new Error("no video");
			const context = await browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
			});
			watchRefused(context, refused);
			const phone = await context.newPage();
			phone.setDefaultTimeout(10_000);
			const posts: string[] = [];
			phone.on("request", (r) => {
				if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
			});
			await phone.goto(`${origin}/`);
			const home = phone.getByTestId("phone-home");
			const field = phone.getByRole("textbox", { name: "프롬프트" });
			const send = phone.getByRole("button", { name: "전송", exact: true });
			const rows = phone.getByRole("list", { name: "함께 보낼 사진과 영상" });
			const sent = phone.getByRole("list", { name: "보낸 사진과 영상" });
			const alert = phone.getByRole("alert");
			const add = async (...files: ReturnType<typeof picture>[]) => {
				await phone.getByRole("button", { name: "더 넣기" }).tap();
				await phone.getByLabel("사진 또는 영상 첨부").setInputFiles(files);
				await phone.getByTestId("phone-add").waitFor({ state: "detached" });
			};
			const names = () => rows.getByRole("listitem").allInnerTexts();
			const focused = () =>
				phone.evaluate(() =>
					document.activeElement?.getAttribute("aria-label"),
				);

			// two at once: they are the phone's own, and either can be taken out
			await home.getByRole("list", { name: "추천 요청" }).waitFor();
			await add(picture("창가 1.png"), picture("창가 2.png"));
			expect(await names()).toEqual(["창가 1.png", "창가 2.png"]);
			expect(await home.getByRole("list", { name: "추천 요청" }).count()).toBe(
				0,
			);
			expect(await send.isDisabled()).toBe(true);
			// the button goes with its line, and the focus on to what is beside it
			await rows.getByRole("button", { name: "창가 1.png 빼기" }).tap();
			expect(await focused()).toBe("창가 2.png 빼기");
			await rows.getByRole("button", { name: "창가 2.png 빼기" }).tap();
			await rows.waitFor({ state: "detached" });
			expect(await focused()).toBe("더 넣기");
			await add(picture("창가 1.png"));
			expect(await names()).toEqual(["창가 1.png"]);
			expect(posts).toEqual([]);

			// another video is chosen for them: they go into it, and its conversation shows the picture
			await phone.getByTestId("phone-target").tap();
			await phone
				.getByTestId("phone-targets")
				.getByRole("button", { name: VIDEO })
				.tap();
			expect(await names()).toEqual(["창가 1.png"]);
			await field.fill("이 사진을 첫 장면으로");
			await send.tap();
			await phone.getByTestId("mobile-project").waitFor();
			await sent.getByRole("img", { name: "창가 1.png" }).waitFor();
			await until(async () => pi.prompts.length === 1, "the words");
			const [first] = pi.prompts;
			expect(first?.project).toBe(video.id);
			const into = splitRequest(first?.text ?? "");
			expect(into.text).toBe("이 사진을 첫 장면으로");
			expect(into.files.map((file) => file.name)).toEqual(["창가 1.png"]);
			// the project's file names have no spaces: the request finds its asset by the ID
			expect(
				daemon.projects
					.get(video.id)
					.doc.assets.filter((asset) => asset.id === into.files[0]?.asset_id)
					.map((asset) => [asset.name, asset.kind]),
			).toEqual([["창가_1.png", "image"]]);
			pi.finish(video.id, "첫 장면을 바꿨습니다.");
			await phone.getByText("첫 장면을 바꿨습니다.").waitFor();
			await phone.getByTestId("back-to-projects").tap();
			await home.waitFor();
			expect(await rows.count()).toBe(0);
			expect(await field.inputValue()).toBe("");

			// a new video, with a file that is no picture: the words and both files are back, and Pi was not asked
			await add(picture("문.png"), picture("깨진 사진.png", Buffer.from("x")));
			await field.fill("이 문으로 시작해 줘");
			await send.tap();
			const begun = phone.getByTestId("phone-new-video");
			await begun.waitFor();
			await alert
				.getByText("깨진 사진.png: 사진이나 영상으로 읽을 수 없는 파일입니다.")
				.waitFor();
			expect(await names()).toEqual(["문.png", "깨진 사진.png"]);
			expect(await field.inputValue()).toBe("이 문으로 시작해 줘");
			expect(pi.prompts).toHaveLength(1);
			await rows.getByRole("button", { name: "깨진 사진.png 빼기" }).tap();
			await alert.waitFor({ state: "detached" });
			const uploads = () =>
				posts.filter((path) => path.endsWith("/workspace/attachments")).length;
			expect(uploads()).toBe(2);
			await send.tap();
			await sent.getByRole("img", { name: "문.png" }).waitFor();
			await until(async () => pi.prompts.length === 2, "the words again");
			expect(splitRequest(pi.prompts[1]?.text ?? "")).toMatchObject({
				text: "이 문으로 시작해 줘",
				files: [{ name: "문.png" }],
			});
			// the one that had arrived was not sent again
			expect(uploads()).toBe(2);
			pi.finish(
				"fishcut:workspace",
				"어떤 문인가요?",
				pi.prompts[1]?.conversation,
			);
			await begun.getByText("어떤 문인가요?").waitFor();

			// another new video, planned after it
			await phone.getByTestId("back-to-projects").tap();
			await home.waitFor();
			await field.fill("비 오는 날 영상");
			await send.tap();
			await until(async () => pi.prompts.length === 3, "the other new video");
			pi.finish(
				"fishcut:workspace",
				"창문부터 보일까요?",
				pi.prompts[2]?.conversation,
			);
			await begun.getByText("창문부터 보일까요?").waitFor();
			await phone.getByTestId("back-to-projects").tap();
			const row = (words: string) =>
				home.locator("button[data-conversation-id]").filter({ hasText: words });
			await row("이 문으로 시작해 줘").tap();
			await begun.getByText("어떤 문인가요?").waitFor();

			// a file that takes long says so here and on the home, and can be stopped
			await phone.route("**/workspace/attachments?*", () => {});
			await add(picture("긴 사진.png"), picture("다음 사진.png"));
			await field.fill("이 사진도");
			await send.tap();
			await begun.getByRole("status").getByText("첨부 보내는 중 1/2").waitFor();
			await sent.last().getByRole("img", { name: "긴 사진.png" }).waitFor();
			await phone.getByTestId("back-to-projects").tap();
			const long = row("이 문으로 시작해 줘");
			await long.getByText("첨부 보내는 중 1/2").waitFor();
			// meanwhile the other one can be read; only its next words wait, and both prompts say for what
			const sending = phone.getByRole("button", { name: "전송 중" });
			await home
				.getByRole("status")
				.getByText("앞의 새 영상에 첨부를 보내는 중입니다.")
				.waitFor();
			expect(await sending.count()).toBe(0);
			await row("비 오는 날 영상").tap();
			await begun.getByText("창문부터 보일까요?").waitFor();
			await begun
				.getByRole("status")
				.getByText("다른 새 영상에 첨부를 보내는 중입니다.")
				.waitFor();
			await field.fill("네, 창문부터");
			expect(await send.isDisabled()).toBe(true);
			expect(await sending.count()).toBe(0);
			await phone.getByTestId("back-to-projects").tap();
			await long.tap();
			await begun.getByText("어떤 문인가요?").waitFor();
			await begun.getByRole("button", { name: "중지" }).tap();
			await until(
				async () => (await field.inputValue()) === "이 사진도",
				"the words back",
			);
			expect(await names()).toEqual(["긴 사진.png", "다음 사진.png"]);
			expect(await alert.count()).toBe(0);
			expect(pi.prompts).toHaveLength(3);
			// the other one is free again, with the words that waited in it
			await phone.getByTestId("back-to-projects").tap();
			await row("비 오는 날 영상").tap();
			await until(
				async () => (await field.inputValue()) === "네, 창문부터",
				"the words that waited",
			);
			await send.tap();
			await until(async () => pi.prompts.length === 4, "those words");
			expect(refused).toEqual([]);
		} finally {
			await close();
			pi.restore();
		}
	},
	60_000,
);

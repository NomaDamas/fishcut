// 시연 한 회차를 찍는다. 쓰는 법: node film.mjs <회차 폴더> "<부탁 문장>"
import fs from "node:fs";
import { docState, layout, openEditor, Recorder, sleep } from "./lib.mjs";

const [, , out, prompt] = process.argv;
fs.mkdirSync(out); // 있는 폴더면 여기서 멈춘다. 찍어 둔 회차를 지우거나 덮어쓰지 않는다
const { browser, page, clips, timeline, at } = await openEditor(layout.window);
const dock = page.getByTestId("ai-dock").first();
const box = dock.locator("textarea").first();

/** 에이전트가 멈춘 상태가 1초 넘게 이어지면 끝난 것으로 본다. */
async function idle(limit) {
	const began = Date.now();
	for (let calm = 0; Date.now() - began < limit; await sleep(250)) {
		calm = (await dock
			.getByRole("button", { name: /멈춤|중지|취소|멈추/ })
			.count())
			? 0
			: calm + 1;
		if (calm > 4) return true;
	}
	return false;
}

await page.mouse.move(...layout.start);
const r = new Recorder(page, out, layout.start);
await r.start();
await sleep(350);

// 1. 부탁한다
await r.clickOn(box, 520);
r.mark("focus");
await r.move(r.pos.x, r.pos.y - 110, 260); // 커서가 입력한 글자를 가리지 않게 비킨다
await r.type(prompt);
r.mark("typed");
await sleep(260);
await page.keyboard.press("Enter");
r.mark("sent");
await r.move(...layout.after_send, 700);

// 2. 에이전트가 편집한다
const sent = Date.now();
const seen = {};
while (Date.now() - sent < 75_000) {
	for (const [kind, label] of [
		["text", "captions"],
		["image", "photos"],
	])
		if (!seen[label] && (await clips(kind).count())) {
			seen[label] = true;
			r.mark(label);
		}
	if (seen.captions && seen.photos && (await idle(1500))) break;
	await sleep(150);
}
r.mark("done");
await sleep(900);

// 3. 사람이 자막을 위로 옮긴다
await r.click(at(6.4), timeline.y + layout.ruler_row, 520);
await sleep(200);
const canvas = await page.getByTestId("preview-canvas").boundingBox();
const x = canvas.x + canvas.width / 2;
r.mark("hand");
await r.click(x, canvas.y + canvas.height * 0.7083, 520);
await sleep(320);
await r.down();
await r.move(x + 1, canvas.y + canvas.height * 0.4375, 900);
await sleep(160);
await r.up();
r.mark("dropped", await docState());
await sleep(900);
await r.click(at(6.4), timeline.y + layout.empty_row, 520); // 조각의 선택을 푼다
await sleep(500);

// 4. 두 사람의 편집을 같은 키로 취소하고 다시 실행한다
for (const [name, keys] of [
	["undo", "Meta+z"],
	["redo", "Meta+Shift+z"],
]) {
	for (let i = 1; i <= 3; i++) {
		await page.keyboard.press(keys);
		r.mark(`${name}${i}`);
		await sleep(480);
		r.mark(`${name}${i}-state`, await docState());
		await sleep(name === "undo" ? 200 : 60);
	}
	await sleep(250);
}

// 5. 처음부터 재생한다
await r.clickOn(page.getByTestId("to-start").first(), 480);
await sleep(350);
await r.clickOn(page.getByTestId("play-toggle").first(), 260);
r.mark("play");
await r.move(...layout.while_playing, 500);
await sleep(9000);
r.mark("end");
await r.stop();
await browser.close();

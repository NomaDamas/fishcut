// 모델을 쓰지 않고 시작 화면의 자리만 본다. 편집기 배치가 바뀌면 이 값으로 layout.json을 고친다. 쓰는 법: node look.mjs
import { docState, layout, openEditor } from "./lib.mjs";

const { browser, page } = await openEditor(layout.window);
for (const id of [
	"ai-dock",
	"preview-canvas",
	"timeline",
	"to-start",
	"play-toggle",
]) {
	const box = await page.getByTestId(id).first().boundingBox();
	console.log(
		id.padEnd(16),
		box &&
			["x", "y", "width", "height"]
				.map((k) => `${k} ${Math.round(box[k])}`)
				.join(", "),
	);
}
console.log("문서", JSON.stringify(await docState()));
const shot = `${process.env.DEMO_WORK}/look.png`;
await page.screenshot({ path: shot });
console.log(shot);
await browser.close();

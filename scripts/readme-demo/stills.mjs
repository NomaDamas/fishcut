// 사이트의 되돌리기 체험에 쓰는 네 장면. 작업 공간이 그 회차의 편집을 들고 있는 동안 takes.sh가 부른다. 쓰는 법: node stills.mjs <회차 폴더>
// 3: 사람이 자막을 옮긴 뒤, 2: 에이전트의 두 편집까지, 1: 에이전트의 첫 편집까지, 0: 나레이션만
import { docState, openEditor, sleep } from "./lib.mjs";

const [, , out] = process.argv;
const { browser, page } = await openEditor([1200, 944], { properties: false });
const dock = page.getByTestId("ai-dock").first();
if (await dock.isVisible().catch(() => false))
	await page.keyboard.press("Meta+\\");
await sleep(500);
await page.getByTestId("zoom-fit").click();
await page.mouse.move(1196, 6);
await sleep(400);
for (const i of [3, 2, 1, 0]) {
	if (i < 3) await page.keyboard.press("Meta+z");
	await sleep(900);
	console.log(i, JSON.stringify(await docState()));
	await page.screenshot({ path: `${out}/history-${i}.png` });
}
for (let i = 0; i < 3; i++) {
	await page.keyboard.press("Meta+Shift+z");
	await sleep(500);
}
await browser.close();

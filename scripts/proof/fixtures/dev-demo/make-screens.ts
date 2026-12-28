// Screen-area pictures for the dev-demo short (generated, not committed): one 1080x900 PNG per script line after
// the title, the size of the letterbox screen region, so they sit there at scale 1. Drawn as HTML in headless
// Chromium (Playwright, the e2e harness's browser) with the repository's Pretendard fonts. No private assets.
//   bun scripts/proof/fixtures/dev-demo/make-screens.ts <out-dir>
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const out = resolve(process.argv[2] ?? "");
if (!process.argv[2]) {
	console.error("usage: make-screens.ts <out-dir>");
	process.exit(2);
}
mkdirSync(out, { recursive: true });
const fonts = resolve(import.meta.dir, "../../../../packages/core/library/fonts");
// inlined: a page set with setContent (about:blank) may not load file:// fonts
const face = (weight: number, file: string) =>
	`@font-face{font-family:P;font-weight:${weight};src:url("data:font/otf;base64,${readFileSync(join(fonts, file)).toString("base64")}")}`;

const CSS = `${face(400, "Pretendard-Regular.otf")}${face(600, "Pretendard-SemiBold.otf")}${face(800, "Pretendard-ExtraBold.otf")}
*{box-sizing:border-box;margin:0}
body{width:1080px;height:900px;font-family:P;color:#e8ecf3;background:#0f1420;overflow:hidden}
.win{position:absolute;inset:60px 56px 230px 56px;border-radius:22px;background:#161c2b;box-shadow:0 0 0 2px #273047}
.bar{height:58px;border-radius:22px 22px 0 0;background:#1d2436;display:flex;align-items:center;gap:14px;padding:0 24px}
.dot{width:18px;height:18px;border-radius:50%}
.body{padding:30px 40px;font-size:40px;line-height:1.55;font-weight:600}
.dim{color:#7d8aa5}.ok{color:#7ee2a8}.key{color:#ffd166}.blue{color:#79b8ff}
.row{position:absolute;left:56px;right:56px;display:flex;gap:26px;justify-content:center}
.box{flex:1;border-radius:22px;background:#161c2b;box-shadow:0 0 0 2px #273047;padding:30px 26px;text-align:center}
.box b{display:block;font-size:46px;font-weight:800;margin-bottom:12px}
.box span{font-size:32px;color:#9aa6bf}
.arrow{align-self:center;font-size:56px;color:#ffd166;font-weight:800}
h1{position:absolute;left:0;right:0;top:70px;text-align:center;font-size:54px;font-weight:800}
`;

const dots = `<div class="bar"><i class="dot" style="background:#ff5f57"></i><i class="dot" style="background:#febc2e"></i><i class="dot" style="background:#28c840"></i></div>`;
const term = (lines: string[]) =>
	`<div class="win">${dots}<div class="body">${lines.join("<br>")}</div></div>`;

const SCREENS: { name: string; html: string }[] = [
	{
		name: "s2",
		html: term([
			'<span class="dim">$</span> fishcut create short <span class="key">--frame</span> letterbox',
			'<span class="ok">created</span> short, frame letterbox',
			'<span class="dim">$</span> fishcut apply <span class="blue">script.set</span>',
			'<span class="ok">applied</span> revision 2',
		]),
	},
	{
		name: "s3",
		html: `<h1>대본에서 자막까지</h1><div class="row" style="top:260px">
<div class="box"><b>대본</b><span>script.set</span></div><div class="arrow">→</div>
<div class="box"><b>음성</b><span>speech synthesize</span></div><div class="arrow">→</div>
<div class="box"><b>정렬</b><span>speech align</span></div></div>
<div class="row" style="top:500px"><div class="box" style="flex:none;width:640px"><b class="ok">단어마다 시각</b><span>자막이 말에 맞춰 움직임</span></div></div>`,
	},
	{
		name: "s4",
		html: `<h1>한 번에 깔리는 것들</h1><div class="row" style="top:220px">
<div class="box"><b>제목 두 줄</b><span>frame.set_title</span></div>
<div class="box"><b>제목 카드</b><span>흰 판, 띠딩</span></div></div>
<div class="row" style="top:450px">
<div class="box"><b>배경 음악</b><span>bgm</span></div>
<div class="box"><b class="key">mp4</b><span>export</span></div></div>`,
	},
	{
		name: "s5",
		html: term([
			'<span class="dim">$</span> fishcut speech synthesize <span class="key">--wait</span>',
			'<span class="dim">모델 받는 중 (처음 한 번)</span>',
			'<span class="blue">██████████████</span><span class="dim">░░░░░░</span> 70%',
			'<span class="ok">done</span> 나레이션 한 개',
		]),
	},
	{
		name: "s6",
		html: term([
			'<span class="dim">기록</span>',
			'<span class="key">ai</span>    레터박스 화면 틀로 시작',
			'<span class="key">ai</span>    Set the title',
			'<span class="blue">human</span> Trim the screen clip',
			'<span class="dim">$</span> fishcut undo <span class="ok">한 번에 되돌림</span>',
		]),
	},
];

const browser = await chromium.launch({ headless: true });
try {
	const page = await browser.newPage({ viewport: { width: 1080, height: 900 }, deviceScaleFactor: 1 });
	for (const s of SCREENS) {
		await page.setContent(`<!doctype html><meta charset="utf-8"><style>${CSS}</style><body>${s.html}</body>`, {
			waitUntil: "load",
		});
		await page.evaluate(async () => {
			await document.fonts.ready;
			if (![...document.fonts].some((f) => f.status === "loaded"))
				throw new Error("Pretendard did not load");
		});
		await page.screenshot({ path: join(out, `${s.name}.png`), type: "png" });
	}
} finally {
	await browser.close();
}
console.log(`${SCREENS.length} screens in ${out}`);

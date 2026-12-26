// 격리 데몬의 편집기를 열고 화면을 프레임으로 받는 도구. film.mjs와 stills.mjs가 쓴다.
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import { promisify } from "node:util";

const { DEMO_REPO, DEMO_WORK, DEMO_FOLDER, DEMO_PROJECT } = process.env;
if (!DEMO_WORK) throw new Error("env.sh를 먼저 읽는다");
const { chromium } = createRequire(`${DEMO_REPO}/package.json`)("playwright");
export const layout = JSON.parse(
	fs.readFileSync(new URL("layout.json", import.meta.url), "utf8"),
);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FISHCUT = `${DEMO_REPO}/fishcut`;
const cli = (...a) =>
	JSON.parse(
		execFileSync(FISHCUT, [...a, "--no-start", "--json"], { encoding: "utf8" }),
	);

/** 격리 작업 공간의 데몬이 아니면 멈춘다. 사람의 편집기를 찍거나 고치지 않기 위해서다. */
function isolatedUrl() {
	const { socket } = cli("health");
	if (!socket.startsWith(`${DEMO_WORK}/`))
		throw new Error(`격리 데몬이 아니다: ${socket}`);
	return cli("web-url").url;
}

/** 자막과 사진의 수, 사람이 옮기는 자막(6.4초)의 세로 자리. 되돌리기가 실제로 되는지 판정에 쓴다. */
export async function docState() {
	const args = [
		"show",
		"--doc",
		"--project",
		DEMO_PROJECT,
		"--no-start",
		"--json",
	];
	const { stdout } = await promisify(execFile)(FISHCUT, args, {
		maxBuffer: 1 << 26,
	});
	const answer = JSON.parse(stdout);
	const doc = answer.doc ?? answer;
	const track = (id) => doc.tracks.find((t) => t.id === id)?.segments ?? [];
	const caption = track("trk_subtitle").find(
		(s) => s.at_us <= 6_400_000 && 6_400_000 < s.at_us + s.duration_us,
	);
	return {
		text: track("trk_subtitle").length,
		image: track("trk_screen").length,
		y: caption?.props.y ?? null,
	};
}

/** 단추가 켜져 있으면 눌러 끈다. */
async function turnOff(page, name) {
	const button = page.getByRole("button", { name, exact: true }).first();
	const on =
		(await button.getAttribute("aria-pressed")) ??
		(await button.getAttribute("aria-expanded"));
	if (on === "true") await button.click();
	await sleep(400);
}

/**
 * 이 기기의 폴더 경로가 보이는 두 곳: 제목 아래와 세부 정보의 「저장 위치」.
 * 제목 아래의 경로는 높이만 없앤다. 그 폭이 이름 칸을 넓혀 두어, 통째로 지우면 긴 편집 이름 옆에서 제목이 잘린다.
 */
const HIDE_PATHS = `
	[data-testid="editor-path"] { visibility: hidden; height: 0 }
	[data-testid="project-details"] :is(dt, dd):nth-of-type(2) { display: none }
`;

/** 시연 프로젝트를 연다. 9:16 영상의 큰 미리보기는 속성 패널이 열려 있을 때만 제 열을 갖는다. */
export async function openEditor([width, height], { properties = true } = {}) {
	const url = isolatedUrl();
	const browser = await chromium.launch({
		channel: "chrome",
		headless: true,
		args: [
			"--force-device-scale-factor=2",
			"--hide-scrollbars",
			"--disable-background-timer-throttling",
			"--disable-renderer-backgrounding",
			"--autoplay-policy=no-user-gesture-required",
			"--mute-audio",
		],
	});
	const context = await browser.newContext({
		viewport: { width, height },
		deviceScaleFactor: 2,
		colorScheme: "dark",
		locale: "en-US",
	});
	const page = await context.newPage();
	page.setDefaultTimeout(4000);
	await page.goto(url, { waitUntil: "domcontentloaded" });
	await sleep(500);
	const list = await page.evaluate(async () =>
		(await fetch("/api/projects")).json(),
	);
	const project = (list.projects ?? list).find((p) =>
		(p.path ?? "").endsWith(`/${DEMO_FOLDER}`),
	);
	if (!project) throw new Error(`프로젝트가 없다: ${DEMO_FOLDER}`);
	await page.goto(`${new URL(url).origin}/#/p/${project.id}`);
	await page.getByTestId("editor").waitFor();
	await page.evaluate(() => document.fonts.ready);
	await sleep(900);
	await page.addStyleTag({ content: HIDE_PATHS });
	await turnOff(page, "왼쪽 패널");
	if (!properties) await turnOff(page, "속성 패널");
	await page.getByTestId("zoom-fit").click();
	await sleep(300);
	const clips = (kind) => page.locator(`.tl-seg.kind-${kind}`);
	const narration = await clips("audio").first().boundingBox();
	const timeline = await page.getByTestId("timeline").boundingBox();
	/** 나레이션(12.631초) 위에서 그 시각의 가로 자리. */
	const at = (seconds) => narration.x + (narration.width * seconds) / 12.631;
	await page.mouse.click(at(6.4), timeline.y + layout.ruler_row);
	await sleep(400);
	return { browser, page, clips, timeline, at };
}

/** 화면 프레임과 커서의 움직임, 일이 일어난 시각을 빈 폴더에 남긴다. */
export class Recorder {
	frames = [];
	events = [];
	constructor(page, dir, [x, y]) {
		Object.assign(this, { page, dir, pos: { x, y } });
	}
	now() {
		return Date.now() / 1000;
	}
	async start() {
		this.cdp = await this.page.context().newCDPSession(this.page);
		this.cdp.on("Page.screencastFrame", (f) => {
			const name = `${String(this.frames.length).padStart(6, "0")}.jpg`;
			fs.writeFileSync(`${this.dir}/${name}`, Buffer.from(f.data, "base64"));
			this.frames.push({ name, t: f.metadata.timestamp });
			this.cdp
				.send("Page.screencastFrameAck", { sessionId: f.sessionId })
				.catch(() => {});
		});
		await this.cdp.send("Page.startScreencast", {
			format: "jpeg",
			quality: 92,
			maxWidth: 5120,
			maxHeight: 3200,
		});
		this.t0 = this.now();
	}
	mark(label, state) {
		this.events.push({
			t: this.now(),
			type: "mark",
			label,
			...(state && { state }),
		});
	}
	/** 손처럼 보이도록 느리게 시작하고 느리게 멈춘다. */
	async move(x, y, ms) {
		const from = { ...this.pos };
		const steps = Math.max(2, Math.round(ms / 16));
		const began = Date.now();
		for (let i = 1; i <= steps; i++) {
			const k = i / steps;
			const e = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
			this.pos = { x: from.x + (x - from.x) * e, y: from.y + (y - from.y) * e };
			await this.page.mouse.move(this.pos.x, this.pos.y);
			this.events.push({ t: this.now(), type: "move", ...this.pos });
			const due = began + (ms * i) / steps;
			if (Date.now() < due) await sleep(due - Date.now());
		}
	}
	async down() {
		await this.page.mouse.down();
		this.events.push({ t: this.now(), type: "down", ...this.pos });
	}
	async up() {
		await this.page.mouse.up();
		this.events.push({ t: this.now(), type: "up", ...this.pos });
	}
	async click(x, y, ms) {
		await this.move(x, y, ms);
		await sleep(60);
		await this.down();
		await sleep(70);
		await this.up();
	}
	async clickOn(locator, ms) {
		const b = await locator.boundingBox();
		await this.click(b.x + b.width / 2, b.y + b.height / 2, ms);
	}
	async type(text) {
		for (const c of text) {
			await this.page.keyboard.type(c);
			await sleep(40 * (0.7 + Math.random() * 0.6));
		}
	}
	async stop() {
		await this.cdp.send("Page.stopScreencast");
		const take = {
			t0: this.t0,
			t1: this.now(),
			frames: this.frames,
			events: this.events,
		};
		fs.writeFileSync(`${this.dir}/take.json`, JSON.stringify(take));
	}
}

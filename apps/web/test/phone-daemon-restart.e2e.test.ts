// A phone stays connected over an update of Fishcut (#2509). The phone opens the Tailscale address; Tailscale Serve keeps
// answering there while the daemon behind it stops and comes back. A small proxy stands in for Serve and answers in each of
// the three ways a phone can see the gap: 502, a refused connection, and a connection that never answers. The page must
// come back by itself on the list and on an open video, load the new build's page, and keep text the person was typing.
// The daemon is the real one, on a temp workspace; Chromium reaches it by a remote name with a phone's viewport.
// A phone on the same Wi-Fi has no address in between: it is registered with a QR and opens the daemon's own phone port, which
// the next daemon has to open again. That test starts the daemon through phone-pairing-daemon.ts (loopback as the Wi-Fi).
import { expect } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type { Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { freePort } from "../../../scripts/test-port.ts";
import { type RunningDaemon, startDaemon } from "../../cli/test/helpers.ts";
import { buildWeb } from "../build.ts";
import { writeFixtureProject } from "./fixture-project.ts";

const NAME = "fishcut-remote.test";
const OLD = { sha: "a".repeat(40), stamp: "aaaaaaaaaaaaaaaa" };
const NEW = { sha: "b".repeat(40), stamp: "bbbbbbbbbbbbbbbb" };

type Gap = "bad-gateway" | "refused" | "silent";

/** Serve's place: `port` hands every connection to the daemon, and shows the phone `gap` while there is none. */
async function serveProxy(port: number, daemonPort: number, gap: Gap) {
	const phones = new Set<Socket>();
	let server: Server | undefined;
	const open = () =>
		new Promise<void>((resolve) => {
			server = createServer((phone) => {
				phones.add(phone);
				const daemon = connect(daemonPort, "127.0.0.1");
				daemon.on("connect", () => {
					phone.pipe(daemon);
					daemon.pipe(phone);
					daemon.on("close", () => phone.destroy());
				});
				daemon.on("error", () => {
					if (gap === "bad-gateway")
						phone.end(
							"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
						);
					else if (gap === "refused") phone.destroy();
				});
				phone.on("error", () => daemon.destroy());
				phone.on("close", () => {
					phones.delete(phone);
					daemon.destroy();
				});
			});
			server.listen(port, "127.0.0.1", () => resolve());
		});
	const close = () =>
		new Promise<void>((resolve) => {
			server?.close(() => resolve());
			for (const phone of phones) phone.destroy();
		});
	await open();
	return {
		/** The daemon is gone; for `refused` nothing listens on the address either. */
		down: () => (gap === "refused" ? close() : undefined),
		up: () => (gap === "refused" ? open() : undefined),
		close,
	};
}

async function webOf(out: string, build: typeof OLD): Promise<string> {
	const saved = [
		process.env.FISHCUT_BUILD_SHA,
		process.env.FISHCUT_BUILD_STAMP,
	];
	process.env.FISHCUT_BUILD_SHA = build.sha;
	process.env.FISHCUT_BUILD_STAMP = build.stamp;
	try {
		return await buildWeb(out);
	} finally {
		for (const [i, name] of [
			"FISHCUT_BUILD_SHA",
			"FISHCUT_BUILD_STAMP",
		].entries())
			if (saved[i] === undefined) delete process.env[name];
			else process.env[name] = saved[i];
	}
}

async function phoneSetup(gap: Gap) {
	const tmp = realpathSync(mkdtempSync("/tmp/fc-phone."));
	const doc = writeFixtureProject(join(tmp, "projects", "remote"));
	const oldWeb = await webOf(join(tmp, "web-old"), OLD);
	const newWeb = await webOf(join(tmp, "web-new"), NEW);
	const daemonPort = freePort();
	const servePort = freePort();
	const origin = `http://${NAME}:${servePort}`;
	const start = (build: typeof OLD, web: string) =>
		startDaemon(
			tmp,
			{
				FISHCUT_WEB_DIR: web,
				FISHCUT_PORT: String(daemonPort),
				FISHCUT_PUBLIC_URL: origin,
				FISHCUT_BUILD_SHA: build.sha,
				FISHCUT_BUILD_STAMP: build.stamp,
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
			},
			join(tmp, "data"),
			[],
		);
	let daemon: RunningDaemon = await start(OLD, oldWeb);
	const proxy = await serveProxy(servePort, daemonPort, gap);
	const browser = await openBrowser({
		outDir: tmp,
		viewport: { width: 390, height: 844 },
		args: [`--host-resolver-rules=MAP ${NAME} 127.0.0.1`],
	});
	const activity = async () => {
		const res = await fetch("http://localhost/health", {
			unix: daemon.socket,
		});
		const health = (await res.json()) as {
			idle: boolean;
			activity: { streams: number; phones?: number };
		};
		return { ...health.activity, idle: health.idle };
	};
	return {
		doc,
		origin,
		browser,
		activity,
		/** The update: the old daemon stops, `gapMs` pass, a daemon of the new build starts on the same workspace. */
		async update(gapMs: number) {
			await daemon.stop();
			await proxy.down();
			await Bun.sleep(gapMs);
			daemon = await start(NEW, newWeb);
			await proxy.up();
		},
		async close() {
			await browser.close();
			await daemon.stop();
			await proxy.close();
			rmSync(tmp, { recursive: true, force: true });
		},
	};
}

/** The build of the page that is loaded, from the bundle the new daemon serves, and a mark the old page had. */
const marked = (page: Page) =>
	page.evaluate(() => (window as { oldPage?: true }).oldPage === true);

for (const gap of ["bad-gateway", "refused", "silent"] as const)
	browserTest(
		`the phone's list and open video come back by themselves on the new build (${gap})`,
		async () => {
			const phone = await phoneSetup(gap);
			try {
				// a phone, not a narrow window: that one keeps the editor
				const context = await phone.browser.browser.newContext({
					viewport: { width: 390, height: 844 },
					isMobile: true,
					hasTouch: true,
					locale: "ko-KR",
				});
				const list = await context.newPage();
				const video = await context.newPage();
				await list.goto(`${phone.origin}/#/videos`);
				await video.goto(`${phone.origin}/#/p/${phone.doc.id}`);
				await video.getByTestId("mobile-project").waitFor();
				await video.locator("#mobile-preview").waitFor();
				await until(
					async () => (await phone.activity()).phones === 3,
					"both pages connected",
				);
				// phones do not make the daemon busy: nothing keeps an update from restarting it
				expect(await phone.activity()).toMatchObject({
					streams: 0,
					idle: true,
				});
				for (const page of [list, video])
					await page.evaluate(() => {
						(window as { oldPage?: true }).oldPage = true;
						// a box with saved text (a script, a caption) does not hold the page back
						const saved = document.createElement("textarea");
						saved.value = "저장된 글";
						document.body.append(saved);
					});

				await phone.update(3000);

				await until(
					async () => (await phone.activity()).phones === 3,
					"both pages connected again",
					30_000,
				);
				for (const page of [list, video])
					await until(
						async () => !(await marked(page).catch(() => true)),
						"the new page",
						15_000,
					);
				await video.locator("#mobile-preview").waitFor();
				expect(new URL(video.url()).hash).toBe(`#/p/${phone.doc.id}`);
				expect(await list.getByTestId("build-banner").count()).toBe(0);
				expect(await video.getByTestId("build-banner").count()).toBe(0);
				expect(await video.locator("[role=alert]").count()).toBe(0);
			} finally {
				await phone.close();
			}
		},
		90_000,
	);

browserTest(
	"text the person is typing holds the new page back until it is gone",
	async () => {
		const phone = await phoneSetup("bad-gateway");
		try {
			const page = phone.browser.page;
			await page.goto(`${phone.origin}/#/videos`);
			await until(
				async () => ((await phone.activity()).phones ?? 0) > 0,
				"connected",
			);
			await page.evaluate(() => {
				(window as { oldPage?: true }).oldPage = true;
				const box = document.createElement("textarea");
				box.id = "typing";
				document.body.append(box);
			});
			const box = page.locator("#typing");
			await box.focus();
			await page.keyboard.type("보내지 않은 글");
			await phone.update(500);
			const banner = page.getByTestId("build-banner");
			await banner.waitFor({ timeout: 20_000 });
			expect(await banner.getAttribute("data-older")).toBe("update");
			// longer than the page's own look at the text (3 s)
			await page.waitForTimeout(4000);
			expect(await marked(page)).toBe(true);
			await box.fill("");
			await until(
				async () => !(await marked(page).catch(() => true)),
				"the new page",
				10_000,
			);
			expect(await page.getByTestId("build-banner").count()).toBe(0);
		} finally {
			await phone.close();
		}
	},
	90_000,
);

browserTest(
	"a page that takes long to answer is asked for once, and it does come",
	async () => {
		const phone = await phoneSetup("bad-gateway");
		try {
			const page = phone.browser.page;
			await page.goto(`${phone.origin}/#/videos`);
			await until(
				async () => ((await phone.activity()).phones ?? 0) > 0,
				"connected",
			);
			await page.evaluate(() => {
				(window as { oldPage?: true }).oldPage = true;
			});
			// longer than the page's own look (3 s): asking again would cancel the page that is on its way, every time
			let asked = 0;
			await page.route("**/*", async (route) => {
				if (route.request().resourceType() === "document") {
					asked++;
					await Bun.sleep(5000);
				}
				await route.continue().catch(() => {}); // a cancelled request has nothing to continue
			});
			await phone.update(500);
			await until(async () => asked > 0, "the reload", 20_000);
			await until(
				async () => !(await marked(page).catch(() => true)),
				"the new page",
				12_000,
			);
			expect(asked).toBe(1);
		} finally {
			await phone.close();
		}
	},
	90_000,
);

/** The daemon with its phone listener on loopback; `ask` talks to its socket as the CLI does. */
async function wifiDaemon(tmp: string, build: typeof OLD, web: string) {
	const socket = join(tmp, "daemon.sock");
	const child = Bun.spawn(
		[
			"bun",
			join(import.meta.dir, "phone-pairing-daemon.ts"),
			join(tmp, "data"),
			socket,
			"0",
		],
		{
			env: {
				...process.env,
				FISHCUT_PUBLIC_URL: "",
				FISHCUT_WEB_DIR: web,
				FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				FISHCUT_BUILD_SHA: build.sha,
				FISHCUT_BUILD_STAMP: build.stamp,
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
			},
			stdout: "ignore",
			stderr: "inherit",
		},
	);
	// biome-ignore lint/suspicious/noExplicitAny: test reads whatever the daemon answered
	const ask = async (path: string, body?: unknown): Promise<any> => {
		const res = await fetch(`http://localhost${path}`, {
			unix: socket,
			...(body
				? {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(body),
					}
				: {}),
		});
		return res.json();
	};
	await until(
		async () => (await ask("/health")).git_sha === build.sha,
		"the daemon",
		20_000,
	);
	return {
		ask,
		async stop() {
			child.kill("SIGTERM");
			await child.exited;
		},
	};
}

browserTest(
	"a phone registered on the same Wi-Fi connects again by itself, without a new QR",
	async () => {
		const tmp = realpathSync(mkdtempSync("/tmp/fc-phone."));
		const folder = join(tmp, "projects", "wifi");
		const doc = writeFixtureProject(folder);
		const oldWeb = await webOf(join(tmp, "web-old"), OLD);
		const newWeb = await webOf(join(tmp, "web-new"), NEW);
		let daemon = await wifiDaemon(tmp, OLD, oldWeb);
		const browser = await openBrowser({ outDir: tmp });
		try {
			await daemon.ask("/api/projects/open", { path: folder });
			const { url } = await daemon.ask("/api/phone-pairing", {});
			const context = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
				locale: "ko-KR",
			});
			const list = await context.newPage();
			await list.goto(url);
			await list.getByLabel("휴대폰 이름").fill("테스트 폰");
			await list.getByRole("button", { name: "이 휴대폰 연결" }).click();
			await list.waitForURL((u) => u.hash === "#/");
			const video = await context.newPage();
			await video.goto(new URL(`/mobile/#/p/${doc.id}`, url).href);
			await video.getByTestId("mobile-project").waitFor();
			await video.locator("#mobile-preview").waitFor();
			// the open video holds a stream; the list reads again on a timer and has none
			const phones = async () =>
				(await daemon.ask("/health")).activity.phones ?? 0;
			await until(async () => (await phones()) === 1, "the video connected");
			const { devices } = await daemon.ask("/api/phone-pairing");
			expect(devices).toHaveLength(1);

			await daemon.stop();
			await list.getByTestId("list-error").waitFor({ timeout: 20_000 }); // the list noticed that the daemon is away
			daemon = await wifiDaemon(tmp, NEW, newWeb);

			// nobody touches the phone. It goes on with the old build's page: loading the new one by itself is #2557
			await until(
				async () => (await phones()) === 1,
				"the video connected again",
				30_000,
			);
			await list
				.getByTestId("list-error")
				.waitFor({ state: "detached", timeout: 20_000 });
			await video.locator("#mobile-preview").waitFor();
			expect(new URL(video.url()).hash).toBe(`#/p/${doc.id}`);
			await list.locator(`button[data-project-id="${doc.id}"]`).waitFor();
			for (const page of [list, video])
				expect(await page.locator("[role=alert]").count()).toBe(0);
			const after = await daemon.ask("/api/phone-pairing");
			expect(after.devices.map((d: { id: string }) => d.id)).toEqual(
				devices.map((d: { id: string }) => d.id),
			);
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90_000,
);

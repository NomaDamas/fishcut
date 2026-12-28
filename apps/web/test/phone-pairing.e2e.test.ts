import { expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createAsset,
	createSegment,
	createTrack,
	serializeDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import type { Locator, Page } from "playwright";
import { QRCodeSVG } from "qrcode.react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { toneWav } from "../../../packages/core/providers/test/fake-audio-search.ts";
import chrome from "../../../packages/core/window-chrome.json" with {
	type: "json",
};
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { openEditorPage } from "./edit-helpers.ts";
import { writeFixtureProject } from "./fixture-project.ts";

function writeProject(dir: string, name: string) {
	const doc = writeFixtureProject(dir);
	const id = crypto.randomUUID();
	const kinds = createDefaultKinds();
	const wav = toneWav(2);
	writeFileSync(join(dir, "media/tone.wav"), wav);
	const tone = createAsset(kinds, {
		id: "tone",
		kind: "audio",
		name: "tone.wav",
		source: {
			root: "project",
			path: "media/tone.wav",
			sha256: new Bun.CryptoHasher("sha256").update(wav).digest("hex"),
		},
		props: { duration_us: 2_000_000, sample_rate: 8000, channels: 1 },
	});
	const segment = createSegment(kinds, {
		id: "tone-segment",
		kind: "audio",
		asset_id: tone.id,
		at_us: 0,
		duration_us: 2_000_000,
	});
	writeFileSync(
		join(dir, "document.json"),
		serializeDocument({
			...doc,
			id,
			name,
			assets: [...doc.assets, tone],
			tracks: [
				...doc.tracks,
				createTrack({ id: "audio", type: "audio", segments: [segment] }),
			],
		}),
	);
	return id;
}

// Only sample the upper half of testsrc2, away from the caption track.
async function videoPixels(phone: Page) {
	return phone.getByTestId("preview-canvas").evaluate((source) => {
		const preview = source as HTMLCanvasElement;
		const sample = document.createElement("canvas");
		sample.width = 48;
		sample.height = 48;
		const ctx = sample.getContext("2d");
		if (!ctx) throw new Error("Missing sample canvas context");
		ctx.drawImage(
			preview,
			0,
			0,
			preview.width,
			preview.height / 2,
			0,
			0,
			48,
			48,
		);
		const rgba = ctx.getImageData(0, 0, 48, 48).data;
		const colors = [];
		for (let i = 0; i < rgba.length; i += 4)
			colors.push(
				((rgba[i] ?? 0) >> 4) * 256 +
					((rgba[i + 1] ?? 0) >> 4) * 16 +
					((rgba[i + 2] ?? 0) >> 4),
			);
		return colors;
	});
}

// The settings screen covers the whole window (no tab strip: its header is its own top), and the work page, hidden or
// shown, fills the window too (#2110).
async function checkWorkspaceSize(page: Page, settingsOpen: boolean) {
	const layout = await page.evaluate((open) => {
		const rect = (selector: string) => {
			const el = document.querySelector(selector);
			if (!el) throw new Error(`Missing workspace element ${selector}`);
			const box = el.getBoundingClientRect();
			return { height: box.height, top: box.top, bottom: box.bottom };
		};
		const panel = rect(
			open ? ".workspace-settings-pane" : ".workspace-work-pane",
		);
		const work = document.querySelector(
			".workspace-work-pane:not([hidden]) :is(.mac-window, .studio-app)",
		);
		return {
			shell: rect(".workspace-shell"),
			panel,
			topbar: open ? rect(".settings-topbar") : null,
			// the shell holds the two panes and nothing else: no tab strip above them
			others: document.querySelectorAll(
				".workspace-shell > :not(.workspace-work-pane, .workspace-settings-pane)",
			).length,
			workHeight: work?.getBoundingClientRect().height ?? null,
			workDisplay: getComputedStyle(
				document.querySelector(".workspace-work-pane") as Element,
			).display,
			sidebar: !!document.querySelector(".settings-nav")?.getClientRects()
				.length,
			width: innerWidth,
			height: innerHeight,
			scrollWidth: document.documentElement.scrollWidth,
		};
	}, settingsOpen);
	expect(layout.shell.height).toBe(layout.height);
	expect(layout.panel.top).toBe(0);
	expect(layout.panel.bottom).toBe(layout.height);
	expect(layout.others).toBe(0);
	expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width);
	if (settingsOpen) {
		// the screen's header is its own top, and the work page under it is hidden
		expect(layout.topbar?.top).toBe(0);
		expect(layout.workDisplay).toBe("none");
		expect(layout.sidebar).toBe(layout.width > 760);
	} else {
		expect(layout.workDisplay).not.toBe("none");
		expect(layout.workHeight).toBe(layout.panel.height);
	}
}

/**
 * There is no one-project sharing on the screen (#2166: 휴대폰 공유 is the settings' 휴대폰 연결 for the whole workspace).
 * The daemon still pairs one project, as the CLI's `phone pair --project` does: the host page asks its API the way the
 * screen used to.
 */
async function hostApi<T>(
	host: Page,
	method: "GET" | "POST" | "DELETE",
	path: string,
): Promise<{ status: number; body: T }> {
	return host.evaluate(
		async ([m, p]) => {
			const res = await fetch(p as string, {
				method: m as string,
				credentials: "same-origin",
				...(m === "POST"
					? { headers: { "content-type": "application/json" }, body: "{}" }
					: {}),
			});
			return { status: res.status, body: await res.json().catch(() => null) };
		},
		[method, path],
	) as Promise<{ status: number; body: T }>;
}

type Device = { id: string; name: string };

async function listDevices(host: Page, id: string): Promise<Device[]> {
	const listed = await hostApi<{ devices: Device[] }>(
		host,
		"GET",
		`/api/phone-pairing/${id}`,
	);
	expect(listed.status).toBe(200);
	return listed.body.devices;
}

/** The project's phone of that name, once the daemon lists it (the phone registers on its own page). */
async function waitForDevice(
	host: Page,
	id: string,
	name: string,
): Promise<Device> {
	for (let i = 0; i < 100; i++) {
		const found = (await listDevices(host, id)).find((d) => d.name === name);
		if (found) return found;
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error(`the daemon does not list the phone ${name}`);
}

async function issueQr(host: Page, id: string): Promise<string> {
	const issued = await hostApi<{ url: string }>(
		host,
		"POST",
		`/api/phone-pairing/${id}`,
	);
	expect(issued.status).toBe(200);
	const { url } = issued.body;
	const [route, action, projectId, ticket] = new URL(url).hash.split("/");
	expect([route, action, projectId]).toEqual([
		"#",
		"pair",
		encodeURIComponent(id),
	]);
	expect(Boolean(ticket)).toBe(true);
	return url;
}

// Compare the rendered dark modules with the canonical encoder output for this URL.
async function checkSymbol(host: Page, qr: Locator, url: string) {
	const encoded = renderToStaticMarkup(
		createElement(QRCodeSVG, { value: url, marginSize: 4 }),
	);
	expect(await qr.locator("path").last().getAttribute("d")).toBe(
		await host.evaluate(
			(markup) =>
				new DOMParser()
					.parseFromString(markup, "image/svg+xml")
					.querySelector("path:last-of-type")
					?.getAttribute("d") ?? null,
			encoded,
		),
	);
}

async function startPhoneDaemon(tmp: string, publicUrl = "") {
	return startDaemon({
		attach: false,
		cmd: "bun apps/web/test/phone-pairing-daemon.ts {data} {socket} {port}",
		env: {
			FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
			FISHCUT_PUBLIC_URL: publicUrl,
			FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
			FISHCUT_KEY_STORE: "memory",
			FISHCUT_API_FAKE_ONLY: "1",
		},
	});
}

browserTest(
	"a same-Wi-Fi workspace QR connects and revokes a phone without a configured public HTTPS address",
	async () => {
		const tmp = mkdtempSync("/tmp/fishcut-workspace-phone.");
		const first = writeProject(join(tmp, "projects", "a"), "첫 번째 영상");
		writeProject(join(tmp, "projects", "b"), "두 번째 영상");
		const daemon = await startPhoneDaemon(tmp);
		const browser = await openBrowser({ outDir: tmp });
		try {
			const host = browser.page;
			await host.goto(await daemon.launchUrl());
			await host.getByTestId("app-settings").click();
			await host
				.getByRole("button", { name: "휴대폰 연결", exact: true })
				.click();
			const pane = host.getByTestId("settings-view");
			const wifi = pane.getByTestId("workspace-phone-pairing");
			await wifi
				.getByRole("heading", { name: "같은 Wi-Fi에서 QR 연결" })
				.waitFor();
			await pane
				.getByRole("heading", { name: "Tailscale 주소로 연결" })
				.waitFor();
			await pane
				.getByText("HTTPS 주소가 설정되지 않았습니다.", { exact: false })
				.waitFor();
			expect(await pane.getByTestId("phone-project-picker").count()).toBe(0);
			const [issued] = await Promise.all([
				host.waitForResponse(
					(r) =>
						r.request().method() === "POST" &&
						new URL(r.url()).pathname === "/api/phone-pairing",
				),
				wifi.getByRole("button", { name: "QR 코드 발급", exact: true }).click(),
			]);
			expect(issued.ok()).toBe(true);
			const { url } = await issued.json();
			const qr = wifi.locator("svg").filter({
				has: host.locator("title", { hasText: "작업 공간을 여는 QR 코드" }),
			});
			await qr.waitFor();
			await checkSymbol(host, qr, url);
			const context = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
			});
			const phone = await context.newPage();
			phone.setDefaultTimeout(10000);
			await phone.goto(url);
			await phone.getByLabel("휴대폰 이름").fill("작업 공간 시험 폰");
			await phone.getByRole("button", { name: "이 휴대폰 연결" }).click();
			await phone.waitForURL(
				(u) => u.pathname === "/mobile/" && u.hash === "#/",
			);
			// a video's row in the home, not the prompt's own button that names the video it is for
			const row = (name: string) =>
				phone.locator("button[data-project-id]", { hasText: name });
			await row("두 번째 영상").waitFor();
			await row("첫 번째 영상").click();
			await phone.waitForURL((u) => u.hash === `#/p/${first}`);
			// the phone's video page is the preview and the AI (#2091): it plays, and it has no timeline or edit buttons
			await phone.getByTestId("mobile-project").waitFor();
			await phone.waitForFunction(
				() =>
					Number(
						document.querySelector<HTMLElement>(
							'[data-testid="preview-canvas"]',
						)?.dataset.drawn,
					) > 0,
			);
			await phone.getByTestId("play-toggle").click();
			await phone.waitForFunction(
				() =>
					Number(
						document.querySelector<HTMLElement>(
							'[data-testid="preview-canvas"]',
						)?.dataset.timeUs,
					) > 0,
			);
			await phone.getByTestId("play-toggle").click();
			expect(await phone.getByTestId("timeline").count()).toBe(0);
			expect(await phone.getByTestId("mobile-delete").count()).toBe(0);
			expect(
				await phone.locator('[data-segment-id="seg-caption"]').count(),
			).toBe(0);
			await phone.getByTestId("back-to-projects").click();
			await row("두 번째 영상").waitFor();
			await phone.reload();
			await row("첫 번째 영상").click();
			await phone.getByTestId("mobile-project").waitFor();
			await phone.getByTestId("preview-canvas").waitFor();
			const grant = wifi.getByRole("switch", {
				name: "작업 공간 시험 폰 AI 작업실 허용",
			});
			await grant.waitFor();
			// a phone starts with the AI 작업실 on (#2249)
			expect(await grant.isChecked()).toBe(true);
			const changeGrant = async (enabled: boolean) => {
				const reply = host.waitForResponse(
					(r) =>
						r.request().method() === "PUT" &&
						new URL(r.url()).pathname.startsWith(
							"/api/phone-pairing/workspace/devices/",
						),
				);
				await grant.click();
				expect((await reply).ok()).toBe(true);
				await until(
					async () => (await grant.isChecked()) === enabled,
					"workspace phone switch reflected in the page",
				);
				const { devices } = (await daemon.socketJson("/api/phone-pairing")) as {
					devices: { name: string; ai_enabled: boolean }[];
				};
				expect(
					devices.find((d) => d.name === "작업 공간 시험 폰")?.ai_enabled,
				).toBe(enabled);
			};
			await changeGrant(false);
			await changeGrant(true);
			await host.route("**/api/phone-pairing/workspace/devices/*", (route) =>
				route.fulfill({
					status: 503,
					contentType: "application/json",
					body: JSON.stringify({
						ok: false,
						error: {
							code: "unavailable",
							message: "권한 저장 실패",
							retryable: true,
							next_command: null,
							next_argv: null,
						},
					}),
				}),
			);
			await grant.click();
			await wifi
				.getByRole("alert")
				.filter({ hasText: "권한 저장 실패" })
				.waitFor();
			expect(await grant.isChecked()).toBe(true);
			await host.unroute("**/api/phone-pairing/workspace/devices/*");
			await changeGrant(false);
			await wifi.getByRole("button", { name: "연결 해제" }).click();
			await wifi.getByText("연결된 휴대폰이 없습니다.").waitFor();
			expect([401, 403]).toContain(
				(
					await context.request.get(new URL("/api/projects", url).href)
				).status(),
			);
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90000,
);

browserTest(
	"a remembered workspace phone reopens invites without redeeming tickets; another browser still has to register",
	async () => {
		const tmp = mkdtempSync("/tmp/fishcut-phone-reentry.");
		const project = writeProject(
			join(tmp, "projects", "video"),
			"재진입 확인 영상",
		);
		const daemon = await startPhoneDaemon(tmp);
		const browser = await openBrowser({ outDir: tmp });
		try {
			const issue = async (path = "/api/phone-pairing") => {
				const { url } = (await daemon.socketJson(path, { method: "POST" })) as {
					url: string;
				};
				return url;
			};
			const original = await issue();
			const home = new URL("/mobile/#/", original).href;
			const registration = (page: Page) =>
				page.getByRole("button", { name: "이 휴대폰 연결" });
			const list = (page: Page) =>
				page.locator("button[data-project-id]", {
					hasText: "재진입 확인 영상",
				});
			const redeemCount = (page: Page) => {
				let count = 0;
				page.on("request", (request) => {
					if (
						request.method() === "POST" &&
						new URL(request.url()).pathname === "/api/phone-pairing/redeem"
					)
						count++;
				});
				return () => count;
			};
			const denied = async (page: Page) => {
				await page.goto(original);
				await registration(page).waitFor();
				const reply = page.waitForResponse(
					(r) => new URL(r.url()).pathname === "/api/phone-pairing/redeem",
				);
				await registration(page).click();
				expect((await reply).ok()).toBe(false);
				await page.getByRole("alert").waitFor();
				expect(page.url()).toBe(original);
				expect(await list(page).count()).toBe(0);
			};
			const context = await browser.browser.newContext();
			const phone = await context.newPage();
			const registeredPosts = redeemCount(phone);
			await phone.goto(original);
			await registration(phone).waitFor();
			expect(registeredPosts()).toBe(0);
			await phone.getByLabel("휴대폰 이름").fill("기억된 휴대폰");
			await registration(phone).click();
			await list(phone).waitFor();
			expect(registeredPosts()).toBe(1);
			const previousCookies = await context.cookies();
			const fresh = await issue();
			for (const invite of [original, fresh]) {
				await phone.goto("about:blank");
				await phone.goto(invite);
				await list(phone).waitFor();
				expect(phone.url()).toBe(home);
				await phone.reload();
				await list(phone).waitFor();
				expect(phone.url()).toBe(home);
				await phone.goBack();
				expect(phone.url()).toBe("about:blank");
			}
			// A transient read failure must leave the valid ticket untouched and retry the read.
			await phone.route("**/api/projects", (r) => r.abort("failed"));
			await phone.goto(fresh);
			const retry = phone.getByRole("button", { name: "다시 시도" });
			await retry.waitFor();
			expect(phone.url()).toBe(fresh);
			expect(await registration(phone).count()).toBe(0);
			await phone.unroute("**/api/projects");
			await retry.click();
			await list(phone).waitFor();
			expect(phone.url()).toBe(home);
			expect(registeredPosts()).toBe(1);
			expect(await context.cookies()).toEqual(previousCookies);

			const guestContext = await browser.browser.newContext();
			const guest = await guestContext.newPage();
			const guestPosts = redeemCount(guest);
			await denied(guest);
			expect(guestPosts()).toBe(1);
			const projectInvite = await issue(`/api/phone-pairing/${project}`);
			await guest.goto(projectInvite);
			await registration(guest).click();
			await guest.waitForURL(
				(u) => u.pathname === "/phone/" && u.hash === `#/p/${project}`,
			);
			await denied(guest);
			expect(guestPosts()).toBe(2);

			const { devices } = (await daemon.socketJson("/api/phone-pairing")) as {
				devices: { id: string; name: string }[];
			};
			expect(devices.map((d) => d.name)).toEqual(["기억된 휴대폰"]);
			await daemon.socketJson(
				`/api/phone-pairing/workspace/devices/${devices[0]?.id}`,
				{
					method: "DELETE",
				},
			);
			await denied(phone);
			expect(registeredPosts()).toBe(2);

			// The previous scans left the fresh invite available for someone who explicitly connects.
			await guest.goto(fresh);
			await registration(guest).waitFor();
			expect(guestPosts()).toBe(2);
			await registration(guest).click();
			await list(guest).waitFor();
			expect(guest.url()).toBe(home);
			expect(guestPosts()).toBe(3);
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90000,
);

browserTest(
	"a project QR from the daemon's API pairs a phone to that project, synchronizes edits and revokes the remembered connection",
	async () => {
		const tmp = mkdtempSync("/tmp/fishcut-pair.");
		const projectsRoot = join(tmp, "projects");
		const projectDir = join(projectsRoot, "synthetic");
		const firstName = "휴대폰 편집 시험";
		const secondName = "다른 편집 프로젝트";
		const otherDir = join(projectsRoot, "another");
		const id = writeProject(projectDir, firstName);
		const otherId = writeProject(otherDir, secondName);
		const daemon = await startPhoneDaemon(
			tmp,
			"https://test-workspace.example.ts.net",
		);
		const browser = await openBrowser({ outDir: tmp });
		try {
			const host = browser.page;
			await host.goto(await daemon.launchUrl());
			await host.getByTestId("app-settings").click();
			const settings = host.getByTestId("settings-view");
			await settings
				.getByRole("button", { name: "휴대폰 연결", exact: true })
				.click();
			const workspaceUrl = "https://test-workspace.example.ts.net/";
			const workspaceLink = settings.getByRole("link", { name: workspaceUrl });
			await workspaceLink.waitFor();
			expect(await workspaceLink.getAttribute("href")).toBe(workspaceUrl);
			// an encrypted address is set (#2282): the QR is that address, and the plain-HTTP QR is not offered beside it
			const addressQr = settings.locator("svg").filter({
				has: host.locator("title", {
					hasText: "Tailscale 주소를 여는 QR 코드",
				}),
			});
			await checkSymbol(host, addressQr, workspaceUrl);
			const wifi = settings.getByTestId("workspace-phone-pairing");
			expect(
				await settings.getByRole("button", { name: /QR 코드 발급/ }).count(),
			).toBe(0);
			expect(await wifi.count()).toBe(0);
			// a phone that is still on the plain-HTTP link shows up there to be disconnected, and the card goes with it
			const left = await hostApi<{ url: string }>(
				host,
				"POST",
				"/api/phone-pairing",
			);
			const oldPhone = await (await browser.browser.newContext()).newPage();
			await oldPhone.goto(left.body.url);
			await oldPhone.getByLabel("휴대폰 이름").fill("남은 휴대폰");
			await oldPhone.getByRole("button", { name: "이 휴대폰 연결" }).click();
			await wifi
				.getByRole("heading", { name: "같은 Wi-Fi로 연결한 휴대폰" })
				.waitFor();
			await wifi.getByText("남은 휴대폰", { exact: true }).waitFor();
			expect(
				await settings.getByRole("button", { name: /QR 코드 발급/ }).count(),
			).toBe(0);
			await wifi.getByRole("button", { name: "연결 해제" }).click();
			await wifi.waitFor({ state: "detached" });
			await oldPhone.context().close();
			// the settings screen has no one-project sharing (#2166), only the workspace's
			expect(await settings.getByTestId("phone-project-picker").count()).toBe(
				0,
			);
			// The settings screen covers the whole window over the page, which stays mounted under it.
			await checkWorkspaceSize(host, true);
			expect(await host.getByTestId("projects-page").count()).toBe(1);
			expect(await host.getByTestId("projects-page").isVisible()).toBe(false);
			await host.getByTestId("settings-back").click();
			// the editor opens in its own window; the dashboard window stays
			const editor = await openEditorPage(host, () =>
				host
					.getByTestId("continue-row")
					.getByRole("button", { name: new RegExp(firstName) })
					.click(),
			);
			await editor.getByTestId("editor").waitFor();
			const url = await issueQr(host, id);
			const context = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
				hasTouch: true,
				isMobile: true,
			});
			// Ordinary LAN HTTP supplies no WebCodecs decoder. Exercise the native video fallback.
			await context.addInitScript(() => {
				Object.defineProperty(document, "fullscreenEnabled", { value: false });
				Object.defineProperty(Element.prototype, "requestFullscreen", {
					value: undefined,
				});
				Object.defineProperty(window, "VideoDecoder", {
					configurable: true,
					value: undefined,
				});
			});
			const phone = await context.newPage();
			phone.setDefaultTimeout(10000);
			await phone.goto(url);
			await phone.getByLabel("휴대폰 이름").fill("시험 휴대폰");
			const videoRange = phone.waitForResponse((response) => {
				const media = new URL(response.url());
				return (
					media.origin === new URL(url).origin &&
					media.pathname === `/api/projects/${id}/media/clip` &&
					response.status() === 206 &&
					response.request().resourceType() === "media"
				);
			});
			await phone.getByRole("button", { name: "이 휴대폰 연결" }).click();
			await phone.waitForURL((u) => u.hash === `#/p/${id}`);
			await waitForDevice(host, id, "시험 휴대폰");
			// the connection belongs to its project: another project lists no phone, and a link issued for it leaves this one's alone
			expect((await listDevices(host, otherId)).length).toBe(0);
			await issueQr(host, otherId);
			expect((await listDevices(host, otherId)).length).toBe(0);
			expect((await listDevices(host, id)).map((d) => d.name)).toEqual([
				"시험 휴대폰",
			]);
			await host.getByTestId("app-settings").click();
			await host.setViewportSize({ width: 390, height: 844 });
			const sectionPicker = settings.getByTestId("settings-section-picker");
			await sectionPicker.selectOption({ label: "화면" });
			await sectionPicker.selectOption({ label: "휴대폰 연결" });
			await settings
				.getByRole("heading", { name: "Tailscale 주소로 연결" })
				.waitFor();
			await addressQr.waitFor();
			await checkWorkspaceSize(host, true);
			// reloading keeps the screen open on its section: it is in the address
			await host.reload();
			await settings.waitFor();
			expect(await sectionPicker.inputValue()).toBe("phone");
			await addressQr.waitFor();
			await host.getByTestId("settings-back").click();
			await host.getByTestId("projects-page").waitFor();
			await checkWorkspaceSize(host, false);
			await host.setViewportSize({ width: 1280, height: 800 });
			const canvas = phone.getByTestId("preview-canvas");
			await canvas.waitFor();
			// the window head's variables come from a stylesheet of their own (#2166): the phone port serves it too
			expect(
				await phone.evaluate(() =>
					getComputedStyle(document.documentElement)
						.getPropertyValue("--win-head-h")
						.trim(),
				),
			).toContain(`${chrome.head_height}px`);
			const fullscreen = phone.getByRole("button", {
				name: "전체 화면",
				exact: true,
			});
			expect(await fullscreen.isVisible()).toBe(true);
			expect(await fullscreen.isEnabled()).toBe(true);
			const inlineCanvas = await canvas.elementHandle();
			await fullscreen.tap();
			const viewport = phone.getByRole("dialog", {
				name: "전체 화면 미리보기",
			});
			await viewport.waitFor();
			for (const size of [
				{ width: 390, height: 844 },
				{ width: 844, height: 390 },
			]) {
				await phone.setViewportSize(size);
				expect(await viewport.boundingBox()).toMatchObject({
					x: 0,
					y: 0,
					...size,
				});
				expect(
					await canvas.evaluate((el, old) => el === old, inlineCanvas),
				).toBe(true);
			}
			await phone.getByTestId("fullscreen-exit").tap();
			await viewport.waitFor({ state: "hidden" });
			await phone.setViewportSize({ width: 390, height: 844 });
			const media = await videoRange;
			expect(await media.headerValue("content-type")).toMatch(/^video\/mp4/);
			expect(await media.headerValue("content-range")).toMatch(
				/^bytes \d+-\d+\/\d+$/,
			);
			await phone.waitForFunction(
				() =>
					Number(
						document.querySelector<HTMLElement>(
							'[data-testid="preview-canvas"]',
						)?.dataset.drawn,
					) > 0,
			);
			const before = await videoPixels(phone);
			expect(new Set(before).size).toBeGreaterThan(16);
			await phone.getByTestId("play-toggle").click();
			await phone.waitForFunction(
				() => {
					const metrics = document.querySelector<HTMLElement>(
						'[data-testid="preview-canvas"]',
					)?.dataset;
					return (
						Number(metrics?.drawn) > 1 &&
						Number(metrics?.audioScheduled) > 0 &&
						Number(metrics?.audioPeak) > 0
					);
				},
				undefined,
				{ timeout: 10000 },
			);
			await phone.getByTestId("play-toggle").click();
			const seek = phone.getByRole("slider", { name: "재생 위치" });
			const sliderBox = await seek.boundingBox();
			for (const control of ["timecode", "preview-fullscreen"]) {
				const box = await phone.getByTestId(control).boundingBox();
				if (!box || !sliderBox)
					throw new Error("Missing phone playback control");
				expect(box.y + box.height).toBeLessThanOrEqual(sliderBox.y);
			}
			await seek.click();
			await phone.waitForFunction(() => {
				const drawn = Number(
					document.querySelector<HTMLElement>('[data-testid="preview-canvas"]')
						?.dataset.timeUs,
				);
				return drawn >= 800_000 && drawn <= 1_200_000;
			});
			const after = await videoPixels(phone);
			expect(new Set(after).size).toBeGreaterThan(16);
			expect(
				after.filter((color, index) => color !== before[index]).length,
			).toBeGreaterThan(20);
			// this phone edits at the timeline only: the preview has no handles
			expect(await phone.locator(".canvas-overlay").count()).toBe(0);
			const timeline = phone.getByLabel("타임라인", { exact: true });
			const clip = timeline.getByRole("button", { name: /clip-a/ }).first();
			await clip.click();
			const hostSegment = editor.locator('[data-segment-id="seg-clip"]');
			await hostSegment.waitFor();
			await phone.getByTestId("mobile-delete").click();
			await hostSegment.waitFor({ state: "detached" });
			await clip.waitFor({ state: "detached" });
			await editor.getByTestId("undo").click();
			await clip.waitFor();
			await phone.reload();
			await clip.waitFor();
			const renewed = await issueQr(host, id);
			await phone.goto(renewed);
			await phone.getByLabel("휴대폰 이름").fill("다시 연결한 휴대폰");
			await phone.getByRole("button", { name: "이 휴대폰 연결" }).click();
			await phone.waitForURL((u) => u.hash === `#/p/${id}`);
			await clip.waitFor();
			const renewedDevice = await waitForDevice(host, id, "다시 연결한 휴대폰");
			// the screen has no disconnect for one project's phone (#2166): the API's revoke is the CLI's `phone revoke`
			const revoked = await hostApi(
				host,
				"DELETE",
				`/api/phone-pairing/${id}/${renewedDevice.id}`,
			);
			expect(revoked.status).toBe(200);
			expect((await listDevices(host, id)).length).toBe(0);
			const response = await context.request.get(
				new URL(`/api/projects/${id}`, url).href,
			);
			expect([401, 403]).toContain(response.status());
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90000,
);

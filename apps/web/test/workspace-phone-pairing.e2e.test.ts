import { expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serializeDocument } from "@fishcut/core/document";
import type { Page } from "playwright";
import { QRCodeSVG } from "qrcode.react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { Daemon } from "../../server/src/daemon.ts";
import { buildWeb } from "../build.ts";
import { writeFixtureProject } from "./fixture-project.ts";

async function openVideo(phone: Page, id: string) {
	await phone.locator(`button[data-project-id="${id}"]`).click();
	await phone.waitForURL(
		(url) => url.pathname === "/mobile/" && url.hash === `#/p/${id}`,
	);
	// a phone's video page (#2091): the preview and the AI, no timeline
	await phone.getByTestId("mobile-project").waitFor();
	await phone.getByTestId("preview-canvas").waitFor();
	expect(await phone.getByTestId("timeline").count()).toBe(0);
}

browserTest(
	"the same-Wi-Fi QR opens all videos without a public URL, remembers an editor bookmark and disconnects from Settings",
	async () => {
		const root = mkdtempSync("/tmp/fishcut-wifi.");
		const projectsRoot = join(root, "projects");
		const daemon = Daemon.launch({
			dataDir: root,
			projectsRoot,
			webDir: await buildWeb(join(root, "web")),
			channelSync: { auto: false },
			phoneNetwork: () => ({ address: "127.0.0.1", identity: "test Wi-Fi" }),
		});
		const browser = await openBrowser({ outDir: root });
		try {
			expect(daemon.publicUrl).toBeUndefined();
			const ids = ["Blue", "Amber"].map((name) => {
				const folder = join(projectsRoot, name);
				const doc = {
					...writeFixtureProject(folder),
					name,
					id: crypto.randomUUID(),
				};
				writeFileSync(join(folder, "document.json"), serializeDocument(doc));
				return daemon.projects.open(folder).project.id;
			});
			const host = browser.page;
			await host.goto(daemon.launchUrl);
			// a 분석 프로젝트 (#2542) is no video: the phone, which has no 영상 분석, does not list it
			const analysisId = await host.evaluate(async () => {
				const answer = await fetch("/api/projects", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						analysis: { url: "https://www.instagram.com/reel/SYNTHETIC01/" },
					}),
				});
				return (await answer.json()).project.id as string;
			});
			expect(daemon.projects.get(analysisId).id).toBe(analysisId);
			await host.getByTestId("app-settings").click();
			await host
				.getByRole("button", { name: "휴대폰 연결", exact: true })
				.click();
			const wifi = host.getByTestId("workspace-phone-pairing");
			const [issued] = await Promise.all([
				host.waitForResponse(
					(response) =>
						response.request().method() === "POST" &&
						new URL(response.url()).pathname === "/api/phone-pairing",
				),
				wifi.getByRole("button", { name: "QR 코드 발급", exact: true }).click(),
			]);
			expect(issued.ok()).toBe(true);
			const { url } = await issued.json();
			expect(new URL(url).pathname).toBe("/mobile/");
			expect(/^#\/pair\/[A-Za-z0-9_-]+$/.test(new URL(url).hash)).toBe(true);
			const qr = wifi.locator("svg").filter({
				has: host.locator("title", { hasText: "작업 공간을 여는 QR 코드" }),
			});

			await qr.waitFor();
			const expectedQR = renderToStaticMarkup(
				createElement(QRCodeSVG, { value: url, marginSize: 4 }),
			);
			expect(await qr.locator("path").last().getAttribute("d")).toBe(
				await host.evaluate(
					(markup) =>
						new DOMParser()
							.parseFromString(markup, "image/svg+xml")
							.querySelector("path:last-of-type")
							?.getAttribute("d") ?? null,
					expectedQR,
				),
			);

			const mobile = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
				hasTouch: true,
				isMobile: true,
			});
			const phone = await mobile.newPage();
			phone.setDefaultTimeout(10000);
			await phone.goto(url);
			await phone.getByLabel("휴대폰 이름").fill("테스트 폰");
			await phone.getByRole("button", { name: "이 휴대폰 연결" }).click();
			await phone.waitForURL(
				(u) => u.pathname === "/mobile/" && u.hash === "#/",
			);
			await wifi.getByText("테스트 폰", { exact: false }).first().waitFor();
			const [first, second] = ids;
			if (!first || !second) throw new Error("Missing test projects");
			await openVideo(phone, first);
			await phone.getByTestId("preview-fullscreen").click();
			await phone.getByTestId("platform-tap").click();
			await phone.waitForFunction(
				() =>
					Number(
						document.querySelector<HTMLElement>(
							'[data-testid="preview-canvas"]',
						)?.dataset.timeUs,
					) > 0,
			);
			await phone.getByTestId("platform-close").click();
			await phone.getByTestId("back-to-projects").click();
			await openVideo(phone, second);
			const bookmark = phone.url();
			await phone.reload();
			await phone.getByTestId("preview-canvas").waitFor();
			expect(phone.url()).toBe(bookmark);
			const list = await mobile.newPage();
			await list.goto(new URL("/mobile/#/videos", bookmark).href);
			await list.locator(`button[data-project-id="${second}"]`).waitFor();
			expect(await list.locator("button[data-project-id]").count()).toBe(2);
			// Keep the listener reachable while checking the disconnected browser.
			await wifi.getByRole("button", { name: /QR 코드 발급/ }).click();
			await wifi.getByRole("button", { name: "연결 해제" }).click();
			await wifi.getByText("연결된 휴대폰이 없습니다.").waitFor();
			const registered = await host.request.get(
				new URL("/api/phone-pairing", host.url()).href,
			);
			expect((await registered.json()).devices).toEqual([]);
			const access = await mobile.request.get(
				new URL("/api/projects", bookmark).href,
			);
			expect(access.status()).toBe(401);
			const alert = phone
				.getByRole("alert")
				.filter({ hasText: /휴대폰.*연결/ });
			await alert.waitFor();
			await phone.getByTestId("preview-canvas").waitFor({ state: "detached" });
			await list.getByTestId("list-error").waitFor();
			expect(await list.locator("button[data-project-id]").count()).toBe(0);
			await phone.reload();
			await alert.waitFor();
			expect(await phone.getByTestId("preview-canvas").count()).toBe(0);
			await list.reload();
			await list.getByTestId("list-error").waitFor();
			expect(await list.locator("button[data-project-id]").count()).toBe(0);
			await mobile.close();
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	90000,
);

import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { mobileRoute } from "../src/app/MobileWorkspace.tsx";

test("workspace mobile bookmarks and invitations have separate routes", () => {
	const ticket = "ab".repeat(32);
	expect(mobileRoute(`#/pair/${ticket}`)).toEqual({ page: "pair", ticket });
	expect(mobileRoute("#/p/%ED%8E%B8%EC%A7%91%201")).toEqual({
		page: "editor",
		projectId: "편집 1",
	});
	for (const home of ["", "#/"])
		expect(mobileRoute(home)).toEqual({ page: "home" });
	expect(mobileRoute("#/videos")).toEqual({ page: "videos" });
	for (const bad of [
		"#/p/%",
		"#/p/%2e%2e",
		`#/pair/project/${ticket}`,
		"#/settings",
	])
		expect(mobileRoute(bad).page).toBe("invalid");
});

browserTest(
	"an address from before the home begins at the home, and all videos scrolls to later projects on a landscape phone",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "mobile-workspace-list."));
		const browser = await openBrowser({
			outDir: tmp,
			viewport: { width: 844, height: 390 },
		});
		try {
			const dir = await buildWeb(join(tmp, "web"));
			const origin = "http://workspace.test";
			const projects = Array.from({ length: 32 }, (_, n) => ({
				id: `p-${n}`,
				name: `영상 ${n}`,
				revision: 0,
			}));
			await browser.page.route(`${origin}/**`, async (route) => {
				const path = new URL(route.request().url()).pathname;
				if (path === "/health")
					return route.fulfill({ json: { public_url: null } });
				if (path === "/api/projects")
					return route.fulfill({ json: { ok: true, projects } });
				return route.fulfill({
					path: join(dir, path === "/mobile/" ? "index.html" : path.slice(1)),
				});
			});
			await browser.page.goto(`${origin}/mobile/#/videos`);
			await browser.page.getByTestId("phone-home").waitFor();
			expect(new URL(browser.page.url()).hash).toBe("#/");
			await browser.page.getByRole("button", { name: "모두 보기" }).click();
			await browser.page.getByTestId("projects-page").waitFor();
			// a wall the person went to is still there when the page is loaded again
			await browser.page.reload();
			await browser.page.getByTestId("projects-page").waitFor();
			expect(new URL(browser.page.url()).hash).toBe("#/videos");
			const videos = browser.page.locator("button[data-project-id]");
			await videos.last().waitFor();
			expect(await videos.count()).toBe(projects.length);
			const inSight = () =>
				videos.last().evaluate((el) => {
					const { top, bottom } = el.getBoundingClientRect();
					return top < innerHeight && bottom <= innerHeight;
				});
			expect(await inSight()).toBe(false);
			await videos.first().hover();
			await browser.page.mouse.wheel(0, 10000);
			await until(inSight, "the last video is scrolled to");
			// the wall scrolls inside the page: its head, with the way back, stays where it is
			const back = await browser.page
				.getByRole("button", { name: "뒤로" })
				.boundingBox();
			expect(back?.y).toBeGreaterThanOrEqual(0);
		} finally {
			await browser.close();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	30000,
);

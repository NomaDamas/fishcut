// Exercise the real web app, Pi session and isolated daemon. Only the desktop
// folder picker/IPC transport and loopback model provider are stand-ins.
import { expect } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { BUNDLED_TEMPLATES } from "@fishcut/core/templates";
import type { Locator, Page } from "playwright";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

const name = "story-board";
const template = "my-frame";
const marker = "Use the blue bench as the opening shot.";
const reply = "파란 벤치로 시작할게요.";
const remoteHost = "fishcut-remote.test";

function localModel(pi: string, requests: string[]) {
	const endpoint = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			if (
				req.method !== "POST" ||
				new URL(req.url).pathname !== "/v1/chat/completions"
			)
				return new Response(null, { status: 404 });
			requests.push(await req.text());
			const chunk = (delta: object, finish_reason: string | null) =>
				`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			return new Response(
				chunk({ role: "assistant", content: reply }, null) +
					chunk({}, "stop") +
					"data: [DONE]\n\n",
				{ headers: { "Content-Type": "text/event-stream" } },
			);
		},
	});
	mkdirSync(pi);
	writeFileSync(
		join(pi, "models.json"),
		JSON.stringify({
			providers: {
				local: {
					baseUrl: `${endpoint.url.origin}/v1`,
					api: "openai-completions",
					apiKey: "fixture",
					models: [{ id: "fixture" }],
				},
			},
		}),
	);
	writeFileSync(
		join(pi, "settings.json"),
		JSON.stringify({ defaultProvider: "local", defaultModel: "fixture" }),
	);
	return endpoint;
}

async function mockDesktop(page: Page, daemon: DaemonSession, root: string) {
	const folder = join(root, name);
	mkdirSync(join(folder, "references"), { recursive: true });
	writeFileSync(
		join(folder, "SKILL.md"),
		`---\nname: ${name}\ndescription: 첫 장면 구상\n---\n${marker}\n`,
	);
	writeFileSync(join(folder, "references", "framing.md"), "Wide shot.");
	const calls: string[] = [];
	let cancel = true;
	await page.exposeFunction(
		"mockSkillAction",
		async (action: string, skill?: string) => {
			calls.push(action);
			if (action === "install" && cancel) {
				cancel = false;
				return { ok: false, canceled: true };
			}
			if (
				action !== "install" &&
				(skill !== name || !["enable", "disable", "remove"].includes(action))
			)
				throw new Error("Unexpected skill action");
			return daemon.socketJson(`/api/skills/${action}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(
					action === "install" ? { folder } : { name: skill },
				),
			});
		},
	);
	await page.addInitScript(() => {
		window.fishcutDesktop = {
			skillAction: Reflect.get(window, "mockSkillAction"),
		};
	});
	return calls;
}

/** The picture inside `place` is the expected file and the browser really decoded it. */
async function loadedPoster(place: Locator, address: string) {
	const img = place.locator(".style-poster img");
	await img.waitFor();
	expect(await img.getAttribute("src")).toStartWith(address);
	await until(
		() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth > 0),
		`${address} loaded`,
	);
}

/** A person's own template skill that brings its poster, installed the way the CLI does. */
async function installTemplate(daemon: DaemonSession, root: string) {
	const dir = join(root, template);
	const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === "letterbox");
	const style = BUNDLED_TEMPLATES.styles.find((s) => s.id === "dev-demo");
	for (const kind of ["frames", "styles", "posters"])
		mkdirSync(join(dir, "assets", kind), { recursive: true });
	writeFileSync(
		join(dir, "SKILL.md"),
		`---\nname: ${template}\ndescription: 직접 만든 틀\n---\n`,
	);
	writeFileSync(
		join(dir, "assets/frames", `${template}.json`),
		JSON.stringify({
			...frame,
			id: template,
			label: "내 틀",
			default_style: "my-style",
		}),
	);
	writeFileSync(
		join(dir, "assets/styles/my-style.json"),
		JSON.stringify({ ...style, id: "my-style", frame: template }),
	);
	copyFileSync(
		join(PROGRAM_ROOT, "packages/core/templates/posters/tips.jpg"),
		join(dir, "assets/posters/my-style.jpg"),
	);
	await daemon.socketJson("/api/skills/install", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ folder: dir }),
	});
}

async function capture(page: Page, stage: string) {
	const out = process.env.FISHCUT_E2E_OUT;
	if (!out) return;
	for (const colorScheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme });
		await page.locator(`html[data-theme="${colorScheme}"]`).waitFor();
		await page.screenshot({
			path: join(out, `skills-${stage}-${colorScheme}.png`),
			animations: "disabled",
		});
	}
	await page.emulateMedia({ colorScheme: "light" });
}

async function manageSkills(
	page: Page,
	calls: string[],
	requests: string[],
	baseCount: number,
) {
	const ui = (id: string) => page.getByTestId(id);
	const row = ui(`skill-row-${name}`);
	const search = ui("skill-search");
	const head = ui("ai-hero").getByTestId("ai-skill-picker");
	const count = async (n: number) =>
		until(
			async () => (await head.textContent())?.trim() === `스킬 ${n}`,
			`active skill count ${n}`,
		);
	const back = ui("settings-back");
	const checkContent = async () => {
		await ui("skill-content").filter({ hasText: marker }).waitFor();
		expect(await ui("skill-detail").innerText()).toContain(
			"references/framing.md",
		);
	};
	await count(baseCount);
	await ui("app-settings").click();
	await ui("settings-section-skills").click();
	await ui("skills-settings").waitFor();
	await loadedPoster(ui("skill-row-canvas"), "/posters/explainer.jpg");
	await loadedPoster(ui(`skill-row-${template}`), "/api/skills/poster?");
	await capture(page, "settings");
	const install = ui("skill-install");
	await install.click();
	await until(
		async () => calls.length === 1 && (await install.isEnabled()),
		"folder picker canceled",
	);
	expect(await row.count()).toBe(0);
	await install.click();
	await row.waitFor();
	expect(calls).toEqual(["install", "install"]);
	// instructions only: the skill icon in the poster's place
	expect(await row.locator("img, .frame-poster").count()).toBe(0);
	expect(await row.getByTestId("skill-poster").locator("svg").count()).toBe(1);
	await search.fill("첫 장면 구상");
	await row.waitFor();
	expect(await ui("skill-row-canvas").count()).toBe(0);
	await row.click();
	await checkContent();
	expect(await ui("skill-styles").count()).toBe(0);
	await capture(page, "custom");
	await ui("skill-toggle").click();
	await ui("skill-toggle").filter({ hasText: "사용하기" }).waitFor();
	await back.click();
	await count(baseCount);
	await head.click();
	const list = ui("ai-skill-list");
	await list.getByRole("option").first().waitFor();
	expect(await list.getByRole("option", { name: `@${name}` }).count()).toBe(0);
	await page.keyboard.press("Escape");
	await ui("app-settings").click();
	await row.click();
	await ui("skill-toggle").click();
	await ui("skill-toggle").filter({ hasText: "사용 중지" }).waitFor();
	expect(calls).toEqual(["install", "install", "disable", "enable"]);
	await back.click();
	await count(baseCount + 1);
	await checkPrompt(page, requests);
	await ui("ai-skills-read")
		.getByRole("button", { name: `@${name}` })
		.click();
	await checkContent();
	await ui("skill-remove").click();
	await ui("skill-remove-confirm").waitFor();
	await page.keyboard.press("Escape");
	await ui("skill-remove-confirm").waitFor({ state: "hidden" });
	expect(calls).not.toContain("remove");
	await ui("skill-remove").click();
	await ui("skill-remove-confirm").click();
	await search.waitFor();
	await row.waitFor({ state: "detached" });
	expect(calls).toEqual(["install", "install", "disable", "enable", "remove"]);
	await back.click();
	await count(baseCount);
	const source = page
		.getByRole("button", { name: "canvas 스킬 보기", exact: true })
		.first();
	await source.hover();
	await capture(page, "card-source");
	await source.click();
	await ui("skill-detail")
		.filter({ hasText: "assets/frames/canvas.json" })
		.waitFor();
	expect(await ui("skill-content").innerText()).toContain("name: canvas");
	await capture(page, "detail");
	await ui("skill-back").click();
	await ui("skill-row-letterbox").click();
	const styles = ui("skill-styles").getByRole("listitem");
	await styles.first().waitFor();
	expect(await styles.count()).toBe(4);
	for (const style of ["dev-demo", "twist-tale"])
		await loadedPoster(
			ui("skill-styles").locator(`[data-style="${style}"]`),
			`/posters/${style}.jpg`,
		);
	expect(await ui("skill-styles").innerText()).toContain("반전 썰");
	await capture(page, "styles");
	await page.setViewportSize({ width: 390, height: 844 });
	await ui("skill-content").waitFor();
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= innerWidth,
		),
	).toBe(true);
	await capture(page, "detail-narrow");
}

async function checkPrompt(page: Page, requests: string[]) {
	const hero = page.getByTestId("ai-hero");
	const field = hero.getByRole("textbox", { name: "프롬프트" });
	const picker = hero.getByTestId("ai-skill-picker");
	const options = page.getByTestId("ai-skill-list");
	const suggestion = options.getByRole("option", { name: new RegExp(name) });
	await picker.click();
	await page.getByRole("searchbox", { name: "스킬 검색" }).fill("첫 장면 구상");
	await suggestion.waitFor();
	await suggestion.click();
	expect((await field.inputValue()).trim()).toBe(`@${name}`);
	// Escape keeps the draft. Tab accepts a non-default choice at the caret without sending.
	await field.fill("시작  끝");
	await field.evaluate((el) =>
		(el as HTMLTextAreaElement).setSelectionRange(3, 3),
	);
	await field.pressSequentially("@");
	await options.waitFor();
	await field.press("Escape");
	await options.waitFor({ state: "hidden" });
	expect(await field.inputValue()).toBe("시작 @ 끝");
	await field.press("Backspace");
	await field.pressSequentially("@");
	const next = options.getByRole("option").nth(1);
	await next.waitFor();
	const label = await next.getAttribute("aria-label");
	await field.press("ArrowDown");
	expect(await next.getAttribute("aria-selected")).toBe("true");
	await field.press("Tab");
	expect(await field.inputValue()).toBe(`시작 ${label} 끝`);
	expect(requests).toHaveLength(0);
	await field.fill("장면을 ");
	await field.pressSequentially("@stor");
	await suggestion.waitFor();
	expect(await options.getByRole("option").count()).toBe(1);
	await capture(page, "mention");
	await field.dispatchEvent("compositionstart");
	await field.dispatchEvent("keydown", {
		key: "Enter",
		code: "Enter",
		isComposing: true,
		keyCode: 229,
	});
	expect(await field.inputValue()).toBe("장면을 @stor");
	expect(requests).toHaveLength(0);
	await field.dispatchEvent("compositionend");
	await suggestion.waitFor();
	await field.press("Enter");
	await until(
		async () => (await field.inputValue()).trim() === `장면을 @${name}`,
		"Enter inserts the mention",
	);
	expect(requests).toHaveLength(0);
	// An ordinary social handle at the end must not trap Enter in an empty menu.
	await field.pressSequentially(" @no-such-handle");
	await page.getByText("일치하는 스킬이 없습니다.").waitFor();
	expect(await options.getByRole("option").count()).toBe(0);
	await field.press("Enter");
	await hero.getByRole("log").getByText(reply).waitFor({ timeout: 20000 });
	expect(requests).toHaveLength(1);
	expect(requests[0]).toContain(marker);
	expect(requests[0]).toContain("@no-such-handle");
	expect(await hero.getByTestId("ai-skills-read").innerText()).toContain(name);
	await capture(page, "receipt");
}

browserTest(
	"local skills in settings, templates and Pi use one catalog and stay off the remote address",
	async () => {
		const root = mkdtempSync("/tmp/fc-skills-ui.");
		const pi = join(root, "pi");
		const requests: string[] = [];
		const model = localModel(pi, requests);
		let daemon: DaemonSession | undefined;
		let browser: BrowserSession | undefined;
		try {
			daemon = await startDaemon({
				attach: false,
				cmd: `env -i PATH="$PATH" HOME="$HOME" FISHCUT_PROJECTS_DIR="$FISHCUT_PROJECTS_DIR" FISHCUT_EXIT_WITH_PID="$FISHCUT_EXIT_WITH_PID" PI_CODING_AGENT_DIR="$PI_CODING_AGENT_DIR" PI_OFFLINE=1 FISHCUT_API_FAKE_ONLY=1 FISHCUT_KEY_STORE=memory FISHCUT_WEB_DIR="$FISHCUT_WEB_DIR" FISHCUT_PUBLIC_URL=http://${remoteHost}:{port} bun apps/web/test/phone-pairing-daemon.ts {data} {socket} {port}`,
				env: {
					HOME: root,
					PI_CODING_AGENT_DIR: pi,
					FISHCUT_WEB_DIR: await buildWeb(join(root, "web")),
				},
			});
			browser = await openBrowser({
				outDir: process.env.FISHCUT_E2E_OUT ?? join(root, "screens"),
				viewport: { width: 1440, height: 900 },
				args: [`--host-resolver-rules=MAP ${remoteHost} 127.0.0.1`],
			});
			const { page } = browser;
			const calls = await mockDesktop(page, daemon, root);
			await installTemplate(daemon, root);
			await page.goto(await daemon.launchUrl());
			await page.getByTestId("ai-hero").waitFor();
			const initial = (await daemon.socketJson("/api/skills")) as {
				skills: unknown[];
			};
			await manageSkills(page, calls, requests, initial.skills.length);
			const remote = await browser.context.newPage();
			const localCalls: string[] = [];
			remote.on("request", (r) => {
				if (
					r.url().includes("/api/skills") ||
					r.url().includes("templates?skills")
				)
					localCalls.push(r.url());
			});
			await remote.goto(`http://${remoteHost}:${daemon.port}/#/videos`);
			await remote.getByTestId("projects-page").waitFor();
			expect(await remote.getByTestId("ai-skill-picker").count()).toBe(0);

			await remote.goto(
				`http://${remoteHost}:${daemon.port}/#/videos?settings=skills`,
			);
			await remote.getByTestId("settings-view").waitFor();
			expect(
				await remote
					.getByTestId("settings-content")
					.getAttribute("data-section"),
			).toBe("appearance");
			expect(await remote.getByTestId("settings-section-skills").count()).toBe(
				0,
			);
			expect(localCalls).toEqual([]);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			model.stop(true);
			rmSync(root, { recursive: true, force: true });
		}
	},
	90000,
);

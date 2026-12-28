// Real headless Chromium through Playwright's library (the `@playwright/test` runner needs Node; the library
// runs under bun). Pinned in the root package.json.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	type Browser,
	type BrowserContext,
	chromium,
	type Locator,
	type Page,
} from "playwright";

export interface BrowserSession {
	browser: Browser;
	context: BrowserContext;
	page: Page;
	chromiumVersion: string;
	/** Console errors, uncaught page errors and HTTP answers >= 400, in order. A step fails on a new one. */
	errors: string[];
	/** Full-page screenshot into the output folder; returns its path. */
	shot(name: string, page?: Page): Promise<string>;
	close(): Promise<void>;
}

export interface OpenOptions {
	outDir: string;
	viewport?: { width: number; height: number };
	locale?: string;
	/** Default timeout of Playwright's own waits, ms. */
	timeoutMs?: number;
	/** More Chromium switches, e.g. `--host-resolver-rules` to reach the daemon by a remote name. */
	args?: string[];
}

export async function openBrowser(
	options: OpenOptions,
): Promise<BrowserSession> {
	mkdirSync(options.outDir, { recursive: true });
	const browser = await chromium.launch({
		headless: true,
		args: [
			"--autoplay-policy=no-user-gesture-required",
			...(options.args ?? []),
		],
	});
	const context = await browser.newContext({
		viewport: options.viewport ?? { width: 1280, height: 800 },
		locale: options.locale ?? "ko-KR",
	});
	context.setDefaultTimeout(options.timeoutMs ?? 10_000);
	const errors: string[] = [];
	context.on("console", (message) => {
		// a failed resource's line names no address; its location does (the resource itself), so it is kept
		if (message.type() !== "error") return;
		const at = message.location().url;
		errors.push(
			`console: ${message.text()}${at ? ` at ${new URL(at).pathname}` : ""}`,
		);
	});
	context.on("page", (page) => {
		page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
	});
	context.on("response", (response) => {
		if (response.status() >= 400)
			errors.push(
				`http ${response.status()}: ${new URL(response.url()).pathname}`,
			);
	});
	const page = await context.newPage();
	return {
		browser,
		context,
		page,
		chromiumVersion: browser.version(),
		errors,
		shot: async (name, target = page) => {
			const path = join(options.outDir, name);
			await target.screenshot({ path, fullPage: true });
			return path;
		},
		close: async () => {
			await browser.close().catch(() => {});
		},
	};
}

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

/**
 * Drags the middle of `target` by (dx, dy) CSS pixels with real mouse events (down, several moves, up), the way a
 * person drags a clip. Returns the box before and after.
 */
export async function drag(
	page: Page,
	target: Locator,
	by: { dx: number; dy?: number },
	steps = 12,
): Promise<{ from: Box; to: Box }> {
	const from = await target.boundingBox();
	if (!from)
		throw new Error("drag: the target has no box (is it on the page?)");
	const x = from.x + from.width / 2;
	const y = from.y + from.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + by.dx, y + (by.dy ?? 0), { steps });
	await page.mouse.up();
	const to = await target.boundingBox();
	if (!to) throw new Error("drag: the target is gone after the drag");
	return { from, to };
}

/** Polls `read` until it returns something truthy; the thrown error names what was awaited. */
export async function until<T>(
	read: () => Promise<T | undefined | false | null>,
	what: string,
	ms = 5000,
): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const value = await read().catch(() => undefined);
		if (value) return value;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(50);
	}
}

// The remote address (Tailscale, #1637) for the browser tests: a daemon in this process that answers to a remote name, a
// faked Tailscale lookup with one device of the Mac's own login, and a Chromium that reaches the daemon by that name
// (`--host-resolver-rules`), so every request carries the public Host the way Tailscale Serve hands it over.
// Synthetic values only: no real login, device or address of a tailnet appears in this repository.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DiscoveryRegistry } from "@fishcut/core/discovery";
import { serializeDocument } from "@fishcut/core/document";
import type { BrowserContext, Page } from "playwright";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { freePort } from "../../../scripts/test-port.ts";
import { Daemon } from "../../server/src/daemon.ts";
import type { TailnetDevice } from "../../server/src/tailnet-lookup.ts";
import type { ThumbnailFetchOptions } from "../../server/src/thumbnail-fetcher.ts";
import { buildWeb } from "../build.ts";
import { writeFixtureProject } from "./fixture-project.ts";

export const REMOTE_NAME = "fishcut-remote.test";
export const OWNER = "owner@example.com";
export const DEVICE: TailnetDevice = {
	id: "nPhoneTest1CNTRL",
	name: "test-phone",
	login: OWNER,
};
export const DEVICE_ADDRESS = "100.64.0.11";
/** What Tailscale Serve adds to a request from a user of the tailnet (and never to a Funnel request). */
export const TAILNET = {
	"Tailscale-User-Login": OWNER,
	"X-Forwarded-For": DEVICE_ADDRESS,
};
/** What `tailscale whois` and `status` would say: this Mac's login owns the one device that asks. */
export const fakeTailnet = {
	owner: async () => OWNER,
	whois: async (address: string) =>
		address === DEVICE_ADDRESS ? DEVICE : undefined,
};
/** A phone, as Playwright makes one: 390 wide, a finger, no mouse. */
export const PHONE = {
	viewport: { width: 390, height: 844 },
	hasTouch: true,
	isMobile: true,
	locale: "ko-KR",
};

/** The requests of these pages that the daemon refused (403). */
export function watchRefused(context: BrowserContext, refused: string[]): void {
	context.on("response", (r) => {
		if (r.status() === 403)
			refused.push(`${r.request().method()} ${new URL(r.url()).pathname}`);
	});
}

/**
 * A stand-in for the on-screen keyboard, which headless Chromium has not. As an iPhone's, it covers the foot of the window and
 * only `visualViewport` says so. To be put in before the page loads; the answer raises it so many pixels high, 0 takes it away.
 */
export async function standInKeyboard(
	context: BrowserContext,
): Promise<(page: Page, height: number) => Promise<void>> {
	await context.addInitScript(() => {
		const view = Object.assign(new EventTarget(), {
			keyboard: 0,
			scale: 1,
			offsetTop: 0,
			offsetLeft: 0,
			pageTop: 0,
			pageLeft: 0,
		});
		Object.defineProperties(view, {
			width: { get: () => window.innerWidth },
			height: { get: () => window.innerHeight - view.keyboard },
		});
		Object.defineProperty(window, "visualViewport", { value: view });
	});
	return (page, height) =>
		page.evaluate((keyboard) => {
			const view = window.visualViewport;
			if (!view) throw new Error("no visual viewport");
			Object.assign(view, { keyboard });
			view.dispatchEvent(new Event("resize"));
		}, height);
}

/** `doc` is the fixture project; every name of `videos` is one more project like it. */
export async function remoteSetup({
	videos = [],
	seed,
	discovery,
	thumbnailFetch,
	env = {},
}: {
	videos?: readonly string[];
	/** Writes into the data folder before the daemon reads it. */
	seed?(dataDir: string): void;
	/** The search providers, instead of the real ones. */
	discovery?: DiscoveryRegistry;
	/** What fetches the pictures of TikTok and Instagram cards; without it none is fetched. */
	thumbnailFetch?: ThumbnailFetchOptions;
	/** More of the daemon's environment, its workers' too, until close. */
	env?: Readonly<Record<string, string>>;
} = {}) {
	const tmp = mkdtempSync("/tmp/fishcut-remote.");
	const projectsRoot = join(tmp, "projects");
	const doc = writeFixtureProject(join(projectsRoot, "remote"));
	const more = videos.map((name, n) => {
		const folder = join(projectsRoot, `video-${n}`);
		const copy = {
			...writeFixtureProject(folder),
			id: crypto.randomUUID(),
			name,
		};
		writeFileSync(join(folder, "document.json"), serializeDocument(copy));
		return copy;
	});
	const dataDir = join(tmp, "data");
	seed?.(dataDir);
	const webDir = await buildWeb(join(tmp, "web"));
	// chosen right before the daemon listens on it: while the build runs, another program could take the port
	const port = freePort();
	const origin = `http://${REMOTE_NAME}:${port}`;
	// this process is the daemon: no keychain, no real provider calls
	const saved: [string, string | undefined][] = [];
	for (const [name, value] of Object.entries({
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_API_FAKE_ONLY: "1",
		...env,
	})) {
		saved.push([name, process.env[name]]);
		process.env[name] = value;
	}
	const socket = join(tmp, "d.sock");
	const daemon = Daemon.launch({
		dataDir,
		socket,
		port,
		publicUrl: origin,
		projectsRoot,
		webDir,
		channelSync: { auto: false },
		tailnet: fakeTailnet,
		...(discovery && { discoveryRegistry: discovery }),
		...(thumbnailFetch && { thumbnailFetch }),
	});
	const browser = await openBrowser({
		outDir: tmp,
		args: [`--host-resolver-rules=MAP ${REMOTE_NAME} 127.0.0.1`],
	});
	return {
		doc,
		videos: more,
		origin,
		/** This Mac's own way in, past the remote list. */
		socket,
		daemon,
		browser,
		async close() {
			await browser.close();
			await daemon.stop();
			for (const [name, value] of saved)
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			rmSync(tmp, { recursive: true, force: true });
		},
	};
}

import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildPublishingMetricsRead,
	type MetricSnapshot,
	type PublishRecord,
} from "@fishcut/core/publishing";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { pickChannel } from "./metrics-picks.ts";

const date = (day: number) =>
	`2026-03-${String(day).padStart(2, "0")}T08:12:31Z`;
const accounts = ["studio", "archive"].map((id, i) => ({
	id,
	name: `Channel ${id}`,
	platform: "youtube" as const,
	connected: true,
	createdAt: date(1 + i),
	connectedAt: date(3 + i),
}));
const records: PublishRecord[] = accounts.map((c, i) => ({
	id: `post-${c.id}`,
	project: "/fixture",
	channelId: c.id,
	platform: c.platform,
	filename: "short.mp4",
	sha256: "f".repeat(64),
	bytes: 1,
	title: `Video ${i}`,
	privacy: "public",
	postId: `video-${i}`,
	status: "complete",
	approval: "fixture",
	createdAt: date(5 + i),
}));
const readings: Record<string, MetricSnapshot[]> = Object.fromEntries(
	records.map((r, i) => [
		r.id,
		[
			{
				recordId: r.id,
				platform: r.platform,
				fetchedAt: date(7 + i),
				values: { views: i + 11 },
				gaps: [],
			},
		],
	]),
);
function metrics(importedAt: string | undefined, owner: string) {
	return buildPublishingMetricsRead(accounts, records, readings, {
		version: 1,
		...(importedAt ? { importedAt } : {}),
		channels: [
			{
				channelId: owner,
				videos: [],
				stats: [{ fetchedAt: date(9), followers: 24 }],
				sync: {
					attemptedAt: date(14),
					syncedAt: date(13),
					listed: 1,
					added: 0,
				},
				errors: [],
			},
		],
		unmapped: [],
	});
}

// #1216, 71b8e6e61. The chosen channel's sync row dates the analysis import only for a channel included in it (#2197: the
// 관리 tab that held it is gone; a channel outside the import shows no time).
browserTest(
	"a chosen channel shows its analysis import time independently of publication, observation and sync times",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcut-import-time-"));
		let daemon: DaemonSession | undefined, browser: BrowserSession | undefined;
		try {
			daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
					FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
					PI_CODING_AGENT_DIR: join(tmp, "pi"),
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_KEYCHAIN_SERVICE: `fishcut-test-imported-at-${crypto.randomUUID()}`,
					FISHCUT_API_FAKE_ONLY: "1",
				},
			});
			browser = await openBrowser({ outDir: join(tmp, "screens") });
			const { page } = browser;
			let response = buildPublishingMetricsRead(accounts, records, readings);
			await page.route("**/api/publishing/metrics*", (route) =>
				route.fulfill({ json: response }),
			);
			await page.goto(await daemon.launchUrl());
			for (const time of [
				undefined,
				"2026-02-28T15:00:07Z",
				"2026-04-01T03:17:43Z",
			]) {
				const display = time
					? await page.evaluate(
							(iso) => new Date(iso).toLocaleString("ko-KR"),
							time,
						)
					: "없음";
				for (const owner of accounts) {
					response = metrics(time, owner.id);
					if (new URL(page.url()).hash === "#/metrics") await page.reload();
					else await page.goto(`${daemon.url}/#/metrics`);
					for (const channel of accounts) {
						await pickChannel(page, channel.id);
						const shown = page.getByTestId("metrics-imported-at");
						if (channel.id === owner.id && time) {
							await shown.waitFor();
							expect(
								await shown.innerText(),
								`analysis owner ${owner.id}, selected ${channel.id}, import ${time}`,
							).toBe(`채널 분석 가져온 시각 ${display}`);
						} else
							expect(
								await shown.count(),
								`analysis owner ${owner.id}, selected ${channel.id}, import ${time ?? "absent"}`,
							).toBe(0);
					}
				}
			}
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90_000,
);

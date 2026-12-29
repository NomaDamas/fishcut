// The reference download scenario (#904, glossary 내려받기) on a real daemon (with the fake download provider: no
// network, no yt-dlp; it "downloads" a generated 3-second video) and a real headless Chromium. A blank project.
//   reference-download: the 레퍼런스 panel shows the rights notice; a pasted link and 내려받기 add one reference
//     asset (one system entry, no track) with the source facts on it, the panel shows them on its card and under it
//   reference-download-failed: a link the site refuses shows the error and changes nothing
//   reference-download-cancel: 멈추기 stops a running download: no reference, no file
// Judgements read the daemon's document. reference-download.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	type Snapshot,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface ReferenceDownloadScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
}

export const DOWNLOAD_LINK = "https://example.com/watch?v=abc";

export async function runReferenceDownloadScenario(
	o: ReferenceDownloadScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	let dir = "";
	let ref = "";
	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	const imported = () => {
		const folder = join(dir, "media/imported");
		return existsSync(folder) ? readdirSync(folder) : [];
	};

	return runScenario({
		name: "reference-download",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					({ id, path: dir } = await createProject(ctx, ""));
					const s = await settledScreen(ctx.page, o.daemon, id);
					return `blank project ${dir}, revision ${s.project.revision}`;
				},
			},
			{
				id: "reference-download",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					await page.getByTestId("rail-reference").click();
					await page.getByTestId("references").waitFor();
					const notice = (
						await page.getByTestId("reference-rights").textContent()
					)?.trim();
					assert.ok(notice?.includes("분석용"), `notice: ${notice}`);
					assert.ok(notice?.includes("내보내는 영상에 들어가지 않습니다"));
					assert.equal(
						await page.getByTestId("reference-download").isDisabled(),
						true,
						"no link, no 내려받기",
					);
					await page.getByTestId("reference-url").fill(DOWNLOAD_LINK);
					await page.getByTestId("reference-download").click();
					const s1 = await wait(
						(x) => x.doc.assets.some((m) => m.kind === "reference"),
						"a reference asset in the document",
						30_000,
					);
					const asset = s1.doc.assets.find((m) => m.kind === "reference");
					assert.ok(asset);
					ref = asset.id;
					assert.deepEqual(
						{
							source_url: asset.props.source_url,
							title: asset.props.title,
							uploader: asset.props.uploader,
							channel: asset.props.channel,
							upload_date: asset.props.upload_date,
							view_count: asset.props.view_count,
							downloaded_with: asset.props.downloaded_with,
						},
						{
							source_url: DOWNLOAD_LINK,
							title: "Fake 쇼츠 제목",
							uploader: "Fake Uploader",
							channel: "Fake Channel",
							upload_date: "2026-11-01",
							view_count: 12345,
							downloaded_with: "fake-download 0.0-fake",
						},
					);
					assert.equal(asset.name, "Fake 쇼츠 제목");
					assert.deepEqual(s1.doc.tracks, s0.doc.tracks, "no track or segment");
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					assert.deepEqual(
						{
							label: s1.project.undo.at(-1)?.label,
							actor: s1.project.undo.at(-1)?.actor,
						},
						{ label: "레퍼런스 내려받기", actor: "system" },
					);
					await settledScreen(page, o.daemon, id);
					const card = page.getByTestId("reference-card");
					await card.waitFor();
					assert.equal(await card.getAttribute("data-reference-id"), ref);
					await until(
						async () =>
							(await page
								.getByTestId("reference-download-status")
								.textContent()) === "내려받음",
						"the panel to report the download",
					);
					assert.equal(
						await page.getByTestId("reference-url").inputValue(),
						"",
						"the link field is cleared",
					);
					const shown = async (key: string) =>
						(
							await page
								.getByTestId(`reference-source-${key}`)
								.locator("dd")
								.textContent()
						)?.trim();
					const cardText = async (part: string) =>
						(await card.getByTestId(`reference-${part}`).textContent())?.trim();
					assert.equal(await cardText("title"), "Fake 쇼츠 제목");
					assert.equal(await cardText("channel"), "Fake Channel");
					assert.equal(
						await card.getByTestId("reference-link").getAttribute("href"),
						DOWNLOAD_LINK,
					);
					assert.equal(await shown("upload_date"), "2026-11-01");
					assert.equal(await shown("view_count"), "12,345");
					assert.equal(
						await shown("downloaded_with"),
						"fake-download 0.0-fake",
					);
					return `${ref} downloaded from ${DOWNLOAD_LINK}: one system entry, tracks unchanged, facts shown on the card and under it`;
				},
			},
			{
				id: "reference-download-failed",
				async run(ctx) {
					const { page } = ctx;
					const before = await snap();
					const files = imported();
					await page
						.getByTestId("reference-url")
						.fill("https://example.com/fail");
					await page.getByTestId("reference-download").click();
					await until(
						async () =>
							(
								(await page
									.getByTestId("reference-download-status")
									.textContent()) ?? ""
							).includes("Video unavailable"),
						"the panel to show why the download failed",
						30_000,
					);
					const after = await snap();
					assert.equal(
						after.hash,
						before.hash,
						"a failed download edits nothing",
					);
					assert.deepEqual(imported(), files);
					return "the site's refusal is shown in the panel; the document and the folder are unchanged";
				},
			},
			{
				id: "reference-download-cancel",
				async run(ctx) {
					const { page } = ctx;
					const before = await snap();
					const files = imported();
					await page
						.getByTestId("reference-url")
						.fill("https://example.com/slow");
					await page.getByTestId("reference-download").click();
					const stop = page.getByTestId("reference-download-cancel");
					await stop.waitFor();
					await until(
						async () =>
							(
								(await page
									.getByTestId("reference-download-status")
									.textContent()) ?? ""
							).includes("%"),
						"the panel to report progress",
					);
					await stop.click();
					await until(
						async () =>
							(await page
								.getByTestId("reference-download-status")
								.textContent()) === "멈췄습니다",
						"the panel to report the stop",
						20_000,
					);
					await page.getByTestId("reference-download").waitFor();
					const after = await snap();
					assert.equal(
						after.hash,
						before.hash,
						"a stopped download edits nothing",
					);
					assert.deepEqual(imported(), files);
					return "멈추기 stopped the download: no new reference, no new file";
				},
			},
		],
	});
}

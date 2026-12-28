import { expect } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import {
	seg,
	segmentOf,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";
import { CLIP_SOURCE } from "./fixture-project.ts";

function makeDraft(root: string): string {
	const draft = join(root, "fishcut-test-recovery"),
		media = join(root, "media");
	mkdirSync(media);
	for (const name of ["fake-clip-1.mp4", "fake-clip-2.mp4"])
		copyFileSync(CLIP_SOURCE, join(media, name));
	const audio = Bun.spawnSync([
		FFMPEG,
		"-loglevel",
		"error",
		"-f",
		"lavfi",
		"-i",
		"anullsrc=r=44100:cl=mono",
		"-t",
		"1",
		join(media, "fake-music.mp3"),
	]);
	if (audio.exitCode !== 0) throw Error(audio.stderr.toString());
	for (const [relative, data] of Object.entries(syntheticDrafts())) {
		if (!relative.startsWith("synthetic-basic/")) continue;
		const file = join(draft, relative.slice("synthetic-basic/".length));
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, data.replaceAll("/synthetic-media", media));
	}
	return draft;
}

// A save from the other editor updates the native timeline and its root mirror, outside Fishcut's history.
function externallySaved(
	draft: string,
	id: string,
	alpha: number,
): Map<string, string> {
	const paths = new Set([
		"draft_info.json",
		readDraftFolder(draft).timelinePath,
	]);
	const saved = new Map<string, string>();
	for (const relative of paths) {
		const file = join(draft, relative);
		const timeline = JSON.parse(readFileSync(file, "utf8")) as {
			tracks: { segments: { id: string; clip: { alpha: number } }[] }[];
		};
		const segment = timeline.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === id);
		if (!segment) throw Error(`missing clip in ${relative}`);
		segment.clip.alpha = alpha;
		const bytes = JSON.stringify(timeline);
		writeFileSync(file, bytes);
		saved.set(file, bytes);
	}
	return saved;
}

const post = (params: unknown) => ({
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify(params),
});

// 8924fd233 (#202), now draft_changed (#1376): when another editor saves first, explain recovery and let the user load that save.
browserTest(
	"a stale history action preserves the outside save until the user explicitly reloads the draft",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fishcut-stale-history-"));
		try {
			const draft = makeDraft(root);
			const daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: await buildWeb(join(root, "web")),
					FISHCUT_PROJECTS_DIR: join(root, "projects"),
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_KEYCHAIN_SERVICE: `fishcut-test-${crypto.randomUUID()}`,
					PI_CODING_AGENT_DIR: join(root, "pi"),
				},
			});
			try {
				const opened = (await daemon.socketJson(
					"/api/capcut/draft-project",
					post({ draft, source: draft }),
				)) as { project: { id: string } };
				const id = opened.project.id,
					api = `/api/projects/${id}`;
				const first = await snapshot(daemon, id);
				const clip = first.doc.tracks
					.flatMap((t) => t.segments)
					.find((s) => s.kind === "video");
				if (!clip) throw Error("synthetic draft has no video segment");
				const browser = await openBrowser({
					outDir: join(root, "screenshots"),
				});
				try {
					const { page } = browser;
					await page.goto(await daemon.launchUrl());
					await page.goto(`${daemon.url}/#/p/${id}`);
					await page.getByTestId("editor").waitFor();
					for (const action of ["undo", "redo"] as const) {
						for (const alpha of [0.19, 0.47, 0.83]) {
							await daemon.json(
								`${api}/apply`,
								post({
									commands: [
										{
											type: "segment.set_transform",
											params: { segment_id: clip.id, props: { opacity: 0.61 } },
										},
									],
								}),
							);
							if (action === "redo") await daemon.json(`${api}/undo`, post({}));
							const before = await settledScreen(page, daemon, id);
							const saved = externallySaved(draft, clip.id, alpha);
							const refused = page.waitForResponse(
								(r) => new URL(r.url()).pathname === `${api}/${action}`,
							);
							await page.getByTestId(action).click();
							expect((await refused).status()).toBe(409);
							const alert = page.getByTestId("edit-error");
							const reload = alert.getByRole("button", {
								name: "초안 다시 불러오기",
								exact: true,
							});
							await reload.waitFor();
							expect(await alert.innerText()).toContain("새 기록");
							expect(await alert.innerText()).not.toContain("draft_changed");
							const pending = await snapshot(daemon, id);
							expect(pending.hash).toBe(before.hash);
							expect(pending.project.revision).toBe(before.project.revision);
							expect(pending.project.undo).toEqual(before.project.undo);
							expect(pending.project.redo).toEqual(before.project.redo);
							for (const [file, bytes] of saved)
								expect(readFileSync(file, "utf8")).toBe(bytes);
							await reload.click();
							const restored = await untilDaemon(
								daemon,
								id,
								(s) =>
									segmentOf(s.doc, clip.id)?.segment.props.opacity === alpha,
								"the editor to reopen the externally saved opacity",
							);
							expect(restored.project.undo).toEqual([]);
							expect(restored.project.redo).toEqual([]);
							for (const [file, bytes] of saved)
								expect(readFileSync(file, "utf8")).toBe(bytes);
							await alert.waitFor({ state: "hidden" });
							await settledScreen(page, daemon, id);
							await seg(page, clip.id).click();
							expect(
								Number(await page.getByTestId("field-opacity").inputValue()),
							).toBe(alpha * 100);
						}
					}
				} finally {
					await browser.close();
				}
			} finally {
				await daemon.stop();
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	},
	120_000,
);

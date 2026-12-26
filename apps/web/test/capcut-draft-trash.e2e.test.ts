// 초안 삭제 (#2084) on 모든 영상: a 완료 영상 that is a CapCut draft project has "CapCut 초안 삭제…" in its card menu. It opens
// a confirmation dialog that names the video and the draft folder, says it goes to the Trash and that CapCut must be
// closed, shows why the draft cannot be moved while CapCut runs (the button stays off), and moves the draft on one press
// once CapCut is closed; the card then says "CapCut 초안 삭제됨" and the menu entry is off. A 완료 영상 without a complete
// publish record has the entry off with the reason, and a project that is not a draft has none.
// Real daemon, headless Chromium; the daemon's CapCut check and Trash are the test's own programs (`FISHCUT_PS_COMMAND`,
// `FISHCUT_TRASH_COMMAND`), so the real CapCut and the real Trash are never touched. Skips (with a warning) when
// Chromium is missing.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	runScenario,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

setDefaultTimeout(180_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

// covers(ui): capcut-draft-trash
describe("모든 영상의 CapCut 초안 삭제", () => {
	browserTest(
		"the card menu opens a dialog that refuses while CapCut runs, moves the draft once CapCut is closed, and the card says so",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcuttrash."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			// the programs the daemon runs instead of the real `ps` and the real Trash
			const tools = join(tmp, "tools");
			const trashDir = join(tools, "trash");
			mkdirSync(trashDir, { recursive: true });
			const psOutput = join(tools, "ps-output");
			const capcutRunning = (running: boolean) =>
				writeFileSync(
					psOutput,
					running
						? "/bin/zsh\n/Applications/CapCut.app/Contents/MacOS/CapCut\n"
						: "/bin/zsh\n",
				);
			capcutRunning(true);
			writeFileSync(join(tools, "ps.sh"), `#!/bin/sh\ncat "${psOutput}"\n`, {
				mode: 0o755,
			});
			writeFileSync(
				join(tools, "trash.sh"),
				`#!/bin/sh\nd=$(mktemp -d "${trashDir}/XXXXXX") && mv "$1" "$d/"\n`,
				{ mode: 0o755 },
			);
			// a drafts root as CapCut keeps it, with two copies of the synthetic draft
			const media = join(tmp, "media");
			mkdirSync(media, { recursive: true });
			for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
				writeFileSync(join(media, f), `fake bytes of ${f}`);
			const src = join(tmp, "src");
			for (const [rel, text] of Object.entries(syntheticDrafts())) {
				const file = join(src, rel);
				mkdirSync(join(file, ".."), { recursive: true });
				writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
			}
			const droot = join(tmp, "Projects", "com.lveditor.draft");
			mkdirSync(droot, { recursive: true });
			writeFileSync(
				join(droot, "root_meta_info.json"),
				JSON.stringify({ root_path: droot, all_draft_store: [] }),
			);
			const published = join(droot, "fishcut-test-published");
			const unpublished = join(droot, "fishcut-test-unpublished");
			cpSync(join(src, "synthetic-basic"), published, { recursive: true });
			cpSync(join(src, "synthetic-basic"), unpublished, { recursive: true });

			const daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
					FISHCUT_PS_COMMAND: join(tools, "ps.sh"),
					FISHCUT_TRASH_COMMAND: join(tools, "trash.sh"),
				},
			});
			try {
				const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
				const data = join(daemon.socket, "..", "data");
				const draftProject = async (
					draft: string,
				): Promise<{ id: string; path: string; name: string }> =>
					(
						(await daemon.socketJson("/api/capcut/draft-project", {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ draft, source: draft }),
						})) as { project: { id: string; path: string; name: string } }
					).project;
				const goVideos = async (ctx: StepContext) => {
					await ctx.page.goto(await ctx.daemon.launchUrl());
					await ctx.page.evaluate(() => {
						location.hash = "#/videos";
					});
					await ctx.page.getByTestId("videos-tabs").waitFor();
					await ctx.page.getByTestId("videos-tab-done").click();
				};
				const menuOf = async (ctx: StepContext, id: string) => {
					await ctx.page
						.locator(`[data-project-id="${id}"]`)
						.click({ button: "right" });
					await ctx.page.getByTestId("project-menu").waitFor();
				};
				const ids: Record<string, string> = {};
				const report = await runScenario({
					name: "capcut-draft-trash",
					url: await daemon.launchUrl(),
					daemon,
					outDir,
					viewport: { width: 1400, height: 900 },
					steps: [
						{
							id: "only-a-published-draft-has-the-entry-on",
							async run(ctx) {
								const a = await draftProject(published);
								const b = await draftProject(unpublished);
								ids.published = a.id;
								ids.unpublished = b.id;
								// a plain project moved to 완료 by hand
								const plain = (
									(await ctx.daemon.json("/api/projects/open", {
										method: "POST",
										headers: { "content-type": "application/json" },
										body: JSON.stringify({ create: true, name: "일반 영상" }),
									})) as { project: { id: string } }
								).project.id;
								ids.plain = plain;
								const records = join(data, "publishing", "records");
								mkdirSync(records, { recursive: true });
								writeFileSync(
									join(records, "pub-trash-1.json"),
									JSON.stringify({
										id: "pub-trash-1",
										project: a.path,
										channelId: "c1",
										platform: "youtube",
										filename: "out.mp4",
										sha256: "00",
										bytes: 1,
										title: "t",
										privacy: "private",
										status: "complete",
										approval: "a",
										createdAt: new Date().toISOString(),
									}),
								);
								for (const id of [b.id, plain])
									await ctx.daemon.json(`/api/projects/${id}/done`, {
										method: "POST",
										headers: { "content-type": "application/json" },
										body: JSON.stringify({ state: "done" }),
									});
								await goVideos(ctx);
								await ctx.page.locator(`[data-project-id="${a.id}"]`).waitFor();
								// published draft: on
								await menuOf(ctx, a.id);
								const on = ctx.page.getByTestId("menu-item-trash-draft");
								if ((await on.innerText()) !== "CapCut 초안 삭제…")
									throw new Error(`label ${await on.innerText()}`);
								if ((await on.getAttribute("aria-disabled")) !== null)
									throw new Error("the entry of a published draft is off");
								await ctx.page.keyboard.press("Escape");
								// done by hand, no complete publish record: off, with the reason
								await menuOf(ctx, b.id);
								const off = ctx.page.getByTestId("menu-item-trash-draft");
								if ((await off.getAttribute("aria-disabled")) !== "true")
									throw new Error("the entry of an unpublished draft is on");
								if (!(await off.getAttribute("title"))?.includes("게시한 영상"))
									throw new Error(`reason ${await off.getAttribute("title")}`);
								await ctx.page.keyboard.press("Escape");
								// not a draft: no entry at all
								await menuOf(ctx, plain);
								if (
									(await ctx.page
										.getByTestId("menu-item-trash-draft")
										.count()) !== 0
								)
									throw new Error(
										"a project that is not a draft has the entry",
									);
								await ctx.page.keyboard.press("Escape");
								return "the entry is on for a draft with a complete publish record, off with its reason for one done by hand, and absent for a project that is not a draft";
							},
						},
						{
							id: "dialog-refuses-while-capcut-runs",
							async run(ctx) {
								await menuOf(ctx, ids.published as string);
								await ctx.page.getByTestId("menu-item-trash-draft").click();
								const dialog = ctx.page.getByTestId("trash-draft-dialog");
								await dialog.waitFor();
								const reason = ctx.page.getByTestId("trash-draft-reason");
								await reason.waitFor();
								const text = await dialog.innerText();
								for (const want of [
									"CapCut 초안 삭제",
									"휴지통으로 옮깁니다",
									"CapCut을 완전히 종료하세요",
								])
									if (!text.includes(want))
										throw new Error(`dialog lacks "${want}": ${text}`);
								if (
									!(await reason.innerText()).includes("CapCut이 켜져 있습니다")
								)
									throw new Error(`reason ${await reason.innerText()}`);
								if (
									!(await ctx.page
										.getByTestId("trash-draft-confirm")
										.isDisabled())
								)
									throw new Error("the button is on while CapCut runs");
								if (!existsSync(published))
									throw new Error("the draft moved while CapCut runs");
								return "with CapCut running the dialog says so, the button is off and the draft is where it was";
							},
						},
						{
							id: "moves-the-draft-once-capcut-is-closed",
							async run(ctx) {
								capcutRunning(false);
								await ctx.page.getByTestId("trash-draft-recheck").click();
								await ctx.page.getByTestId("trash-draft-path").waitFor();
								const shown = await ctx.page
									.getByTestId("trash-draft-path")
									.innerText();
								if (!shown.endsWith("fishcut-test-published"))
									throw new Error(`path ${shown}`);
								const confirm = ctx.page.getByTestId("trash-draft-confirm");
								if (await confirm.isDisabled())
									throw new Error("the button is off with CapCut closed");
								await confirm.click();
								await ctx.page
									.getByTestId("trash-draft-dialog")
									.waitFor({ state: "detached" });
								if (existsSync(published))
									throw new Error("the draft is still there");
								if (
									!readdirSync(trashDir, {
										recursive: true,
										encoding: "utf8",
									}).some((f) => f.endsWith("/fishcut-test-published"))
								)
									throw new Error("the draft is not in the Trash");
								const notice = await ctx.page
									.getByTestId("wall-notice")
									.innerText();
								if (!notice.startsWith("CapCut 초안을 휴지통으로 옮겼습니다"))
									throw new Error(`notice ${notice}`);
								return "after CapCut is closed the dialog's recheck turns the button on, one press moves the draft folder to the Trash and the page says so";
							},
						},
						{
							id: "card-says-trashed-and-the-entry-is-off",
							async run(ctx) {
								const card = ctx.page.locator(
									`[data-project-id="${ids.published}"]`,
								);
								const mark = card.getByTestId("project-capcut-trashed");
								await mark.waitFor();
								if ((await mark.innerText()) !== "CapCut 초안 삭제됨")
									throw new Error(`mark ${await mark.innerText()}`);
								await menuOf(ctx, ids.published as string);
								const entry = ctx.page.getByTestId("menu-item-trash-draft");
								if ((await entry.getAttribute("aria-disabled")) !== "true")
									throw new Error("the entry is on after the draft was moved");
								if (!(await entry.getAttribute("title"))?.includes("이미 삭제"))
									throw new Error(
										`reason ${await entry.getAttribute("title")}`,
									);
								await ctx.page.keyboard.press("Escape");
								// after a reload the daemon still says so
								await ctx.page.reload();
								await ctx.page.getByTestId("videos-tabs").waitFor();
								await ctx.page.getByTestId("videos-tab-done").click();
								await ctx.page
									.locator(`[data-project-id="${ids.published}"]`)
									.getByTestId("project-capcut-trashed")
									.waitFor();
								if (!existsSync(unpublished))
									throw new Error("the other draft was touched");
								return "the card says CapCut 초안 삭제됨 (also after a reload), its menu entry is off with the reason, and the other draft was not touched";
							},
						},
					],
				});
				const lines = reportLines(report, outDir);
				console.log(lines.join("\n"));
				expect(report.status, lines.at(-1)).toBe("pass");
			} finally {
				await daemon.stop();
			}
		},
	);
});

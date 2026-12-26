// #1014 in a real window: a daemon with an older build (FISHCUT_BUILD_SHA in its environment) serves a page built
// from this checkout after the daemon started. The page shows the old-build banner; while the page is open its presence stream counts as
// activity, so the CLI does not restart the daemon under it and warns instead. The banner names the daemon's
// program folder (#1812). Headless Chromium; skips (with a warning) when Chromium is missing.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	runScenario,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { CLI_MAIN, REPO_ROOT } from "./edit-helpers.ts";

setDefaultTimeout(180_000);

const OLD_SHA = "eea5bf72000000000000000000000000000001014";
const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

describe("the old-build banner", () => {
	browserTest(
		"an old-build daemon: the page says so, and the CLI leaves it running while the window is open",
		async () => {
			const tmp = realpathSync(mkdtempSync(join(tmpdir(), "fishcutbuild.")));
			temps.push(tmp);
			const web = join(tmp, "dist");
			// the old daemon starts first and the page is built after it, as when a day of fixes lands on a checkout
			// whose daemon runs from the night before (the banner tells the older side by these two times)
			const daemon = await startDaemon({
				attach: false,
				env: { FISHCUT_WEB_DIR: web, FISHCUT_BUILD_SHA: OLD_SHA },
			});
			try {
				await buildWeb(web);
				const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
				const report = await runScenario({
					name: "build-banner",
					url: `${await daemon.launchUrl()}#/library`,
					daemon,
					outDir,
					viewport: { width: 1400, height: 900 },
					steps: [
						{
							id: "banner",
							async run(ctx) {
								const banner = ctx.page.getByTestId("build-banner");
								await banner.waitFor();
								const older = await banner.getAttribute("data-older");
								const text = await banner.innerText();
								if (
									older !== "daemon" ||
									!text.includes("데몬이 옛 빌드입니다")
								)
									throw new Error(`banner ${older}: ${text}`);
								// #1812: it names the program folder the daemon runs from (its health says which), and that only a CLI
								// of that folder restarts it
								const health = (await daemon.socketJson("/health")) as {
									program_root?: string;
								};
								if (!health.program_root)
									throw new Error("the daemon reports no program folder");
								if (
									!text.includes(
										`프로그램 폴더 ${health.program_root}에서 돕니다`,
									) ||
									!text.includes("다른 프로그램 폴더의 CLI는 다시 띄우지 않고")
								)
									throw new Error(`banner without the program folder: ${text}`);
								// #1017: the home screen's 기존 폴더 열기 (with its path field) scroll clear of it
								await ctx.page.getByTestId("open-existing").click();
								await ctx.page.getByTestId("project-path").waitFor();
								await ctx.page.evaluate(() => {
									const page = document.querySelector(".mac-page");
									if (page) page.scrollTop = page.scrollHeight;
								});
								const a = await banner.boundingBox();
								for (const id of ["project-path", "project-open"]) {
									const b = await ctx.page.getByTestId(id).boundingBox();
									if (!a || !b) throw new Error(`no box for ${id}`);
									if (b.y + b.height > a.y && b.y < a.y + a.height)
										throw new Error(
											`the banner (y ${a.y}-${a.y + a.height}) covers ${id} (y ${b.y}-${b.y + b.height})`,
										);
								}
								return text;
							},
						},
						{
							id: "cli-keeps-it",
							async run() {
								const health = (await daemon.socketJson("/health")) as {
									pid: number;
									activity: { streams: number };
								};
								if (health.activity.streams < 1)
									throw new Error(
										`the window is not counted: ${JSON.stringify(health.activity)}`,
									);
								const proc = Bun.spawn(
									[
										"bun",
										CLI_MAIN,
										"--socket",
										daemon.socket,
										"--data-dir",
										join(dirname(daemon.socket), "data"),
										"health",
										"--json",
									],
									{ cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
								);
								const [stdout, stderr] = await Promise.all([
									new Response(proc.stdout).text(),
									new Response(proc.stderr).text(),
									proc.exited,
								]);
								const answer = JSON.parse(stdout) as { pid: number };
								if (answer.pid !== health.pid)
									throw new Error(
										`the CLI restarted the daemon under the window: ${stderr}`,
									);
								if (!stderr.includes("it is busy") || !stderr.includes(" stop"))
									throw new Error(`no warning: ${stderr}`);
								return stderr.trim();
							},
						},
						{
							id: "dismiss",
							async run(ctx) {
								await ctx.page
									.getByTestId("build-banner")
									.getByRole("button")
									.click();
								await ctx.page
									.getByTestId("build-banner")
									.waitFor({ state: "detached" });
								return "closed";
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

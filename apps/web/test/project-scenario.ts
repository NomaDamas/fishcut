// Project bundles (#673) on the screen: two real daemons (a: where the projects live, b: another data folder) and one
// headless Chromium. The screen only imports a bundle: it has no export and no language version (#2166, the editor's
// project menu is gone and the cards' menu does not carry them), so a writes its bundles on the daemon's API, the call
// the CLI's `bundle export` makes, and b's start screen is what the steps drive.
//   setup               the web fixture project (Korean caption, one clip) opened in a through 기존 폴더 열기
//   bundle-export       the bundle of the project lands in <project>/exports with its one file and nothing left out
//   second-project      the project's English version (the API's language version, the CLI's `create --from --lang`) is a
//                       second project in a's folder; its document records the source and the source is unchanged
//   bundle-left-out     a file gone from the second project is listed by sha256 when its bundle is written
//   bundle-import       b's start screen > 프로젝트 묶음 가져오기 with the first bundle: the editor opens on the same
//                       document (same hash as a's)
//   bundle-import-missing
//                       the second project's bundle in b: the start screen lists the missing file by sha256 before the
//                       editor opens, and the document still points at it
// Judgements read the daemons' documents. project.e2e.test.ts maps the steps to feature ids.
// A clip the scenario takes away (bundle-left-out) or a bundle leaves out (bundle-import-missing) is missing from
// that moment on: its 404s are declared expected for the rest of the run (missingFileErrors), whenever a page asks,
// because a loaded machine draws the preview and the frame previews late (slowClipMs makes that deterministic).
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hashDocument, type VideoDocument } from "@fishcut/core/document";
import type { Page, Request } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	missingFileErrors,
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { openEditorPage, openProject, short } from "./edit-helpers.ts";
import { writeFixtureProject } from "./fixture-project.ts";

export interface ProjectScenarioOptions {
	/** Where the projects are made. */
	a: DaemonSession;
	/** Another data folder that imports the bundles. */
	b: DaemonSession;
	/** a's projects folder. */
	projects: string;
	outDir: string;
	/**
	 * How long the daemon's answers for the clip are held back on their way to b's page (a loaded machine, made
	 * deterministic): the imported second project's editor is told the clip is missing while bundle-import-missing
	 * still runs.
	 */
	slowClipMs?: number;
}

async function docOf(
	daemon: DaemonSession,
	id: string,
): Promise<{
	doc: VideoDocument;
	project: { path: string; revision: number };
}> {
	return (await daemon.json(`/api/projects/${encodeURIComponent(id)}`)) as {
		doc: VideoDocument;
		project: { path: string; revision: number };
	};
}

const CLIP = /\/media\/clip$/;

/** Holds the daemon's answers for the clip `ms` on their way to the page. */
async function slowClip(page: Page, ms: number): Promise<void> {
	await page.context().route(CLIP, async (route) => {
		await new Promise((r) => setTimeout(r, ms));
		await route.continue().catch(() => undefined);
	});
}

async function post<T>(
	daemon: DaemonSession,
	path: string,
	body: object,
): Promise<T> {
	return (await daemon.json(path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	})) as T;
}

interface Exported {
	bundle: {
		path: string;
		files: number;
		left_out: { sha256?: string; reason: string }[];
	};
}

export async function runProjectScenario(
	o: ProjectScenarioOptions,
): Promise<ScenarioReport> {
	let dashboardB: Page;
	let sourceId = "";
	let sourceDir = "";
	let sourceHash = "";
	let firstBundle = "";
	let versionId = "";
	let versionDir = "";
	let versionHash = "";
	let versionBundle = "";
	let goneSha = "";

	return runScenario({
		name: "project",
		url: await o.a.launchUrl(),
		daemon: o.a,
		outDir: o.outDir,
		viewport: { width: 1400, height: 900 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					sourceDir = join(o.projects, "fixture");
					writeFixtureProject(sourceDir);
					sourceId = await openProject(ctx, sourceDir);
					sourceHash = hashDocument((await docOf(o.a, sourceId)).doc);
					return `opened ${sourceDir} (${short(sourceHash)})`;
				},
			},
			{
				id: "bundle-export",
				async run(_ctx) {
					const { bundle } = await post<Exported>(
						o.a,
						`/api/projects/${sourceId}/bundle`,
						{},
					);
					firstBundle = bundle.path;
					assert.ok(
						firstBundle.startsWith(join(sourceDir, "exports/")) &&
							firstBundle.endsWith(".fishcut-bundle"),
						`the bundle went to ${firstBundle}`,
					);
					assert.ok(existsSync(firstBundle), "the bundle file exists");
					assert.equal(bundle.files, 1);
					assert.deepEqual(bundle.left_out, [], "nothing left out");
					return firstBundle;
				},
			},
			{
				id: "second-project",
				async run(_ctx) {
					const made = await post<{ project: { id: string } }>(
						o.a,
						`/api/projects/${sourceId}/language-version`,
						{ language: "en" },
					);
					versionId = made.project.id;
					const v = await docOf(o.a, versionId);
					versionDir = v.project.path;
					assert.equal(v.doc.language, "en");
					assert.equal(v.doc.derived_from?.document_id, sourceId);
					assert.equal(v.doc.derived_from?.path, sourceDir);
					assert.equal(v.doc.derived_from?.document_hash, sourceHash);
					assert.ok(
						versionDir.startsWith(`${o.projects}/`),
						`the second project is in the projects folder: ${versionDir}`,
					);
					assert.equal(
						hashDocument((await docOf(o.a, sourceId)).doc),
						sourceHash,
						"the source is unchanged",
					);
					return `${versionDir} (en, from ${short(sourceHash)})`;
				},
			},
			{
				id: "bundle-left-out",
				async run(ctx) {
					const doc = (await docOf(o.a, versionId)).doc;
					const clip = doc.assets.find((a) => a.id === "clip");
					assert.ok(clip?.source, "the second project has the clip");
					goneSha = clip.source.sha256;
					// the file goes away behind the daemon's back (moved by hand, a disk cleaner); from now on a page that
					// opens the project may ask for it at any time (b's editor does, in bundle-import-missing)
					ctx.expectErrors(
						missingFileErrors(`/api/projects/${versionId}/media/clip`),
					);
					rmSync(join(versionDir, clip.source.path));
					versionHash = hashDocument(doc);
					const { bundle } = await post<Exported>(
						o.a,
						`/api/projects/${versionId}/bundle`,
						{},
					);
					const gone = bundle.left_out.filter((l) => l.sha256 === goneSha);
					assert.equal(gone.length, 1, "the clip is listed by sha256");
					assert.equal(gone[0]?.reason, "missing");
					versionBundle = bundle.path;
					assert.ok(existsSync(versionBundle));
					return `${versionBundle}: left out ${short(goneSha)}`;
				},
			},
			{
				id: "bundle-import",
				async run(ctx) {
					dashboardB = await ctx.page.context().newPage();
					await dashboardB.goto(await o.b.launchUrl());
					await dashboardB.getByTestId("bundle-import").waitFor();
					const page = await openEditorPage(dashboardB, () =>
						dashboardB
							.getByTestId("bundle-import-file")
							.setInputFiles(firstBundle),
					);
					ctx.page = page;
					const id = await page
						.getByTestId("editor")
						.getAttribute("data-project-id");
					assert.equal(id, sourceId, "the bundle keeps the document id");
					const imported = await docOf(o.b, sourceId);
					assert.equal(
						hashDocument(imported.doc),
						sourceHash,
						"same document hash",
					);
					assert.notEqual(imported.project.path, sourceDir, "a new folder");
					const clip = imported.doc.assets.find((a) => a.id === "clip");
					assert.ok(clip?.source);
					const bytes = readFileSync(
						join(imported.project.path, clip.source.path),
					);
					assert.equal(
						new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
						clip.source.sha256,
					);
					await page.locator(".tl-seg").first().waitFor();
					return `${imported.project.path} (${short(sourceHash)})`;
				},
			},
			{
				id: "bundle-import-missing",
				async run(ctx) {
					ctx.page = dashboardB;
					await dashboardB.getByTestId("bundle-import").waitFor();
					await dashboardB
						.getByTestId("bundle-import-file")
						.setInputFiles(versionBundle);
					const missing = dashboardB.getByTestId("bundle-missing");
					await missing.waitFor();
					const line = missing.locator(`li[data-sha256="${goneSha}"]`);
					assert.equal(
						await line.count(),
						1,
						"the missing clip is listed by sha256",
					);
					assert.match(
						await line.innerText(),
						new RegExp(goneSha.slice(0, 12)),
					);
					// the editor asks for the clip the bundle did not have: those 404s are the point of this step, and
					// they may come at any time (a loaded machine draws late; slowClipMs holds them past the step's waits)
					ctx.expectErrors(
						missingFileErrors(`/api/projects/${versionId}/media/clip`),
					);
					if (o.slowClipMs) await slowClip(dashboardB, o.slowClipMs);
					const clipPath = `/api/projects/${versionId}/media/clip`;
					const asked: string[] = [];
					const count = (r: Request) => {
						if (new URL(r.url()).pathname === clipPath)
							asked.push(r.resourceType());
					};
					const context = dashboardB.context();
					context.on("request", count);
					const told = context.waitForEvent("response", {
						predicate: (r) => new URL(r.url()).pathname === clipPath,
						timeout: (o.slowClipMs ?? 0) + 30_000,
					});
					const page = await openEditorPage(dashboardB, () =>
						dashboardB.getByTestId("bundle-open").click(),
					);
					ctx.page = page;
					await page.locator(".tl-seg").first().waitFor();
					assert.equal(
						(await told).status(),
						404,
						"the daemon says it is missing",
					);
					// the preview asks once: stepping frames does not ask again for a file the daemon said it has not
					await until(
						async () =>
							(await page.locator(".preview .warn").count()) > 0 || undefined,
						"the preview to say the clip is missing",
						(o.slowClipMs ?? 0) + 30_000,
					);
					const fetched = asked.filter((t) => t === "fetch").length;
					for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
					await page.waitForTimeout(500);
					context.off("request", count);
					assert.equal(
						asked.filter((t) => t === "fetch").length,
						fetched,
						"no new read of the missing clip while stepping frames",
					);
					await page.context().unroute(CLIP);
					const id = await page
						.getByTestId("editor")
						.getAttribute("data-project-id");
					assert.equal(id, versionId);
					const imported = await docOf(o.b, versionId);
					assert.equal(
						hashDocument(imported.doc),
						versionHash,
						"same document hash",
					);
					assert.equal(
						imported.doc.assets.find((a) => a.id === "clip")?.source?.sha256,
						goneSha,
						"the document still points at the missing file",
					);
					return `${imported.project.path}: missing ${short(goneSha)}, document ${short(versionHash)}`;
				},
			},
		],
	});
}

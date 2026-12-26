// Reference download through the real daemon and CLI (#904, glossary 내려받기; command side of AC-5). The fake
// ReferenceDownload provider (FISHCUT_PROVIDER_MODULES) "downloads" a generated 3-second video, so no network and no
// yt-dlp is needed. `reference download <url> --wait` puts it in as a reference asset with the source facts and the
// tool version on it, as one system history entry, off every track; a refused link, a failed download and a
// cancelled one leave the project as it was; one undo takes the reference back.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-download.ts");
const LINK = "https://example.com/watch?v=abc";
let root: string;
let daemon: RunningDaemon;
let project: string;
let refId = "";

beforeAll(async () => {
	root = tempDir("fc-download.");
	const video = join(root, "remote.mp4");
	await makeReferenceFixture(video);
	daemon = await startDaemon(root, {
		FISHCUT_PROVIDER_MODULES: FAKE,
		FISHCUT_FAKE_DOWNLOAD_FILE: video,
	});
	project = join(root, "short");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
type Node = any;
const readDoc = (): Node =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args, "--json"]);

describe("reference download from the CLI", () => {
	// covers(command): reference-download
	test("reference download adds a reference with its source facts, off every track, in one system entry", async () => {
		expect((await run(["create", project, "--name", "dl"])).code).toBe(0);
		const before = readDoc();
		const job = await run(["reference", "download", LINK, "--wait"]);
		expect(job.code, job.stderr).toBe(0);
		expect(job.json.job.status).toBe("done");
		refId = job.json.job.result.reference_id;
		expect(job.json.job.result).toMatchObject({
			source_url: LINK,
			downloaded_with: "fake-download 0.0-fake",
			path: "media/imported/Fake_쇼츠_제목.mp4",
		});
		const doc = readDoc();
		const asset = doc.assets.find((m: Node) => m.id === refId);
		expect(asset).toMatchObject({
			kind: "reference",
			name: "Fake 쇼츠 제목",
			source: { root: "project", path: "media/imported/Fake_쇼츠_제목.mp4" },
			props: {
				width: 180,
				height: 320,
				has_audio: true,
				source_url: LINK,
				title: "Fake 쇼츠 제목",
				description: "Fake 첫 줄\n\n#fake #쇼츠",
				uploader: "Fake Uploader",
				channel: "Fake Channel",
				upload_date: "2026-11-01",
				view_count: 12345,
				license: "Creative Commons Attribution license (reuse allowed)",
				downloaded_with: "fake-download 0.0-fake",
			},
		});
		expect(Math.abs(asset.props.duration_us - 3_000_000)).toBeLessThan(50_000);
		expect(existsSync(join(project, asset.source.path))).toBe(true);
		expect(doc.tracks).toEqual(before.tracks);
		const shown = await run(["show"]);
		expect(shown.json.project.undo.at(-1)).toMatchObject({
			label: "레퍼런스 내려받기",
			actor: "system",
		});
		const listed = await run(["reference", "list"]);
		expect(listed.json.references[0].props.source_url).toBe(LINK);
		expect(listed.json.references[0].props.description).toBe(
			"Fake 첫 줄\n\n#fake #쇼츠",
		);
		const human = await cli(daemon.dataDir, [
			"--project",
			project,
			"reference",
			"list",
		]);
		expect(human.stdout).toContain(`from Fake Channel 2026-11-01 ${LINK}`);
		// no download folder or partial file is left behind in the project
		expect(readdirSync(join(project, "media/imported"))).toEqual([
			"Fake_쇼츠_제목.mp4",
		]);
	});

	test("the rights notice goes to stderr before a download, and not into --json", async () => {
		const human = await cli(daemon.dataDir, [
			"--project",
			project,
			"reference",
			"download",
			LINK,
			"--wait",
		]);
		expect(human.code, human.stderr).toBe(0);
		expect(human.stderr).toContain("레퍼런스는 분석용입니다");
		expect(human.stderr).toContain("내보내는 영상에 들어가지 않습니다");
		const json = await run(["reference", "download", LINK, "--wait"]);
		expect(json.stderr).not.toContain("분석용");
		// the same bytes under the same name are one file; each download is its own reference
		expect(readdirSync(join(project, "media/imported"))).toEqual([
			"Fake_쇼츠_제목.mp4",
		]);
		expect(
			readDoc().assets.filter((m: Node) => m.kind === "reference"),
		).toHaveLength(3);
	});

	test("one undo takes a downloaded reference back", async () => {
		const before = readDoc().assets.length;
		const undone = await run(["undo"]);
		expect(undone.code, undone.stderr).toBe(0);
		expect(readDoc().assets.length).toBe(before - 1);
	});

	test("a refused link fails before any job starts; a failed download changes nothing", async () => {
		const assets = readDoc().assets;
		const entries = (await run(["show"])).json.project.undo.length;
		for (const bad of [
			"ftp://example.com/a",
			"not a link",
			"file:///etc/passwd",
		]) {
			const r = await run(["reference", "download", bad, "--wait"]);
			expect(r.code, bad).toBe(1);
			expect(r.json.error.code).toBe("bad_params");
		}
		const noLink = await run(["reference", "download"]);
		expect(noLink.code).toBe(1);
		expect(noLink.json.error.code).toBe("usage");
		const failed = await run([
			"reference",
			"download",
			"https://example.com/fail",
			"--wait",
		]);
		expect(failed.code).toBe(1);
		expect(failed.json.job.status).toBe("failed");
		expect(failed.json.job.error).toContain("Video unavailable");
		expect(readDoc().assets).toEqual(assets);
		expect((await run(["show"])).json.project.undo.length).toBe(entries);
		const unknown = await run([
			"reference",
			"download",
			LINK,
			"--params",
			JSON.stringify({ provider: "nope" }),
		]);
		expect(unknown.json.error.code).toBe("unknown_provider");
	});

	test("job-cancel stops a running download: canceled, no reference, no file", async () => {
		const assets = readDoc().assets;
		const files = readdirSync(join(project, "media/imported"));
		const started = await run([
			"reference",
			"download",
			"https://example.com/slow",
		]);
		expect(started.code, started.stderr).toBe(0);
		const id = started.json.job.id;
		await Bun.sleep(1500);
		const stopped = await run(["job-cancel", id]);
		expect(stopped.code, stopped.stderr).toBe(0);
		const done = await run(["job-status", id, "--wait"]);
		expect(done.json.job.status).toBe("canceled");
		expect(readDoc().assets).toEqual(assets);
		expect(readdirSync(join(project, "media/imported"))).toEqual(files);
	});

	test("terminal escapes in a site's text never reach the document or the list output", async () => {
		const job = await run([
			"reference",
			"download",
			`${LINK}&evil=1`,
			"--wait",
		]);
		expect(job.code, job.stderr).toBe(0);
		const raw = JSON.stringify(readDoc().assets);
		expect(raw).not.toContain("\\u001b");
		const human = await cli(daemon.dataDir, [
			"--project",
			project,
			"reference",
			"list",
		]);
		expect(human.stdout).toContain("Evil ]8;;http://evil link ]8;; [2J title");
		expect(human.stdout).not.toContain("\u001b");
		expect(human.stdout).not.toContain("\u0007");
	});
});

// Two behaviours of a draft project the screen meets, pinned as they are (#1554 points 3 and 4). A picture put only in
// the project's pool (asset.add, no 조각) lives in fishcut.json and is still there after 초안 다시 불러오기. An edit that
// leaves the document as it is still takes a history entry and writes nothing; a person's edit of a value to the value
// it has marks the field edited, and that mark is written to fishcut.json alone. All values plainly fake (the
// synthetic draft of packages/core/capcut/synthetic-drafts.ts).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	draftHolders,
	mediaByStat,
	startDraftProject,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { Daemon } from "../src/daemon.ts";

// each write reads, backs up, writes and reads back a draft and asks lsof whether CapCut has it open
const SLOW = 60_000;

let root: string;
let daemon: Daemon;
let token = "";
let picture: string;

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
type Answer = { status: number; body: any };

/** Over the port with the token: the screen. */
async function screen(path: string, body?: unknown): Promise<Answer> {
	const r = await fetch(`${daemon.url}${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		headers: { authorization: `Bearer ${token}` },
	});
	return { status: r.status, body: await r.json() };
}

const at = (id: string, rest = "") => `/api/projects/${id}${rest}`;

/** Every file of the draft folder with its bytes, to see which ones a request changed. */
function snapshot(draft: string): Map<string, string> {
	const files = new Map<string, string>();
	const walk = (dir: string, rel: string) => {
		for (const name of readdirSync(dir)) {
			const p = join(dir, name);
			if (statSync(p).isDirectory()) walk(p, `${rel}${name}/`);
			else files.set(`${rel}${name}`, readFileSync(p).toString("base64"));
		}
	};
	walk(draft, "");
	return files;
}

function changed(
	before: Map<string, string>,
	after: Map<string, string>,
): string[] {
	return [...new Set([...before.keys(), ...after.keys()])]
		.filter((k) => before.get(k) !== after.get(k))
		.sort();
}

let n = 0;
/** A fresh copy of the synthetic draft and its draft project, opened in the daemon. */
async function draftProject(): Promise<{
	draft: string;
	id: string;
	doc: VideoDocument;
}> {
	const draft = join(root, "drafts", `fishcut-test-pool-${n}`);
	const dir = join(root, "projects", `p${n++}`);
	cpSync(join(root, "src", "synthetic-basic"), draft, { recursive: true });
	const folder = readDraftFolder(draft);
	const { doc } = draftToDocument(folder, {
		media: mediaByStat,
		cache: thisMacCache(),
	});
	const plain = JSON.parse(JSON.stringify(doc)) as VideoDocument;
	startDraftProject(dir, {
		draft,
		source: folder,
		doc: { ...plain, id: crypto.randomUUID() },
		documentId: plain.id,
	});
	const r = await fetch("http://localhost/api/projects/open", {
		method: "POST",
		body: JSON.stringify({ path: dir }),
		unix: daemon.socketPath,
	} as RequestInit);
	const opened = (await r.json()) as { project: { id: string } };
	const id = opened.project.id;
	await daemon.projects.get(id)?.holdersLookedUp();
	return { draft, id, doc: plain };
}

beforeAll(() => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-draft-pool.")));
	process.env.FISHCUT_PROJECTS_DIR = join(root, "fishcut-projects");
	const media = join(root, "media");
	mkdirSync(media, { recursive: true });
	for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, f), `fake bytes of ${f}`);
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(root, "src", rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
	}
	picture = join(media, "fake-badge.png");
	const made = spawnSync(FFMPEG, [
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"color=c=red:s=32x32",
		"-frames:v",
		"1",
		picture,
	]);
	if (made.status !== 0) throw new Error(String(made.stderr));
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		gitSha: "test",
		draftHolders,
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

describe("a picture only in the pool survives 초안 다시 불러오기 (#1554 point 3)", () => {
	test(
		"asset.add writes fishcut.json alone; the asset is there after re-import, also after CapCut saved the draft",
		async () => {
			const p = await draftProject();
			const up = await fetch(
				`${daemon.url}${at(p.id, "/import")}?name=fake-badge.png`,
				{
					method: "POST",
					body: readFileSync(picture),
					headers: {
						authorization: `Bearer ${token}`,
						"content-type": "application/octet-stream",
					},
				},
			);
			expect(up.status).toBe(200);
			const imported = (await up.json()) as { asset: { kind: string } };
			expect(imported.asset.kind).toBe("image");
			const before = snapshot(p.draft);
			const add = await screen(at(p.id, "/apply"), {
				commands: [
					{
						type: "asset.add",
						params: { ...imported.asset, id: "asset_fake_pool" },
					},
				],
				label: "보관함",
			});
			expect(add.status).toBe(200);
			expect(changed(before, snapshot(p.draft))).toEqual(["fishcut.json"]);
			const pooled = async () =>
				((await screen(at(p.id))).body.doc as VideoDocument).assets.some(
					(a) => a.id === "asset_fake_pool",
				);
			expect(await pooled()).toBe(true);

			// the draft as Fishcut wrote it
			expect((await screen(at(p.id, "/draft/reimport"), {})).status).toBe(200);
			expect(await pooled()).toBe(true);

			// CapCut saves the draft (its own files change, fishcut.json stays), then the person re-imports it
			const main = JSON.parse(
				readFileSync(join(p.draft, "Timelines/project.json"), "utf8"),
			).main_timeline_id as string;
			for (const f of [
				join(p.draft, "draft_info.json"),
				join(p.draft, "Timelines", main, "draft_info.json"),
			]) {
				const j = JSON.parse(readFileSync(f, "utf8"));
				j.update_time = Number(j.update_time ?? 0) + 1;
				writeFileSync(f, JSON.stringify(j));
			}
			expect((await screen(at(p.id, "/draft/reimport"), {})).status).toBe(200);
			expect(await pooled()).toBe(true);
			expect(existsSync(join(p.draft, "fishcut.json"))).toBe(true);
		},
		SLOW,
	);
});

describe("an edit that leaves the document as it is (#1554 point 4)", () => {
	test(
		"a person's same volume: first the edited mark goes to fishcut.json, then a history entry with nothing written",
		async () => {
			const p = await draftProject();
			const audio = p.doc.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.kind === "audio");
			if (!audio) throw new Error("the synthetic draft has an audio 조각");
			const same = {
				type: "segment.set_audio",
				params: {
					segment_id: audio.id,
					props: { volume: audio.props.volume },
				},
			};
			const undo = async () =>
				((await screen(at(p.id))).body.project.undo as unknown[]).length;

			const before = snapshot(p.draft);
			expect(existsSync(join(p.draft, "fishcut.json"))).toBe(false);
			const first = await screen(at(p.id, "/apply"), {
				commands: [same],
				label: "볼륨",
			});
			expect(first.status).toBe(200);
			expect(first.body.draft).toMatchObject({
				written: true,
				files: ["fishcut.json"],
			});
			expect(changed(before, snapshot(p.draft))).toEqual(["fishcut.json"]);
			const marks = JSON.parse(
				readFileSync(join(p.draft, "fishcut.json"), "utf8"),
			).segments[audio.id].edited;
			expect(marks).toEqual({ "props.volume": true });
			expect(await undo()).toBe(1);

			// the document does not change now: the daemon still records the edit and writes nothing
			const kept = snapshot(p.draft);
			const second = await screen(at(p.id, "/apply"), {
				commands: [same],
				label: "볼륨",
			});
			expect(second.status).toBe(200);
			expect(second.body.draft).toMatchObject({ written: false, files: [] });
			expect(changed(kept, snapshot(p.draft))).toEqual([]);
			expect(await undo()).toBe(2);
		},
		SLOW,
	);
});

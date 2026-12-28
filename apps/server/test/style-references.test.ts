// 스타일 레퍼런스 넣기 (glossary, #1655) through the daemon API. A project that is started with a script style
// (`frame.apply` with a `style`, the way the home screen's template card and `create --frame --style` start one) gets
// the downloaded references of the saved candidates tagged with that style, with their notes, and nothing on a track.
// Everything is synthetic: the videos are one generated clip, the links are made-up ids, and nothing uses the network.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import { Daemon } from "../src/daemon.ts";
import { startStyleOf } from "../src/style-references.ts";

const REPO = resolve(import.meta.dir, "../../..");
const CLIP = join(REPO, "scripts/proof/bench/compositor/fixtures/clip-a.mp4");
const STYLE = "dev-demo";
const LINK = (id: string) => `https://www.youtube.com/shorts/${id}`;
const IDS = {
	a: "aaaaaaaaaaa",
	b: "bbbbbbbbbbb",
	c: "ccccccccccc",
	d: "ddddddddddd",
	e: "eeeeeeeeeee",
	f: "fffffffffff",
	g: "ggggggggggg",
	h: "hhhhhhhhhhh",
	j: "jjjjjjjjjjj",
};

let root: string;
let daemon: Daemon;

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
type Answer = { status: number; body: any };
async function call(
	path: string,
	body?: unknown,
	init: RequestInit = {},
): Promise<Answer> {
	const r = await fetch(`http://localhost${path}`, {
		method: body === undefined && !init.body ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		...init,
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: r.status, body: await r.json() };
}

interface Proj {
	id: string;
	dir: string;
}
async function newProject(name: string): Promise<Proj> {
	const dir = join(root, name);
	const r = await call("/api/projects/open", { path: dir, create: true, name });
	expect(r.status).toBe(200);
	return { id: r.body.project.id, dir: r.body.project.path };
}
const apply = (p: Proj, commands: unknown, actor = "ai", extra = {}) =>
	call(`/api/projects/${p.id}/apply`, {
		commands,
		actor,
		label: "t",
		...extra,
	});
/** What the home screen's card and `create --frame --style` send: one `frame.apply` with the style. */
const start = (p: Proj, style: string, frame = "letterbox", extra = {}) =>
	apply(p, { type: "frame.apply", params: { frame, style } }, "ai", {
		label: `Start from frame ${frame}`,
		...extra,
	});
const docOf = async (p: Proj): Promise<VideoDocument> =>
	(await call(`/api/projects/${p.id}`)).body.doc;

/** A reference in `p`: the clip uploaded as a reference and added with its source link (like a download leaves it). */
async function addReference(
	p: Proj,
	file: string,
	link: string,
): Promise<string> {
	const up = await call(
		`/api/projects/${p.id}/import?name=${file}&as=reference`,
		undefined,
		{ method: "POST", body: readFileSync(CLIP) },
	);
	expect(up.status).toBe(200);
	const added = await apply(
		p,
		{
			type: "asset.add",
			params: {
				...up.body.asset,
				props: {
					...up.body.asset.props,
					source_url: link,
					title: "synthetic title",
				},
			},
		},
		"system",
	);
	expect(added.status).toBe(200);
	return added.body.changed_ids[0];
}
const noteAdd = (
	p: Proj,
	reference: string,
	actor: string,
	id: string,
	text: string,
	at_us: number,
	end_us?: number,
) =>
	apply(
		p,
		{
			type: "note.add",
			params: {
				id,
				text,
				at_us,
				reference_id: reference,
				...(end_us ? { end_us } : {}),
			},
		},
		actor,
	);

async function saved(url: string, style?: string): Promise<string> {
	const imp = await call("/api/discover/import", { url });
	expect(imp.status).toBe(200);
	const id = imp.body.candidate.id;
	expect((await call(`/api/discover/candidates/${id}/save`, {})).status).toBe(
		200,
	);
	if (style)
		expect(
			(await call(`/api/discover/candidates/${id}/tag`, { style })).status,
		).toBe(200);
	return id;
}
const candidate = async (id: string) =>
	(await call(`/api/discover/candidates/${id}`)).body.candidate;

/** What a note says apart from its id: the thing a copy has to keep. */
const shape = (n: {
	text: string;
	at_us: number;
	end_us?: number;
	author: string;
	status: string;
	resolution?: { by: string; text?: string };
}) => ({
	text: n.text,
	at_us: n.at_us,
	end_us: n.end_us ?? null,
	author: n.author,
	status: n.status,
	resolved_by: n.resolution?.by ?? null,
	resolved_text: n.resolution?.text ?? null,
});
const sorted = <T>(rows: T[]) =>
	[...rows].sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));

// the source side, filled in beforeAll
let analysis: Proj;
let refA = "";
let refB = "";
let sourceNotes: ReturnType<typeof shape>[] = [];

beforeAll(async () => {
	root = mkdtempSync(join("/tmp", "fc-style-refs."));
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();

	// the analysis project: A (four notes of three authors, one a span, one resolved, and a 소리 분리), B (one note),
	// F (tagged with another style)
	analysis = await newProject("analysis");
	refA = await addReference(analysis, "ref-a.mp4", LINK(IDS.a));
	refB = await addReference(
		analysis,
		"ref-b.mp4",
		"https://youtu.be/bbbbbbbbbbb",
	);
	const refF = await addReference(analysis, "ref-f.mp4", LINK(IDS.f));
	expect(
		(
			await apply(
				analysis,
				{
					type: "reference.set_stems",
					params: {
						reference_id: refA,
						vocals_path: "media/stems/run_1/vocals.wav",
						background_path: "media/stems/run_1/background.wav",
						separated_with: "synthetic",
					},
				},
				"system",
			)
		).status,
	).toBe(200);
	await noteAdd(analysis, refA, "system", "na1", "편집점: 1.0s", 1_000_000);
	await noteAdd(analysis, refA, "ai", "na2", "구간 가설", 500_000, 1_500_000);
	await noteAdd(analysis, refA, "human", "na3", "사람의 메모", 200_000);
	await noteAdd(analysis, refA, "human", "na4", "끝난 메모", 300_000);
	expect(
		(
			await apply(
				analysis,
				{
					type: "note.resolve",
					params: { note_id: "na4", text: "확인함" },
				},
				"human",
			)
		).status,
	).toBe(200);
	await noteAdd(analysis, refB, "human", "nb1", "B의 메모", 100_000);
	await noteAdd(analysis, refF, "human", "nf1", "F의 메모", 100_000);
	const source = await docOf(analysis);
	sourceNotes = (source.notes ?? [])
		.filter((n) => n.reference_id === refA || n.reference_id === refB)
		.map(shape);
	expect(sourceNotes).toHaveLength(5);

	// the candidates: A, F (another style) are downloaded into the analysis project (B's candidate comes later); C was never downloaded; D, E, G
	// were downloaded into projects that are then gone, lost their video file, or had the file changed
	await saved(LINK(IDS.a));
	await saved(LINK(IDS.f));
	const link = await call("/api/discover/link", { project_id: analysis.id });
	expect(link.status).toBe(200);
	for (const [name, id, link_] of [
		["gone-project", IDS.d, LINK(IDS.d)],
		["nofile-project", IDS.e, LINK(IDS.e)],
		["changed-project", IDS.g, LINK(IDS.g)],
	] as const) {
		const proj = await newProject(name);
		await addReference(proj, "ref.mp4", link_);
		await noteAdd(
			proj,
			(await docOf(proj)).assets[0]?.id ?? "",
			"human",
			`n_${id}`,
			"메모",
			100_000,
		);
		// the candidate must exist before the link can be recorded
		await saved(LINK(id), STYLE);
		expect(
			(await call("/api/discover/link", { project_id: proj.id })).status,
		).toBe(200);
		expect((await call(`/api/projects/${proj.id}/close`, {})).status).toBe(200);
		if (name === "gone-project")
			rmSync(proj.dir, { recursive: true, force: true });
		if (name === "nofile-project")
			rmSync(join(proj.dir, "media/imported/ref.mp4"));
		if (name === "changed-project")
			appendFileSync(join(proj.dir, "media/imported/ref.mp4"), "changed");
	}
});
afterAll(async () => {
	await daemon?.stop();
	rmSync(root, { recursive: true, force: true });
});

describe("tagging and linking", () => {
	test("a style is validated, only a saved candidate takes one, unsave releases it", async () => {
		const imp = await call("/api/discover/import", {
			url: LINK("iiiiiiiiiii"),
		});
		const id = imp.body.candidate.id;
		const unsaved = await call(`/api/discover/candidates/${id}/tag`, {
			style: STYLE,
		});
		expect(unsaved.status).toBe(409);
		expect(unsaved.body.error.code).toBe("not_saved");
		await call(`/api/discover/candidates/${id}/save`, {});
		const unknown = await call(`/api/discover/candidates/${id}/tag`, {
			style: "no-such-style",
		});
		expect(unknown.status).toBe(400);
		expect(unknown.body.error.code).toBe("unknown_style");
		expect(unknown.body.error.message).toContain("dev-demo");
		const missing = await call(`/api/discover/candidates/${id}/tag`, {});
		expect(missing.status).toBe(400);
		// tagging twice is one tag; untag of a style that is not there is not an error
		await call(`/api/discover/candidates/${id}/tag`, { style: STYLE });
		const again = await call(`/api/discover/candidates/${id}/tag`, {
			style: STYLE,
		});
		expect(again.body.candidate.styles).toEqual([STYLE]);
		const other = await call(`/api/discover/candidates/${id}/untag`, {
			style: "tips",
		});
		expect(other.status).toBe(200);
		expect(other.body.candidate.styles).toEqual([STYLE]);
		const gone = await call(`/api/discover/candidates/${id}/untag`, {
			style: STYLE,
		});
		expect(gone.body.candidate.styles).toBeUndefined();
		await call(`/api/discover/candidates/${id}/tag`, { style: "tips" });
		const unsaved2 = await call(`/api/discover/candidates/${id}/unsave`, {});
		expect(unsaved2.body.candidate.styles).toBeUndefined();
	});

	test("link finds the candidate by the video, not the spelling of the link", async () => {
		const a = await candidate(`youtube:${IDS.a}`);
		expect(a.downloads).toHaveLength(1);
		expect(a.downloads[0]).toMatchObject({
			project_dir: analysis.dir,
			asset_id: refA,
		});
		// B was added with a youtu.be link; the candidate was saved with a shorts link
		await saved(LINK(IDS.b));
		const link = await call("/api/discover/link", { project_id: analysis.id });
		expect(link.status).toBe(200);
		const linked = link.body.linked.map(
			(l: { candidate_id: string }) => l.candidate_id,
		);
		expect(linked).toContain(`youtube:${IDS.b}`);
		// linking again is not a second record
		expect((await candidate(`youtube:${IDS.b}`)).downloads).toHaveLength(1);
		const none = await call("/api/discover/link", {});
		expect(none.status).toBe(400);
		const absent = await call("/api/discover/link", {
			project: join(root, "no-such-folder"),
		});
		expect(absent.status).toBe(404);
	});
});

describe("starting from a script style", () => {
	const tag = async (id: string, style: string) =>
		call(`/api/discover/candidates/${id}/tag`, { style });
	let started: Proj;
	let startedAnswer: Answer;

	beforeAll(async () => {
		// A, B tagged (B was saved above), C was never downloaded, F carries another style
		await tag(`youtube:${IDS.a}`, STYLE);
		await tag(`youtube:${IDS.b}`, STYLE);
		await tag(`youtube:${IDS.f}`, "tips");
		await saved(LINK(IDS.c), STYLE);
	});

	test("the references and notes come over, off every track, and the skips say why", async () => {
		const control = await newProject("control");
		const controlStart = await start(control, "post-story");
		expect(controlStart.body.style_references).toEqual({
			style: "post-story",
			added: [],
			skipped: [],
		});
		const controlDoc = await docOf(control);

		started = await newProject("started");
		startedAnswer = await start(started, STYLE);
		expect(startedAnswer.status).toBe(200);
		const report = startedAnswer.body.style_references;
		expect(report.style).toBe(STYLE);
		expect(
			report.added.map((a: { candidate_id: string }) => a.candidate_id),
		).toEqual([`youtube:${IDS.a}`, `youtube:${IDS.b}`]);
		expect(
			Object.fromEntries(
				report.skipped.map((s: { candidate_id: string; reason: string }) => [
					s.candidate_id,
					s.reason,
				]),
			),
		).toEqual({
			[`youtube:${IDS.c}`]: "not_downloaded",
			[`youtube:${IDS.d}`]: "source_project_missing",
			[`youtube:${IDS.e}`]: "source_file_missing",
			[`youtube:${IDS.g}`]: "source_file_changed",
		});
		// every skip names the place it stopped
		for (const s of report.skipped)
			if (s.reason !== "not_downloaded") expect(s.detail).toBeTruthy();

		const doc = await docOf(started);
		expect(doc.frame).toBe("letterbox");
		expect(doc.style).toBe(STYLE);
		const refs = doc.assets.filter((a) => a.kind === "reference");
		expect(refs).toHaveLength(2);
		const notes = (doc.notes ?? []).filter((n) =>
			refs.some((r) => r.id === n.reference_id),
		);
		// as many notes as the source references hold, each with its time, span, author and state
		expect(notes).toHaveLength(5);
		expect(sorted(notes.map(shape))).toEqual(sorted(sourceNotes));
		expect(notes.every((n) => (n.anchor ?? null) === null)).toBe(true);

		// the facts of the source reference came over; the 소리 분리 of the source did not (its files stay there)
		const first = refs.find((r) => r.name === "ref-a.mp4");
		expect(first?.props.source_url).toBe(LINK(IDS.a));
		expect(first?.props.title).toBe("synthetic title");
		expect(first?.props.vocals_path).toBeUndefined();
		expect(first?.props.separated_with).toBeUndefined();
		// the video is a file of the new project, the bytes the source recorded
		const source = (await docOf(analysis)).assets.find((a) => a.id === refA);
		expect(first?.source?.path).toBe("media/imported/ref-a.mp4");
		expect(first?.source?.sha256).toBe(source?.source?.sha256);
		const copy = join(started.dir, first?.source?.path ?? "none");
		expect(readFileSync(copy)).toEqual(
			readFileSync(join(analysis.dir, "media/imported/ref-a.mp4")),
		);
		expect(readdirSync(join(started.dir, "media/imported")).sort()).toEqual([
			"ref-a.mp4",
			"ref-b.mp4",
		]);

		// no track got anything: the same tracks and segments as a start of the same frame without references
		const segments = (d: VideoDocument) =>
			d.tracks.flatMap((t) => t.segments.map((s) => s.id)).sort();
		expect(segments(doc)).toEqual(segments(controlDoc));
		expect(
			doc.tracks
				.flatMap((t) => t.segments)
				.some((s) => s.asset_id === first?.id),
		).toBe(false);
	});

	test("one undo takes the whole start back, one redo returns it", async () => {
		const summary = (await call(`/api/projects/${started.id}`)).body.project;
		const entries = summary.undo as {
			label: string;
			group: string | null;
			actor: string;
		}[];
		// the start, then the fill: system (assets and the system note), ai, human, and the human resolve
		expect(entries[0]?.label).toBe("Start from frame letterbox");
		const rest = entries.slice(1);
		expect(rest.length).toBeGreaterThanOrEqual(3);
		for (const e of rest) expect(e.label).toBe("스타일 레퍼런스 넣기");
		expect(new Set(entries.map((e) => e.group)).size).toBe(1);
		expect(entries[0]?.group).toMatch(/^start_/);
		expect(rest.map((e) => e.actor)).toContain("system");
		expect(rest.map((e) => e.actor)).toContain("human");

		const undo = await call(`/api/projects/${started.id}/undo`, {});
		expect(undo.body.undone).toHaveLength(entries.length);
		const empty = await docOf(started);
		expect(empty.frame).toBeUndefined();
		expect(empty.assets.filter((a) => a.kind === "reference")).toHaveLength(0);
		expect(empty.notes ?? []).toHaveLength(0);
		const redo = await call(`/api/projects/${started.id}/redo`, {});
		expect(redo.body.redone).toHaveLength(entries.length);
		const back = await docOf(started);
		expect(back.assets.filter((a) => a.kind === "reference")).toHaveLength(2);
		expect(back.notes ?? []).toHaveLength(5);
	});

	test("a closed source project is read from its file: no lock, nothing written there", async () => {
		expect((await call(`/api/projects/${analysis.id}/close`, {})).status).toBe(
			200,
		);
		const file = join(analysis.dir, "document.json");
		const before = readFileSync(file);
		const proj = await newProject("started-closed");
		const answer = await start(proj, STYLE);
		expect(answer.status).toBe(200);
		expect(answer.body.style_references.added).toHaveLength(2);
		const doc = await docOf(proj);
		expect(doc.assets.filter((a) => a.kind === "reference")).toHaveLength(2);
		expect(doc.notes ?? []).toHaveLength(5);
		// the source project was only read
		expect(readFileSync(file)).toEqual(before);
		expect(existsSync(join(analysis.dir, ".fishcut/daemon.lock"))).toBe(false);
		const open = (await call("/api/projects")).body.projects as {
			path: string;
		}[];
		expect(open.some((p) => p.path === analysis.dir)).toBe(false);
	});

	test("a start that is not the first, a dry run, or a batch without a style puts nothing in", async () => {
		// the frame is set already
		const again = await start(started, STYLE);
		expect(again.status).toBe(200);
		expect(again.body.style_references).toBeUndefined();
		const second = await newProject("dry");
		const dry = await apply(
			second,
			{ type: "frame.apply", params: { frame: "letterbox", style: STYLE } },
			"ai",
			{ dry_run: true },
		);
		expect(dry.body.style_references).toBeUndefined();
		const plain = await apply(second, {
			type: "frame.apply",
			params: { frame: "letterbox" },
		});
		expect(plain.body.style_references).toBeUndefined();
		const doc = await docOf(second);
		expect(doc.assets.filter((a) => a.kind === "reference")).toHaveLength(0);
	});

	test("the answer's base after the references fits the next apply (#1889)", async () => {
		const proj = await newProject("base-after-fill");
		const answer = await start(proj, STYLE);
		expect(answer.status).toBe(200);
		expect(answer.body.style_references.added.length).toBeGreaterThan(0);
		const summary = (await call(`/api/projects/${proj.id}`)).body.project;
		expect(answer.body.base_revision).toBe(summary.base_revision);
		expect(answer.body.revision).toBe(summary.revision);
		const next = await apply(
			proj,
			{ type: "track.add", params: { id: "t_next", type: "visual" } },
			"ai",
			{ base_revision: answer.body.base_revision },
		);
		expect(next.status).toBe(200);
	});

	test("an edit of another client while the references are filled is not in the answer's base (#1919)", async () => {
		const proj = await newProject("base-race");
		const project = daemon.projects.get(proj.id);
		const order: string[] = [];
		let armed = true;
		const stop = project.subscribe((e) => {
			if (e.event !== "committed" || !armed) return;
			armed = false;
			// the start's own entry is in; the fill runs next and waits on its first file read: the screen's edit lands
			// then, before the answer
			queueMicrotask(() => {
				const other = project.apply({
					commands: {
						type: "track.add",
						params: { id: "t_screen", type: "visual" },
					},
					actor: "human",
					label: "screen edit",
				});
				expect(other.ok).toBe(true);
				order.push("screen edit");
			});
		});
		const answer = await start(proj, STYLE);
		order.push("answer");
		stop();
		expect(answer.status).toBe(200);
		expect(answer.body.style_references.added.length).toBeGreaterThan(0);
		expect(order).toEqual(["screen edit", "answer"]);
		// the caller never read the screen's edit: a batch sent with the answer's base must not land on it
		const next = await apply(
			proj,
			{ type: "track.add", params: { id: "t_blind", type: "visual" } },
			"ai",
			{ base_revision: answer.body.base_revision },
		);
		expect(next.status).toBe(409);
		expect(next.body.error.code).toBe("revision_changed");
		// the answer's revision and base name one document
		expect(answer.body.base_revision.split("#")[1]).toBe(
			String(answer.body.revision),
		);
	});

	test("a start with a style no candidate has is as it was, and a refused start leaves no reference", async () => {
		const none = await newProject("none");
		const answer = await start(none, "tips");
		// letterbox does not fit tips: refused, as before (no entry, no style)
		expect(answer.status).toBeGreaterThanOrEqual(400);
		const doc = await docOf(none);
		expect(doc.frame).toBeUndefined();
		expect(doc.assets.filter((a) => a.kind === "reference")).toHaveLength(0);
		const entries = (await call(`/api/projects/${none.id}`)).body.project.undo;
		expect(entries).toHaveLength(0);
	});

	test("a video that is reached through a symlink out of the source project is not copied", async () => {
		const proj = await newProject("linked-project");
		await addReference(proj, "ref.mp4", LINK(IDS.h));
		await saved(LINK(IDS.h), "fact-narration");
		expect(
			(await call("/api/discover/link", { project_id: proj.id })).status,
		).toBe(200);
		expect((await call(`/api/projects/${proj.id}/close`, {})).status).toBe(200);
		// the folder the file sits in becomes a link to a folder outside the project, holding the same bytes
		const outside = join(root, "outside");
		renameSync(join(proj.dir, "media/imported"), outside);
		symlinkSync(outside, join(proj.dir, "media/imported"));
		const target = await newProject("linked-target");
		const answer = await start(target, "fact-narration");
		expect(answer.status).toBe(200);
		expect(answer.body.style_references.added).toEqual([]);
		expect(
			answer.body.style_references.skipped.map(
				(k: { reason: string }) => k.reason,
			),
		).toEqual(["source_file_missing"]);
		expect(existsSync(join(target.dir, "media/imported/ref.mp4"))).toBe(false);
	});

	test("among several downloads the one with the most notes comes over, and a gone one is passed over", async () => {
		// one video downloaded into three projects: the oldest has two notes, the next none, the newest is then deleted
		const places: Proj[] = [];
		for (const [name, notes] of [
			["multi-notes", 2],
			["multi-bare", 0],
			["multi-gone", 1],
		] as const) {
			const proj = await newProject(name);
			const ref = await addReference(proj, "ref.mp4", LINK(IDS.j));
			for (let i = 0; i < notes; i++)
				await noteAdd(
					proj,
					ref,
					"human",
					`n_${name}_${i}`,
					`메모 ${i}`,
					100_000 * (i + 1),
				);
			if (places.length === 0) await saved(LINK(IDS.j), "post-story");
			expect(
				(await call("/api/discover/link", { project_id: proj.id })).status,
			).toBe(200);
			expect((await call(`/api/projects/${proj.id}/close`, {})).status).toBe(
				200,
			);
			places.push(proj);
		}
		expect((await candidate(`youtube:${IDS.j}`)).downloads).toHaveLength(3);
		rmSync(places[2]?.dir ?? "", { recursive: true, force: true });
		const target = await newProject("multi-target");
		const answer = await start(target, "post-story");
		expect(answer.status).toBe(200);
		const report = answer.body.style_references;
		expect(report.skipped).toEqual([]);
		expect(report.added).toHaveLength(1);
		expect(report.added[0].from.project_dir).toBe(places[0]?.dir);
		expect(report.added[0].notes).toBe(2);
		expect((await docOf(target)).notes?.map((n) => n.text).sort()).toEqual([
			"메모 0",
			"메모 1",
		]);
	});

	test("with every source gone the start still succeeds and reports each skip", async () => {
		rmSync(analysis.dir, { recursive: true, force: true });
		const proj = await newProject("all-gone");
		const answer = await start(proj, STYLE);
		expect(answer.status).toBe(200);
		const report = answer.body.style_references;
		expect(report.added).toEqual([]);
		expect(
			Object.fromEntries(
				report.skipped.map((s: { candidate_id: string; reason: string }) => [
					s.candidate_id,
					s.reason,
				]),
			),
		).toEqual({
			[`youtube:${IDS.a}`]: "source_project_missing",
			[`youtube:${IDS.b}`]: "source_project_missing",
			[`youtube:${IDS.c}`]: "not_downloaded",
			[`youtube:${IDS.d}`]: "source_project_missing",
			[`youtube:${IDS.e}`]: "source_file_missing",
			[`youtube:${IDS.g}`]: "source_file_changed",
		});
		const doc = await docOf(proj);
		expect(doc.frame).toBe("letterbox");
		expect(doc.assets.filter((a) => a.kind === "reference")).toHaveLength(0);
		// the single start entry: nothing else was recorded
		expect(
			(await call(`/api/projects/${proj.id}`)).body.project.undo,
		).toHaveLength(1);
	});
});

describe("startStyleOf", () => {
	const blank = { assets: [] } as unknown as VideoDocument;
	const start = {
		type: "frame.apply",
		params: { frame: "letterbox", style: "dev-demo" },
	};
	test("only a first start with a style counts", () => {
		expect(startStyleOf(start, blank)).toBe("dev-demo");
		expect(startStyleOf([{ type: "note.add" }, start], blank)).toBe("dev-demo");
		expect(
			startStyleOf(
				{ type: "frame.apply", params: { frame: "letterbox" } },
				blank,
			),
		).toBeUndefined();
		expect(
			startStyleOf(start, { ...blank, frame: "letterbox" } as VideoDocument),
		).toBeUndefined();
		expect(
			startStyleOf(start, {
				assets: [{ kind: "reference" }],
			} as unknown as VideoDocument),
		).toBeUndefined();
	});
});

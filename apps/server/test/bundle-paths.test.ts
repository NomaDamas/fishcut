// What `importBundle` refuses to write (#2628, #2651): a received bundle must not plant a file an agent takes its
// instructions from, Git, Fishcut's own state or any hidden name, nor put a file where its document has none or one
// that is no media of the asset's kind. Only a name with no extension right under media/imported/ may say nothing.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readDraftLinkState } from "@fishcut/core/capcut/draft-sync";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	BUNDLE_DOCUMENT,
	BUNDLE_MANIFEST,
	type BundleManifest,
	bundleFilePath,
} from "@fishcut/core/project";
import {
	createLanguageVersion,
	exportBundle,
	importBundle,
} from "../src/bundle.ts";
import { ProjectRegistry } from "../src/projects.ts";

const bytes = Buffer.from("sound");
const sha = (content: Buffer) =>
	new Bun.CryptoHasher("sha256").update(content).digest("hex");
const sha256 = sha(bytes);

let root: string;
let count = 0;
const fresh = () => join(root, `n${++count}`);
const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const registry = () => new ProjectRegistry(runner);

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "fc-bundle-paths-"));
});
afterAll(() => {
	rmSync(root, { recursive: true, force: true });
});

const PROPS = {
	audio: { duration_us: 100 },
	image: { width: 20, height: 20 },
	video: { duration_us: 100, width: 20, height: 20 },
	reference: { duration_us: 100, width: 20, height: 20 },
};

/** A bundle of a project whose one asset points at `path`, made by the real export. */
async function bundleWith(
	path: string,
	{
		name,
		content = bytes,
		kind = "audio",
		gone = false,
	}: {
		name?: string;
		content?: Buffer;
		kind?: keyof typeof PROPS;
		/** The file is lost before the export, which then leaves it out. */
		gone?: boolean;
	} = {},
): Promise<string> {
	const projects = registry();
	try {
		const project = projects.open(fresh(), {
			create: true,
			name: "sent",
		}).project;
		mkdirSync(dirname(join(project.dir, path)), { recursive: true });
		writeFileSync(join(project.dir, path), content);
		const edit = project.apply({
			actor: "system",
			label: "one asset",
			commands: [
				{
					type: "asset.add",
					params: {
						id: "sound",
						kind,
						...(name ? { name } : {}),
						source: { root: "project", path, sha256: sha(content) },
						props: PROPS[kind],
					},
				},
			],
		});
		expect(edit.ok).toBe(true);
		if (gone) rmSync(join(project.dir, path));
		const out = `${fresh()}.fishcut-bundle`;
		await exportBundle(project, out);
		return out;
	} finally {
		projects.closeAll();
	}
}

/** The bundle of `from` with another manifest; `files` holds the bytes the new manifest lists. */
async function rewritten(
	from: string,
	change: (manifest: BundleManifest) => unknown,
): Promise<Uint8Array> {
	const entries = await new Bun.Archive(await Bun.file(from).bytes()).files();
	const manifest: BundleManifest = JSON.parse(
		(await entries.get(BUNDLE_MANIFEST)?.text()) ?? "",
	);
	return new Bun.Archive({
		[BUNDLE_MANIFEST]: JSON.stringify(change(manifest)),
		[BUNDLE_DOCUMENT]: (await entries.get(BUNDLE_DOCUMENT)?.text()) ?? "",
		[bundleFilePath(sha256)]: bytes,
	}).bytes();
}

/** Imports into a folder that does not exist and, without `into`, under an empty projects folder. */
async function refused(bundle: string | Uint8Array, naming: string) {
	const projects = registry();
	const into = fresh();
	const projectsRoot = fresh();
	try {
		for (const where of [{ into }, { projectsRoot }])
			await expect(
				importBundle(projects, { bundle, ...where }),
			).rejects.toMatchObject({
				status: 422,
				body: {
					code: "bundle_invalid",
					message: expect.stringContaining(naming),
				},
			});
		expect(existsSync(into)).toBe(false);
		expect(existsSync(projectsRoot) ? readdirSync(projectsRoot) : []).toEqual(
			[],
		);
	} finally {
		projects.closeAll();
	}
}

async function accepted(bundle: string | Uint8Array, path: string) {
	const projects = registry();
	try {
		const { project, result } = await importBundle(projects, {
			bundle,
			into: fresh(),
		});
		expect(result.missing).toEqual([]);
		expect(readFileSync(join(project.dir, path))).toEqual(bytes);
	} finally {
		projects.closeAll();
	}
}

test.each([
	// an agent's instructions, in any case, spelling and folder
	"AGENTS.md",
	"agents.md",
	"AGENT\u017f.md",
	"AGENTS.override.md",
	"notes/Claude.MD",
	"CLAUDE.local.md",
	"GEMINI.md",
	"a/SKILL.md",
	".mcp.json",
	"media/.claude/x.wav",
	".Codex/config.toml",
	"a/.pi/b.wav",
	".agents/skills/x/y.md",
	".cursor/rules/a.mdc",
	".gemini/settings.json",
	".omp/x.wav",
	// Git, and the file that makes a folder a bare repository
	".git/config",
	"sub/.GIT/hooks/pre-commit",
	"HEAD",
	"media/head",
	// Fishcut's own state
	"stages.json",
	"media/\ufb06ages.json",
	"s\u200btages.json",
	"media/Document.json",
	".fishcut/x.wav",
	".Fishcut-notes.wav",
	"media/.document.json.tmp",
	// the lock of a draft project's edits
	"edit.lock",
	"Edit.Lock",
	"media/EDIT.LOCK.BREAK",
	// any hidden name, whoever reads it
	".cursorrules",
	".github/copilot-instructions.md",
	".vscode/tasks.json",
	".windsurf/rules/a.md",
	"media/.env",
	"media/.claude-notes.wav",
	"a/.hidden/b.wav",
	"\u200b.cursorrules",
])(
	"a bundle with an asset at %s is refused before a folder is made",
	async (path) => {
		await refused(
			await bundleWith(path),
			`${path} is a hidden name or one kept`,
		);
	},
);

test("a name that only looks like one of them is written", async () => {
	for (const path of [
		"media/imported/agents.md.wav",
		"media/imported/head.wav",
		"HEAD/clip.wav",
		"media/git/x.wav",
		"media/take.2/x.wav",
		"media/imported/link.json.wav",
		"media/my-stages.wav",
	])
		await accepted(await bundleWith(path), path);
});

test("a bundle cannot bring the link that makes a folder a draft project", async () => {
	const draft = fresh();
	mkdirSync(draft);
	const link = Buffer.from(
		JSON.stringify({
			schema: "fishcut.capcut-draft-link",
			draft,
			timeline_sha256: "0".repeat(64),
		}),
	);
	// the daemon reads this file of a project folder as its link to a CapCut draft, which it then writes
	const planted = fresh();
	mkdirSync(planted);
	writeFileSync(join(planted, "link.json"), link);
	expect(readDraftLinkState(planted).link?.draft).toBe(draft);
	for (const path of ["link.json", "LINK.JSON", "Link.Json", "media/link.json"])
		await refused(
			await bundleWith(path, { content: link }),
			`${path} is a hidden name or one kept`,
		);
});

// files a program reads by their name and then acts on (#2651)
test.each([
	// the AI chat's production notes
	"brief.md",
	"facts.md",
	"fewshot_prompt.md",
	"script.txt",
	"draft_1.md",
	"review_1.md",
	// `reference remake` copies the files these name
	"analysis/sfx-match/ref-1/sfx-match.json",
	"analysis/references/ref/bgm/bgm.json",
	// the daemon's version list takes the draft this names
	"capcut-source/draft_meta_info.json",
	// the media folder is no exception: jobs read pages, scripts and settings wherever they are pointed
	"media/index.html",
	"media/scene.py",
	"media/module.json",
	"media/3d/overlap.json",
	"media/x.js",
	"media/x.md",
	"media/a.ts", // TypeScript too
	"media/imported/a.ts",
	// a bare name only right where imports land, spelled as they spell it
	"media/a",
	"media/imported/deep/a",
	"Media/imported/a",
])("a bundle cannot plant %s as an asset", async (path) => {
	await refused(await bundleWith(path), `${path} is not a media file`);
});

test("a file is written when it is media the asset's kind can hold", async () => {
	for (const [kind, path] of [
		["audio", "media/talk.mp4"], // a sound alone in a video file
		["audio", "media/old.wma"], // the CapCut import copies these
		["video", "media/cam.M2TS"],
		["video", "media/loop.gif"], // a CapCut draft's video may point at a picture
		["video", "media/still.png"],
		["reference", "media/source.webm"],
		["image", "media/photo.heic"],
		["image", "media/sticker.image"], // the name CapCut's cache gives a picture
	] as const)
		await accepted(await bundleWith(path, { kind }), path);
	for (const [kind, path] of [
		["audio", "media/a.png"],
		["video", "media/a.wav"],
		["video", "media/sticker.image"], // the CapCut import takes it as a picture only
		["image", "media/b.mp4"],
		["reference", "media/b.gif"],
		["audio", "media/a.ts"], // the importer takes it by what it holds; no list names it
		["audio", "media/a"],
	] as const)
		await refused(
			await bundleWith(path, { kind }),
			`${path} is not a media file`,
		);
});

// the importer takes these by what they hold and keeps the name, so a person's own bundle has to open again (#2651)
test.each([
	["audio", "media/imported/book.m4b"],
	["audio", "media/imported/memo.caf"],
	["audio", "media/imported/call.amr"],
	["video", "media/imported/clip.ogv"],
	["image", "media/imported/photo.jfif"],
	["image", "media/imported/moving.apng"],
	["audio", "media/imported/a"],
] as const)("a %s asset at %s goes out and comes back", async (kind, path) => {
	await accepted(await bundleWith(path, { kind }), path);
});

test("a file left out of the bundle is not judged: nothing is written there", async () => {
	const projects = registry();
	try {
		const { result } = await importBundle(projects, {
			bundle: await bundleWith("media/lost.ts", { gone: true }),
			into: fresh(),
		});
		expect(result.missing.map((m) => [m.path, m.reason])).toEqual([
			["media/lost.ts", "missing"],
		]);
	} finally {
		projects.closeAll();
	}
});

test("a path the document's asset does not have is refused", async () => {
	const sent = await bundleWith("media/a.wav");
	const listing = (assets: unknown) =>
		rewritten(sent, (manifest) => ({
			...manifest,
			files: [{ sha256, bytes: bytes.length, assets }],
		}));
	// an asset the document does not have
	await refused(
		await listing([
			{ id: "sound", path: "media/a.wav" },
			{ id: "ghost", path: "notes/x.txt" },
		]),
		"notes/x.txt",
	);
	// the asset's id, another path
	await refused(
		await listing([{ id: "sound", path: "media/b.wav" }]),
		"media/b.wav",
	);
	// an instruction file no asset points at (the report on #2572)
	await refused(
		await listing([
			{ id: "sound", path: "media/a.wav" },
			{ id: "sound", path: "AGENTS.md" },
		]),
		"AGENTS.md",
	);
	for (const assets of [[null], [{ id: "sound" }], [{ id: 1, path: 2 }]])
		await refused(await listing(assets), "manifest.json");
});

test("a left out library sound is not restored under another or a kept name", async () => {
	const lib = join(fresh(), "audio");
	mkdirSync(join(lib, "sfx"), { recursive: true });
	writeFileSync(join(lib, "sfx/chime.wav"), bytes);
	writeFileSync(
		join(lib, "index.jsonl"),
		JSON.stringify({
			id: "sfx_026",
			kind: "sfx",
			name: "chime",
			path: "audio/sfx/chime.wav",
		}),
	);
	const previous = process.env.FISHCUT_LIBRARY_AUDIO_DIR;
	process.env.FISHCUT_LIBRARY_AUDIO_DIR = lib;
	try {
		await refused(
			await bundleWith("CLAUDE.md", { name: "sfx_026-chime.wav" }),
			"CLAUDE.md is a hidden name or one kept",
		);
		await refused(
			await bundleWith("brief.md", { name: "sfx_026-chime.wav" }),
			"brief.md is not a media file",
		);
		const sent = await bundleWith("media/chime.wav", {
			name: "sfx_026-chime.wav",
		});
		await accepted(sent, "media/chime.wav");
		await refused(
			await rewritten(sent, (manifest) => ({
				...manifest,
				left_out: manifest.left_out.map((left) => ({
					...left,
					path: "media/other.wav",
				})),
			})),
			"media/other.wav",
		);
	} finally {
		if (previous === undefined) delete process.env.FISHCUT_LIBRARY_AUDIO_DIR;
		else process.env.FISHCUT_LIBRARY_AUDIO_DIR = previous;
	}
});

// A language version is made from a project on this computer, where an ordinary edit can point the document at any name
// below the folder.
test("a language version copies no asset file under a name Fishcut owns", async () => {
	const projects = registry();
	try {
		const source = projects.open(fresh(), {
			create: true,
			name: "owned assets",
		}).project;
		const owned = ["stages.json", "link.json"];
		const edit = source.apply({
			actor: "ai",
			label: "sounds on owned names",
			commands: owned.map((path, i) => ({
				type: "asset.add",
				params: {
					id: `owned-${i}`,
					kind: "audio",
					source: { root: "project", path, sha256 },
					props: { duration_us: 100 },
				},
			})),
		});
		expect(edit.ok).toBe(true);
		for (const path of owned) writeFileSync(join(source.dir, path), "{}");

		const into = fresh();
		const { project } = await createLanguageVersion(projects, source, {
			language: "en",
			into,
		});
		expect(owned.filter((path) => existsSync(join(into, path)))).toEqual([]);
		// an ordinary project, which still names both assets and reports them offline
		expect(project.isDraft).toBe(false);
		expect(project.doc.assets.map((a) => a.source?.path)).toEqual(owned);
	} finally {
		projects.closeAll();
	}
});

// #2726: the same as a 새 판: a drag that is not let go may still be taken back
test("a language version is not made while a drag is not let go", async () => {
	const projects = registry();
	try {
		const source = projects.open(fresh(), {
			create: true,
			name: "dragged",
		}).project;
		const into = fresh();
		const gesture = source.beginGesture({ actor: "system", label: "끌기" });
		await expect(
			createLanguageVersion(projects, source, { language: "en", into }),
		).rejects.toMatchObject({
			status: 409,
			body: { code: "language_version_source_busy", retryable: true },
		});
		expect(existsSync(into)).toBe(false);

		source.cancelGesture(gesture);
		await createLanguageVersion(projects, source, { language: "en", into });
		expect(existsSync(join(into, "document.json"))).toBe(true);
	} finally {
		projects.closeAll();
	}
});

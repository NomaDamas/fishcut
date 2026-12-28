// GET /api/publishing/words (#2876): for each post, the words on the picture of the project it was published from, on a
// publisher with saved state, invented posts and projects in a temporary folder. No service is called.
import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { MemoryVault, Publisher } from "@fishcut/core/publishing";
import type { ApiError } from "../src/errors.ts";
import { ProjectRegistry } from "../src/projects.ts";
import { postWordsRoute } from "../src/publishing/post-words.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "fishcut-words-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const kinds = createDefaultKinds();
const AT = new Date(Date.now() - 2 * 86_400_000).toISOString();

function document(name: string, ...words: string[]): VideoDocument {
	return {
		...createDocument({ name }),
		tracks: [
			createTrack({
				id: "t",
				type: "visual",
				layer: 1,
				segments: words.map((_, i) =>
					createSegment(kinds, {
						id: `s${i}`,
						kind: "text",
						asset_id: `a${i}`,
						at_us: i * 1_000_000,
						duration_us: 1_000_000,
					}),
				),
			}),
		],
		assets: words.map((text, i) =>
			createAsset(kinds, { id: `a${i}`, kind: "text", props: { text } }),
		),
	};
}

/** A project folder holding `content` as its document. */
function folder(name: string, content?: string): string {
	const dir = join(root, "videos", name);
	mkdirSync(dir, { recursive: true });
	if (content !== undefined) writeFileSync(join(dir, "document.json"), content);
	return dir;
}

const WORDS = folder(
	"words",
	serializeDocument(document("words", "would you", "open it?")),
);
const COPY = folder(
	"copy",
	serializeDocument(document("copy", "would you", "open it?")),
);
const SILENT = folder("silent", serializeDocument(document("silent")));
const BROKEN = folder("broken", "{ not json");
const OPEN = folder(
	"open",
	serializeDocument(document("open", "as the daemon holds it")),
);

/** Instagram posts by number, with the folder each was published from ("" is none). */
const POSTS = [
	[1, WORDS],
	[2, WORDS],
	[3, COPY],
	[4, SILENT],
	[5, BROKEN],
	[6, join(root, "videos", "moved-away")],
	[7, ""],
	[8, OPEN],
] as const;

function world() {
	const vault = new MemoryVault();
	const publisher = new Publisher({
		dir: join(mkdtempSync(join(root, "data.")), "publishing"),
		vault,
	});
	publisher.store.saveChannel({
		id: "ig",
		platform: "instagram",
		name: "Small Harbor",
		createdAt: AT,
	});
	for (const [n, project] of POSTS)
		publisher.store.saveRecord({
			id: `record-${n}`,
			project,
			channelId: "ig",
			platform: "instagram",
			filename: "x.mp4",
			sha256: `${n}`,
			bytes: 1,
			title: `sample ${n}`,
			privacy: "public",
			postId: `v${n}`,
			status: "complete",
			approval: "a",
			createdAt: AT,
		});
	const projects = new ProjectRegistry(
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
	);
	const ask = (numbers: readonly number[], local = true) =>
		postWordsRoute(
			"GET",
			["api", "publishing", "words"],
			new URLSearchParams(numbers.map((n) => ["post", `instagram:v${n}`])),
			publisher,
			projects,
			local,
		) as unknown as
			| { ok: true; posts: { id: string; picture_words: unknown }[] }
			| undefined;
	const words = (...numbers: number[]) =>
		ask(numbers)?.posts.map((p) => p.picture_words);
	return { publisher, projects, ask, words };
}

/** Every file and folder with its size and time. */
const tree = (dir: string): string[] =>
	readdirSync(dir, { recursive: true })
		.map(String)
		.sort()
		.map((f) => {
			const s = statSync(join(dir, f));
			return `${f} ${s.size} ${s.mtimeMs}`;
		});

const LINES = {
	lines: [
		{ start_seconds: 0, text: "would you" },
		{ start_seconds: 1, text: "open it?" },
	],
};

describe("GET /api/publishing/words", () => {
	test("gives each post its project's words, and names the post that already gave the same", () => {
		const { words } = world();
		expect(words(1, 2, 3)).toEqual([
			LINES,
			{ same_as: "instagram:v1" },
			{ same_as: "instagram:v1" },
		]);
	});

	test("tells the reasons for no words apart", () => {
		const { words } = world();
		expect(words(4, 5, 6, 7)).toEqual([
			{ none: "no_text_segments" },
			{ none: "project_unreadable" },
			{ none: "project_unreadable" },
			{ none: "not_published_from_a_fishcut_project" },
		]);
	});

	test("opens no project, writes nothing and names no folder", () => {
		const { projects, ask } = world();
		const before = tree(join(root, "videos"));
		const got = ask(POSTS.map(([n]) => n));
		expect(projects.list()).toEqual([]);
		expect(tree(join(root, "videos"))).toEqual(before);
		expect(JSON.stringify(got)).not.toContain(root);
	});

	test("reads an open project's document as it is in the daemon", () => {
		const { projects, words } = world();
		projects.open(OPEN, {});
		writeFileSync(
			join(OPEN, "document.json"),
			serializeDocument(document("open", "changed behind the daemon")),
		);
		expect(words(8)).toEqual([
			{ lines: [{ start_seconds: 0, text: "as the daemon holds it" }] },
		]);
		expect(projects.list()).toHaveLength(1);
	});

	test("is the socket's only, and needs a post that the metrics hold", () => {
		const { ask } = world();
		const status = (run: () => unknown) => {
			try {
				run();
			} catch (error) {
				return `${(error as ApiError).status} ${(error as ApiError).body.code}`;
			}
			return "not refused";
		};
		expect(status(() => ask([1], false))).toBe("403 socket_only");
		expect(status(() => ask([]))).toBe("400 bad_params");
		expect(status(() => ask([99]))).toBe("404 no_post");
	});
});

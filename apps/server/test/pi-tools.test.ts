import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateToolArguments } from "@earendil-works/pi-ai";
import type {
	ExtensionToolContext,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	fishcutPiTools,
	makeProjectCreateTool,
	makeSubagentReviewTool,
	skillCatalog,
} from "../src/pi-tools.ts";
import { Project } from "../src/project.ts";

const fixtures: { folder: string; project: Project }[] = [];

function open(name: string) {
	const folder = mkdtempSync(join(tmpdir(), "fishcut-pi-tools."));
	const project = Project.open(
		folder,
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		{ create: true, name, managed: true },
	);
	fixtures.push({ folder, project });
	return project;
}

afterEach(() => {
	for (const { folder, project } of fixtures.splice(0)) {
		project.close();
		rmSync(folder, { recursive: true, force: true });
	}
});

async function call(
	tools: ToolDefinition[],
	name: string,
	params = {},
	signal?: AbortSignal,
): Promise<Record<string, unknown>> {
	const tool = tools.find((candidate) => candidate.name === name);
	if (!tool) throw new Error(`unknown test tool ${name}`);
	const result = await tool.execute(
		"test-call",
		params,
		signal,
		undefined,
		{} as ExtensionToolContext,
	);
	return {
		...(result.details as Record<string, unknown>),
		isError: result.isError,
	};
}

const rename = (name: string) => ({
	type: "document.set_name",
	params: { name },
});
const image = (id: string, name: string) => ({
	type: "asset.add",
	params: {
		id,
		kind: "image",
		name,
		source: {
			root: "project",
			path: "media/private-fixture.png",
			sha256: "a".repeat(64),
		},
		props: { width: 1080, height: 1920 },
	},
});

test("Pi previews and proposes without edits, applies one exact batch, and undoes through project history", async () => {
	const project = open("Initial");
	const tools = fishcutPiTools(project);
	const seeded = project.apply({
		commands: image("picture", "Cover image"),
		actor: "human",
		label: "Fixture",
	});
	expect(seeded.ok).toBe(true);
	const revision = project.revision;
	const committed: unknown[] = [];
	project.subscribe((event) => {
		if (event.event === "committed") committed.push(event.data);
	});
	const commands = [
		rename("Proposed title"),
		{
			type: "segment.insert",
			params: { asset_id: "picture", at_us: 0, duration_us: 1_250_000 },
		},
	];
	const plan = await call(tools, "timeline_plan", { revision, commands });
	expect(plan).toMatchObject({
		ok: true,
		duration_us: 1_250_000,
		isError: false,
	});
	expect(project.doc.tracks).toHaveLength(0);
	expect(project.doc.name).toBe("Initial");
	const proposal = await call(tools, "command_propose", {
		revision,
		commands,
		label: "Edit title and timeline",
	});
	expect(proposal).toMatchObject({ ok: true, revision });
	expect(typeof proposal.proposal_id).toBe("string");
	expect(project.history.entries).toHaveLength(1);
	expect(committed).toEqual([]);
	// The model can hold or change its input object, but only the verified copy may apply.
	commands[0] = rename("Unverified title");
	const request = { proposal_id: proposal.proposal_id };
	expect(await call(tools, "command_apply", request)).toMatchObject({
		ok: true,
		revision: revision + 1,
		changes: proposal.changes,
		entry_id: expect.any(String),
	});
	expect(project.doc.name).toBe("Proposed title");
	const saved = JSON.parse(readFileSync(project.documentPath, "utf8"));
	expect(saved.name).toBe("Proposed title");
	expect(saved.tracks[0].segments[0].duration_us).toBe(1_250_000);
	const timeline = await call(tools, "timeline_inspect", {
		track_id: saved.tracks[0].id,
	});
	expect(timeline).toMatchObject({
		ok: true,
		revision: revision + 1,
		timeline: {
			track_count: 1,
			segments: [
				{
					track_id: saved.tracks[0].id,
					asset_id: "picture",
					duration_us: 1_250_000,
				},
			],
		},
	});

	expect(project.history.entries.at(-1)).toMatchObject({
		actor: "ai",
		label: "Edit title and timeline",
	});
	expect(project.history.entries).toHaveLength(2);
	expect(committed).toHaveLength(1);
	expect(await call(tools, "command_apply", request)).toMatchObject({
		ok: false,
		code: "proposal_not_found",
		isError: true,
	});
	expect(
		await call(tools, "undo", { revision: project.revision }),
	).toMatchObject({ ok: true, revision: revision + 2 });
	expect(project.doc.name).toBe("Initial");
	expect(project.doc.tracks).toHaveLength(0);
	expect(project.history.entries).toHaveLength(1);
	expect(committed).toHaveLength(2);
});

test("intervening human edits invalidate proposals and stay outside Pi undo ownership", async () => {
	const project = open("Initial");
	const tools = fishcutPiTools(project);
	const apply = async (name: string) => {
		const proposal = await call(tools, "command_propose", {
			revision: project.revision,
			commands: [rename(name)],
		});
		return { proposal_id: proposal.proposal_id };
	};
	const stale = await apply("Stale");
	project.apply({
		commands: rename("Human"),
		actor: "human",
		label: "Human edit",
	});
	expect(await call(tools, "command_apply", stale)).toMatchObject({
		ok: false,
		code: "revision_changed",
	});
	expect(
		await call(tools, "undo", { revision: project.revision }),
	).toMatchObject({ ok: false, code: "undo_not_owned" });
	expect(
		await call(tools, "command_apply", await apply("Agent")),
	).toMatchObject({ ok: true });
	const otherSession = fishcutPiTools(project);
	expect(
		await call(otherSession, "undo", { revision: project.revision }),
	).toMatchObject({ code: "undo_not_owned" });
	project.apply({
		commands: rename("Human again"),
		actor: "human",
		label: "Human edit",
	});
	expect(
		await call(tools, "undo", { revision: project.revision }),
	).toMatchObject({ code: "undo_not_owned" });
	expect(project.doc.name).toBe("Human again");
});

test("Pi edit schemas and execution stay on their own open project and reject new file sources", async () => {
	const left = open("Left");
	const right = open("Right");
	let active = true;
	const leftTools = fishcutPiTools(left, () => active);
	const rightTools = fishcutPiTools(right);
	const rejected = await call(leftTools, "command_propose", {
		revision: left.revision,
		commands: [
			{
				type: "segment.insert",
				params: {
					asset_id: "example",
					at_us: 0,
					asset: { path: "/etc/passwd" },
				},
			},
		],
	});
	expect(rejected).toMatchObject({ ok: false, code: "command_not_allowed" });
	for (const type of [
		"asset.add",
		"draft.link",
		"file.read",
		"publish.upload",
	]) {
		expect(
			await call(leftTools, "timeline_plan", {
				revision: left.revision,
				commands: [{ type, params: { path: "/etc/passwd" } }],
			}),
		).toMatchObject({ ok: false, code: "command_not_allowed" });
	}
	const proposal = await call(leftTools, "command_propose", {
		revision: left.revision,
		commands: [rename("Left revised")],
	});
	const request = { proposal_id: proposal.proposal_id };
	expect(await call(rightTools, "command_apply", request)).toMatchObject({
		code: "proposal_not_found",
	});
	expect(
		await call(leftTools, "command_apply", request, AbortSignal.abort()),
	).toMatchObject({ code: "aborted" });
	active = false;
	expect(await call(leftTools, "command_apply", request)).toMatchObject({
		code: "project_closed",
	});
	expect([left.doc.name, right.doc.name]).toEqual(["Left", "Right"]);
});

test("media search is bounded and omits the asset locator and unrelated projects", async () => {
	const project = open("Media fixture");
	const other = open("Unrelated");
	const images = Array.from({ length: 28 }, (_, index) =>
		image(`picture_${index}`, `Example ${index}`),
	);
	expect(
		project.apply({ commands: images, actor: "human", label: "Fixture" }).ok,
	).toBe(true);
	expect(
		other.apply({
			commands: image("secret_other", "Example other"),
			actor: "human",
			label: "Fixture",
		}).ok,
	).toBe(true);
	const tools = fishcutPiTools(project);
	const result = await call(tools, "media_search", {
		query: "example",
		kind: "image",
	});
	expect(result).toMatchObject({ ok: true, total: 28, next_offset: 24 });
	expect(result.assets).toHaveLength(24);
	expect(JSON.stringify(result)).not.toContain("private-fixture.png");
	expect(JSON.stringify(result)).not.toContain("secret_other");
	expect(await call(tools, "media_search", { offset: 24 })).toMatchObject({
		ok: true,
		total: 28,
		next_offset: null,
	});
});

test("Pi SDK validates the published tool names and accepts only the declared edit envelope", () => {
	const project = open("Schema fixture");
	const tools = fishcutPiTools(
		project,
		() => true,
		join(project.dir, "test.sock"),
	);
	expect(tools.map(({ name }) => name)).toEqual([
		"fishcut_guide",
		"fishcut_cli",
		"reference_look",
		"reference_questions",
		"reference_answer",
		"project_inspect",
		"media_search",
		"timeline_inspect",
		"timeline_plan",
		"command_propose",
		"command_apply",
		"undo",
	]);
	const schema = tools.find(({ name }) => name === "command_propose");
	if (!schema) throw new Error("missing proposal schema");
	const args = { revision: project.revision, commands: [rename("New title")] };
	const toolCall = {
		type: "toolCall" as const,
		id: "schema-test",
		name: schema.name,
		arguments: args,
	};
	expect(validateToolArguments(schema, toolCall)).toEqual(args);
	expect(() =>
		validateToolArguments(schema, {
			...toolCall,
			arguments: { ...args, commands: [{ type: "asset.add", params: {} }] },
		}),
	).toThrow();
});

test("cached project guides refresh installed skills and require a grant for each tool set", async () => {
	const project = open("skills");
	const restricted = fishcutPiTools(project);
	const tools = fishcutPiTools(
		project,
		undefined,
		undefined,
		undefined,
		project.dir,
	);
	expect(skillCatalog(tools)).toBeUndefined();
	const dir = join(project.dir, "skills", "story");
	mkdirSync(dir, { recursive: true });
	const text = `---\nname: story\ndescription: Plan a story\n---\n${"A".repeat(40000)}`;
	writeFileSync(join(dir, "SKILL.md"), text);
	expect(JSON.parse(skillCatalog(tools)?.context ?? "null")).toEqual({
		skills: [{ name: "story", description: "Plan a story" }],
		selected: [],
	});
	expect(
		skillCatalog(tools, "a@story (@story-other) @story_2 @story/path")
			?.selected,
	).toEqual([]);
	expect(skillCatalog(tools, "(@story), @story! @story")?.selected).toEqual([
		"story",
	]);
	expect(skillCatalog(restricted, "@story")).toBeUndefined();
	const long = join(project.dir, "skills", "long");
	mkdirSync(long, { recursive: true });
	writeFileSync(
		join(long, "SKILL.md"),
		`---\nname: long\ndescription: Long skill\n---\n${"B".repeat(250000)}`,
	);
	expect(skillCatalog(tools, "@long")?.selected).toEqual(["long"]);
	expect(() => skillCatalog(tools, "@long @story")).toThrow(/256 KiB/);
	expect(skillCatalog(restricted)).toBeUndefined();
	const read = (args: Record<string, unknown> = {}) =>
		call(tools, "fishcut_guide", { skill: "story", ...args });
	expect(
		await call(restricted, "fishcut_guide", { skill: "story" }),
	).toMatchObject({ isError: true, code: "guide_unavailable" });
	const first = await read();
	expect(Number(first.pages)).toBeGreaterThan(1);
	let content = String(first.content);
	for (let page = 2; page <= Number(first.pages); page++)
		content += (await read({ page })).content;
	expect(content).toBe(text);
	for (const [args, why] of [
		[{ page: 999 }, "page must be between 1 and "],
		[{ path: "../SKILL.md" }, "under references/ or assets/"],
		[{ topic: "skill" }, "a skill and a topic cannot be read together"],
		[{ skill: "missing" }, "no such skill in the list"],
	] as const) {
		const refused = await read(args);
		expect(refused).toMatchObject({
			isError: true,
			code: "guide_unavailable",
		});
		expect(JSON.stringify(refused)).toContain(why);
	}
});

test("read-only Fishcut tools run in parallel while mutating tools stay sequential", () => {
	const project = open("modes");
	const tools = fishcutPiTools(
		project,
		() => true,
		join(project.dir, "test.sock"),
		undefined,
		project.dir,
		true,
		async () => "ok",
	);
	const byName = new Map(tools.map((t) => [t.name, t.executionMode]));
	for (const readOnly of [
		"fishcut_guide",
		"project_inspect",
		"media_search",
		"timeline_inspect",
		"timeline_plan",
		"subagent_review",
	]) {
		expect(byName.get(readOnly), readOnly).toBe("parallel");
	}
	for (const mutating of [
		"fishcut_cli",
		"command_propose",
		"command_apply",
		"undo",
	]) {
		expect(byName.get(mutating), mutating).toBe("sequential");
	}
	expect(makeProjectCreateTool(() => "id").executionMode).toBe("sequential");
});

test("unexpected tool errors include safe redacted diagnostic detail without leaking secrets or home paths", async () => {
	const fakeHomePath = ["", "Users", "fixture", "secret", "project"].join("/");
	const fakeKey = `${"sk"}-${"12345678".repeat(3)}`;
	const failing = makeSubagentReviewTool(async () => {
		throw new Error(`upstream failed at ${fakeHomePath} with key ${fakeKey}`);
	});
	const result = await failing.execute(
		"err-call",
		{ prompt: "check", content: "hello" },
		undefined,
		undefined,
		{} as ExtensionToolContext,
	);
	const details = result.details as Record<string, unknown>;
	expect(result.isError).toBe(true);
	expect(details.ok).toBe(false);
	expect(details.code).toBe("tool_failed");
	expect(String(details.message)).toContain("upstream failed at <path>");
	expect(String(details.detail)).toContain("upstream failed at <path>");
	expect(JSON.stringify(details)).not.toContain(fakeHomePath);
	expect(JSON.stringify(details)).not.toContain(fakeKey);
});

test("Pi reads guide lines and the grid only when the project has them, and places one through a proposal", async () => {
	const project = open("Guides");
	const tools = fishcutPiTools(project);
	for (const name of ["project_inspect", "timeline_inspect"])
		expect(await call(tools, name)).not.toHaveProperty("guides");
	const proposal = await call(tools, "command_propose", {
		revision: project.revision,
		commands: [
			{ type: "guide.add", params: { axis: "y", at: 1440, name: "title" } },
			{ type: "grid.set", params: { preset: "thirds" } },
		],
		label: "Add a guide and the grid",
	});
	expect(proposal).toMatchObject({ ok: true });
	expect(project.doc.guides).toBeUndefined();
	const applied = await call(tools, "command_apply", {
		proposal_id: proposal.proposal_id,
	});
	expect(applied).toMatchObject({ ok: true, changes: proposal.changes });
	const [guide] = project.doc.guides ?? [];
	expect(guide?.id).toStartWith("guide");
	for (const name of ["project_inspect", "timeline_inspect"])
		expect(await call(tools, name)).toMatchObject({
			guides: {
				canvas: { width: 1080, height: 1920 },
				guides: [
					{ id: guide?.id, axis: "y", at: 1440, name: "title", position: 0.5 },
				],
				grid: { kind: "cells", columns: 3, rows: 3 },
			},
		});
	expect(await call(tools, "project_inspect")).toMatchObject({
		commands: expect.arrayContaining([
			{ type: "guide.add", params: ["axis", "at", "name", "id"] },
			{ type: "guide.clear", params: [] },
		]),
	});
});

test("a grid with no placed guide line is shown to Pi", async () => {
	const project = open("Grid only");
	const applied = project.apply({
		commands: { type: "grid.set", params: { preset: "thirds" } },
		actor: "human",
		label: "Fixture",
	});
	expect(applied.ok).toBe(true);
	expect(project.doc.guides).toBeUndefined();
	const tools = fishcutPiTools(project);
	for (const name of ["project_inspect", "timeline_inspect"])
		expect(await call(tools, name)).toMatchObject({
			guides: { guides: [], grid: { kind: "cells", columns: 3, rows: 3 } },
		});
});

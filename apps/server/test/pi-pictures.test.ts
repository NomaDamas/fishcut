import { expect, test } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	type ImageContent,
	InMemoryCredentialStore,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	ModelRuntime,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { PiAgentHost } from "../src/pi-agent.ts";
import { PICTURE_NOTE, PICTURE_TOOL, trimHeld } from "../src/pi-pictures.ts";

const FRAME = join(
	import.meta.dir,
	"../../../packages/core/providers/test/frame.jpg",
);
const JPEG = readFileSync(FRAME, "base64");

const lookTool: ToolDefinition = {
	name: PICTURE_TOOL,
	label: "Look",
	description: "Look at pictures",
	parameters: Type.Object({}),
	async execute() {
		return {
			content: [
				{ type: "text", text: '{"ok":true}' },
				{ type: "image", data: JPEG, mimeType: "image/jpeg" },
			],
			details: { ok: true, pictures: ["shots/shot_001.jpg"] },
		};
	},
};

const imagesOf = (context: TranscriptContext) =>
	context.messages.flatMap((m) =>
		m.role === "toolResult" ? m.content.filter((p) => p.type === "image") : [],
	);
const notesOf = (context: TranscriptContext) =>
	context.messages.flatMap((m) =>
		m.role === "toolResult"
			? m.content.filter((p) => p.type === "text" && p.text === PICTURE_NOTE)
			: [],
	);

function journalText(root: string): string {
	const out: string[] = [];
	const walk = (dir: string) => {
		for (const name of readdirSync(dir)) {
			const path = join(dir, name);
			if (statSync(path).isDirectory()) walk(path);
			else if (name.endsWith(".jsonl")) out.push(readFileSync(path, "utf8"));
		}
	};
	walk(root);
	return out.join("\n");
}

async function idle(host: PiAgentHost, id: string) {
	const until = Date.now() + 4000;
	while (host.isRunning(id)) {
		if (Date.now() > until) throw new Error("fixture did not finish");
		await Bun.sleep(5);
	}
	return host.state(id);
}

test("a picture reaches the model in its own turn, and neither the journal nor the status API keeps it", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-pictures-"));
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});
	const fake = fauxProvider({
		provider: "fishcut-pictures",
		models: [{ id: "eyes", input: ["text", "image"] }],
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	const model = "fishcut-pictures/eyes";
	const host = new PiAgentHost(root, async () => runtime);
	const seen: { images: number; notes: number }[] = [];
	const record = (context: TranscriptContext) => {
		seen.push({
			images: imagesOf(context).length,
			notes: notesOf(context).length,
		});
	};
	// The same provider call id on both turns: the older result must not get the newer turn's picture.
	const look = () =>
		fauxAssistantMessage(fauxToolCall(PICTURE_TOOL, {}, { id: "call_1" }), {
			stopReason: "toolUse",
		});
	try {
		fake.setResponses([
			look(),
			(context) => {
				record(context);
				return fauxAssistantMessage("The first picture is red.");
			},
		]);
		await host.prompt("p", { text: "What is in it?", model }, [lookTool]);
		const first = await idle(host, "p");
		expect(first.error).toBeNull();
		expect(seen).toEqual([{ images: 1, notes: 0 }]);

		const kept = journalText(root);
		expect(kept).toContain(PICTURE_NOTE);
		expect(kept).not.toContain('"type":"image"');
		expect(kept).not.toContain(JPEG.slice(0, 40));
		expect(JSON.stringify(first)).not.toContain(JPEG.slice(0, 40));
		expect(first.messages.map((m) => m.text)).toEqual([
			"What is in it?",
			"The first picture is red.",
		]);

		// The next turn of the same conversation starts without the picture.
		fake.setResponses([
			(context) => {
				record(context);
				return fauxAssistantMessage("Look again to be sure.");
			},
		]);
		await host.prompt("p", { text: "Was it red?", model }, [lookTool]);
		expect((await idle(host, "p")).error).toBeNull();
		expect(seen.splice(1)).toEqual([{ images: 0, notes: 1 }]);

		// Another host reads the journal back, as after a daemon restart.
		const reopened = new PiAgentHost(root, async () => runtime);
		try {
			fake.setResponses([
				(context) => {
					record(context);
					return look();
				},
				(context) => {
					record(context);
					return fauxAssistantMessage("Still red.");
				},
			]);
			await reopened.prompt("p", { text: "Look again", model }, [lookTool]);
			const second = await idle(reopened, "p");
			expect(second.error).toBeNull();
			expect(second.messages.at(-1)?.text).toBe("Still red.");
			expect(seen.slice(1)).toEqual([
				{ images: 0, notes: 1 },
				{ images: 1, notes: 1 },
			]);
			expect(journalText(root)).not.toContain('"type":"image"');
		} finally {
			await reopened.dispose();
		}
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("the same holds for a frames sheet and for Pi's own read on this computer", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-pictures-"));
	const cwd = join(root, "project");
	mkdirSync(cwd);
	copyFileSync(FRAME, join(cwd, "still.jpg"));
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});
	const fake = fauxProvider({
		provider: "fishcut-pictures-local",
		models: [{ id: "eyes", input: ["text", "image"] }],
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	const host = new PiAgentHost(join(root, "sessions"), async () => runtime);
	const shown: ImageContent[] = [];
	try {
		fake.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("read", { path: "still.jpg" }),
					fauxToolCall("fishcut_cli", {}),
				],
				{ stopReason: "toolUse" },
			),
			(context) => {
				shown.push(...imagesOf(context));
				expect(notesOf(context)).toHaveLength(0);
				return fauxAssistantMessage("Both are red.");
			},
		]);
		await host.prompt(
			"p",
			{ text: "Compare them", model: "fishcut-pictures-local/eyes" },
			[{ ...lookTool, name: "fishcut_cli" }],
			undefined,
			undefined,
			undefined,
			{ onThisComputer: true, cwd },
		);
		const end = await idle(host, "p");
		expect(end.error).toBeNull();
		expect(end.messages.at(-1)?.text).toBe("Both are red.");
		expect(shown).toHaveLength(2);
		const kept = journalText(root);
		expect(kept.split(PICTURE_NOTE)).toHaveLength(3);
		expect(kept).not.toContain('"type":"image"');
		for (const { data } of shown) expect(kept).not.toContain(data.slice(0, 40));
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("one request carries a bounded number of pictures: the oldest results go first, the newest stays", () => {
	const image = (size: number): ImageContent => ({
		type: "image",
		data: "x".repeat(size),
		mimeType: "image/jpeg",
	});
	const held = new Map<string, ImageContent[]>();
	for (let i = 0; i < 20; i++) held.set(`${i}`, [image(10)]);
	trimHeld(held);
	expect(held.size).toBe(20);
	held.set("20", [image(10)]);
	trimHeld(held);
	expect([...held.keys()]).toEqual(
		Array.from({ length: 12 }, (_, i) => `${i + 9}`),
	);
	const large = new Map([
		["a", [image(7 * 1024 * 1024)]],
		["b", [image(7 * 1024 * 1024)]],
	]);
	trimHeld(large);
	expect([...large.keys()]).toEqual(["b"]);
});

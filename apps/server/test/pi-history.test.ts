import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { PiAgentHost } from "../src/pi-agent.ts";

async function localRuntime() {
	return ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});
}
test("the newest journal of a project folder is its default conversation; no journal there changes across restart", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-history-"));
	const dir = join(
		root,
		"pi-sessions",
		createHash("sha256").update("proj").digest("hex"),
	);
	mkdirSync(dir, { recursive: true });
	const file = (id: string) => join(dir, `${id}.jsonl`);
	const seed = (id: string, version: number, first: string, at: number) => {
		const date = new Date(at).toISOString();
		const rows = [
			{ type: "session", id, version, cwd: "/", timestamp: date },
			{
				type: "message",
				id: "a012b345",
				parentId: null,
				timestamp: date,
				message: { role: "user", content: first, timestamp: at },
			},
		];
		const bytes = rows.map((row) => `${JSON.stringify(row)}\n`).join("");
		writeFileSync(file(id), bytes);
		utimesSync(file(id), new Date(at), new Date(at));
		return bytes;
	};
	const older = seed("old", 3, "First prompt", 3000),
		latest = seed("latest", 2, "Other thread", 2000);
	// continueRecent selects the newest file, even when its last message is older.
	utimesSync(file("latest"), new Date(4000), new Date(4000));
	let host = new PiAgentHost(root, localRuntime);
	try {
		expect(await host.conversations("empty")).toEqual([]);
		const rows = await host.conversations("proj");
		// a second journal beside it stays on disk and is no conversation (#2681)
		expect(rows.map((r) => [r.id, r.title])).toEqual([
			["default", "Other thread"],
		]);
		expect(existsSync(join(dir, "original.json"))).toBe(false);
		await expect(
			host.state(
				"proj",
				`saved-${createHash("sha256").update("old").digest("hex")}`,
			),
		).rejects.toMatchObject({ status: 404 });
		expect(existsSync(join(dir, "original.json"))).toBe(false);
		expect((await host.state("proj")).messages).toEqual([
			{ role: "user", text: "Other thread" },
		]);
		expect(readFileSync(file("old"), "utf8")).toBe(older);
		expect(readFileSync(file("latest"), "utf8")).toBe(latest);
		const created = await host.newConversation("proj");
		expect(created.messages).toEqual([]);
		const id = created.conversation_id;
		if (!id) throw new Error("missing new ID");
		await expect(host.state("different", id)).rejects.toMatchObject({
			status: 404,
		});
		await host.dispose();
		host = new PiAgentHost(root, localRuntime);
		expect((await host.state("proj", id)).messages).toEqual([]);
		expect((await host.state("proj")).messages[0]?.text).toBe("Other thread");
		expect(
			(await host.conversations("proj")).find((r) => r.id === id)?.title,
		).toBe("새 대화");
		expect(readFileSync(file("old"), "utf8")).toBe(older);
		expect(readFileSync(file("latest"), "utf8")).toBe(latest);
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("reopening a named journal continues its own context; other conversations cannot cancel its turn", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-multi-"));
	const runtime = await localRuntime();
	const fake = fauxProvider({
		provider: "fixture-history",
		models: [{ id: "local" }],
		tokensPerSecond: 120,
		tokenSize: { min: 1, max: 1 },
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "synthetic");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	let host = new PiAgentHost(root, async () => runtime);
	const idle = async () => {
		const end = Date.now() + 4000;
		while (host.isRunning("a")) {
			if (Date.now() > end) throw Error("fixture timed out");
			await Bun.sleep(5);
		}
	};
	try {
		fake.setResponses([fauxAssistantMessage("Original reply")]);
		await host.prompt("a", { text: "Original question" }, []);
		await idle();
		const named = (await host.newConversation("a")).conversation_id;
		if (!named) throw Error("missing ID");
		fake.setResponses([
			fauxAssistantMessage(
				"Named thread response that stays active long enough",
			),
		]);
		await host.prompt("a", { text: "Named question" }, [], named);
		expect((await host.state("a")).running).toBe(false);
		expect((await host.state("a")).project_running).toBe(true);
		await expect(host.newConversation("a")).rejects.toMatchObject({
			status: 409,
		});
		await expect(host.cancel("a")).rejects.toMatchObject({ status: 409 });
		expect(host.ownsTurn("a", named)).toBe(true);
		expect(host.ownsTurn("a")).toBe(false);
		await idle();
		await host.dispose();
		host = new PiAgentHost(root, async () => runtime);
		const folder = join(
			root,
			"pi-sessions",
			createHash("sha256").update("a").digest("hex"),
			"conversations",
			named,
		);
		const filename = readdirSync(folder).find((f) => f.endsWith(".jsonl"));
		if (!filename) throw Error("missing named journal");
		const path = join(folder, filename);
		const [header, ...entries] = readFileSync(path, "utf8").split("\n");
		assert.ok(header);
		const oldBytes = [
			JSON.stringify({ ...JSON.parse(header), version: 2 }),
			...entries,
		].join("\n");
		writeFileSync(path, oldBytes);
		const before = (await host.conversations("a")).find((r) => r.id === named);
		assert.ok(before);
		const other = (await host.newConversation("a")).conversation_id;
		await Bun.sleep(20);
		fake.setResponses([fauxAssistantMessage("Continued")]);
		await host.prompt("a", { text: "Follow-up" }, [], named);
		await idle();
		const [latest] = await host.conversations("a");
		assert.ok(latest);
		expect(latest.id).toBe(named);
		// what a list of videos shows: the newest words, from the working copy that carries the conversation on (#2520)
		expect(latest.last_message).toEqual({
			role: "assistant",
			text: "Continued",
		});
		expect(before.last_message?.text).toBe(
			"Named thread response that stays active long enough",
		);
		const quiet = (await host.conversations("a")).find((r) => r.id === other);
		expect(quiet).toBeDefined();
		expect(quiet?.last_message).toBeUndefined();
		expect(latest.updated_at > before.updated_at).toBe(true);
		expect(readFileSync(path, "utf8")).toBe(oldBytes);
		const transcript = await host.state("a", named);
		expect(
			transcript.messages.filter((m) => m.role === "user").map((m) => m.text),
		).toEqual(["Named question", "Follow-up"]);
		expect(
			(await host.state("a")).messages
				.filter((m) => m.role === "user")
				.map((m) => m.text),
		).toEqual(["Original question"]);
		expect(
			(await host.conversations("a"))
				.filter((r) => r.id !== other)
				.map((r) => r.title)
				.sort(),
		).toEqual(["Named question", "Original question"]);
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("the newest words of a conversation pass over tool work, a failed answer and a half-written line", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-last-"));
	const dir = join(
		root,
		"pi-sessions",
		createHash("sha256").update("proj").digest("hex"),
	);
	mkdirSync(dir, { recursive: true });
	const at = "2026-12-23T00:00:00.000Z";
	const message = (id: string, body: object) =>
		JSON.stringify({
			type: "message",
			id,
			parentId: null,
			timestamp: at,
			message: { timestamp: Date.parse(at), ...body },
		});
	const said = (text: string) => ({
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "생각한 것" },
			{ type: "text", text },
		],
		stopReason: "stop",
	});
	const file = join(dir, "thread.jsonl");
	const write = (...rows: string[]) =>
		writeFileSync(
			file,
			[
				JSON.stringify({
					type: "session",
					id: "thread",
					version: 3,
					cwd: "/",
					timestamp: at,
				}),
				message("a", { role: "user", content: "첫 3초를 더 세게" }),
				...rows,
			].join("\n"),
		);
	const last = async () => {
		const host = new PiAgentHost(root, localRuntime);
		try {
			return (await host.conversations("proj"))[0]?.last_message;
		} finally {
			await host.dispose();
		}
	};
	try {
		write();
		expect(await last()).toEqual({ role: "user", text: "첫 3초를 더 세게" });
		write(
			message("b", said(`첫 컷을\n\n0.8초 앞당겼어요. ${"가".repeat(400)}`)),
			message("c", {
				role: "assistant",
				content: [
					{ type: "toolCall", id: "t", name: "project_inspect", arguments: {} },
				],
				stopReason: "toolUse",
			}),
			message("d", {
				role: "toolResult",
				toolCallId: "t",
				toolName: "project_inspect",
				content: [{ type: "text", text: "도구가 돌려준 것" }],
				isError: false,
			}),
			message("e", { ...said("보이지 않는 오류"), stopReason: "error" }),
			'{"type":"message","id":"f","message":{"role":"assistant","conte',
		);
		const answer = await last();
		expect(answer?.role).toBe("assistant");
		expect(answer?.text).toStartWith("첫 컷을 0.8초 앞당겼어요. 가");
		expect(answer?.text).toHaveLength(160);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

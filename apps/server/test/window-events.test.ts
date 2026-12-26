import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Daemon } from "../src/daemon.ts";

test("authenticated window sockets protect idle shutdown, forward project events and release every subscription", async () => {
	const dir = mkdtempSync("/tmp/fc-window-events.");
	const daemon = Daemon.launch({
		dataDir: dir,
		gitSha: "test",
		sourceStamp: "test",
		channelSync: { auto: false },
	});
	const sockets: WebSocket[] = [];
	const connect = (path: string, headers: Record<string, string>) => {
		const url = new URL(path, daemon.url);
		url.protocol = "ws:";
		// Bun supports request headers on its client; lib.dom only declares browser subprotocols.
		const Client = WebSocket as unknown as new (
			url: string,
			options: { headers: Record<string, string> },
		) => WebSocket;
		const ws = new Client(url.href, { headers });
		sockets.push(ws);
		return ws;
	};
	const next = (ws: WebSocket) =>
		new Promise<{ event: string; data: unknown }>((resolve, reject) => {
			ws.addEventListener(
				"message",
				(e) => resolve(JSON.parse(String(e.data))),
				{ once: true },
			);
			ws.addEventListener(
				"error",
				() => reject(new Error("upgrade rejected")),
				{ once: true },
			);
		});
	try {
		const initial = await fetch(daemon.launchUrl, { redirect: "manual" });
		const cookie = initial.headers.get("set-cookie")?.split(";")[0] ?? "";
		const allowed = { cookie, origin: daemon.url };
		const { project } = daemon.projects.open(join(dir, "one"), {
			create: true,
			name: "one",
		});
		const path = `/api/projects/${encodeURIComponent(project.id)}/events`;
		await expect(next(connect(path, {}))).rejects.toThrow("upgrade rejected");
		await expect(
			next(connect(path, { cookie, origin: "https://external.invalid" })),
		).rejects.toThrow("upgrade rejected");
		await expect(next(connect("/api/projects", allowed))).rejects.toThrow(
			"upgrade rejected",
		);
		expect(daemon.activity().streams).toBe(0);
		const presence = connect("/api/presence", allowed);
		expect(await next(presence)).toMatchObject({
			event: "hello",
			data: { source_stamp: "test" },
		});
		const editor = connect(path, allowed);
		expect(await next(editor)).toMatchObject({
			event: "hello",
			data: { id: project.id, revision: 0 },
		});
		expect(daemon.activity().streams).toBe(2);
		const refused = await fetch("http://localhost/api/shutdown", {
			unix: daemon.socketPath,
			method: "POST",
			body: JSON.stringify({ if_idle: true }),
		});
		expect(refused.status).toBe(409);
		const changed = next(editor);
		project.apply({
			commands: { type: "document.set_name", params: { name: "two" } },
			actor: "human",
			label: "rename",
		});
		expect(await changed).toMatchObject({
			event: "committed",
			data: { revision: 1 },
		});
		const closed = next(editor);
		daemon.projects.close(project.id);
		expect(await closed).toMatchObject({ event: "closed" });
		const gone = new Promise((resolve) =>
			presence.addEventListener("close", resolve, { once: true }),
		);
		presence.close();
		await gone;
		for (let i = 0; i < 40 && daemon.activity().streams; i++)
			await Bun.sleep(10);
		expect(daemon.activity().streams).toBe(0);
	} finally {
		for (const ws of sockets) ws.close();
		await daemon.stop();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the presence stream tells windows when the project list changes: open, edit, 완료, close, one signal for a burst, none for an idle daemon, no new stream count", async () => {
	const dir = mkdtempSync("/tmp/fc-list-signal.");
	const daemon = Daemon.launch({
		dataDir: dir,
		gitSha: "test",
		sourceStamp: "test",
		channelSync: { auto: false },
	});
	const sockets: WebSocket[] = [];
	try {
		const initial = await fetch(daemon.launchUrl, { redirect: "manual" });
		const cookie = initial.headers.get("set-cookie")?.split(";")[0] ?? "";
		const Client = WebSocket as unknown as new (
			url: string,
			options: { headers: Record<string, string> },
		) => WebSocket;
		const url = new URL("/api/presence", daemon.url);
		url.protocol = "ws:";
		const events: string[] = [];
		const ws = new Client(url.href, {
			headers: { cookie, origin: daemon.url },
		});
		sockets.push(ws);
		ws.addEventListener("message", (e) =>
			events.push((JSON.parse(String(e.data)) as { event: string }).event),
		);
		for (let i = 0; i < 100 && events.length === 0; i++) await Bun.sleep(10);
		expect(events).toEqual(["hello"]);
		const signals = () => events.filter((e) => e === "projects_changed").length;
		const settle = async (n: number, ms = 3000) => {
			for (let i = 0; i < ms / 10 && signals() < n; i++) await Bun.sleep(10);
		};

		// an idle daemon says nothing
		await Bun.sleep(300);
		expect(signals()).toBe(0);

		// open: a burst of three is one signal
		const made = [1, 2, 3].map((n) =>
			daemon.projects.open(join(dir, `p${n}`), { create: true, name: `p${n}` }),
		);
		await settle(1);
		await Bun.sleep(400);
		expect(signals()).toBe(1);
		const first = made[0]?.project;
		if (!first) throw new Error("no project");

		// an edit (a rename) is told too, after the longer wait that keeps a stream of edits cheap
		first.apply({
			commands: { type: "document.set_name", params: { name: "renamed" } },
			actor: "human",
			label: "rename",
		});
		await Bun.sleep(400);
		expect(signals()).toBe(1);
		await settle(2);
		expect(signals()).toBe(2);

		// 완료 / 진행 중 and a close
		daemon.projectDone.set(first.dir, "done");
		await settle(3);
		expect(signals()).toBe(3);
		daemon.projects.close(first.id);
		await settle(4);
		expect(signals()).toBe(4);

		// an edit that is followed by an open is told once, by the sooner of the two
		const second = made[1]?.project;
		if (!second) throw new Error("no project");
		second.apply({
			commands: { type: "document.set_name", params: { name: "again" } },
			actor: "human",
			label: "rename",
		});
		daemon.projects.open(join(dir, "p3"));
		await settle(5);
		await Bun.sleep(2300);
		expect(signals()).toBe(5);

		// the signal is not an open stream of its own: one window, one stream
		expect(daemon.activity().streams).toBe(1);
	} finally {
		for (const ws of sockets) ws.close();
		await daemon.stop();
		rmSync(dir, { recursive: true, force: true });
	}
}, 20_000);

import { expect, test } from "bun:test";
import { join } from "node:path";
import { cleanup, cli, tempDir } from "./helpers.ts";

test("GIPHY CLI sends project-scoped search and import requests", async () => {
	const root = tempDir("fc-cli-giphy.");
	const project = join(root, "project");
	const candidate = { id: "gif-1", title: "Candidate", author: "Creator" };
	const asset = { asset_id: "asset-gif-1", duration_us: 3_000_000 };
	const projectPath = "/api/projects/project%201";
	const sent: { path: string; body: unknown }[] = [];
	const server = Bun.serve({
		unix: join(root, "daemon.sock"),
		async fetch(req) {
			const path = new URL(req.url).pathname;
			if (path === "/health") return Response.json({ ok: true });
			if (req.method !== "POST") return new Response(null, { status: 404 });
			sent.push({ path, body: await req.json() });
			if (path === "/api/projects/open")
				return Response.json({ ok: true, project: { id: "project 1" } });
			if (path === `${projectPath}/giphy/search`)
				return Response.json({ ok: true, candidates: [candidate] });
			if (path === `${projectPath}/giphy/import`)
				return Response.json({ ok: true, ...asset });
			return new Response(null, { status: 404 });
		},
	});
	try {
		const run = (...args: string[]) =>
			cli(root, ["--no-start", "--project", project, "giphy", ...args]);
		const search = await run(
			"search",
			"cat reaction",
			"--limit",
			"3",
			"--json",
		);
		expect(search.code, search.stderr || search.stdout).toBe(0);
		expect(search.json).toEqual({ ok: true, candidates: [candidate] });
		const found = await run("search", "cat reaction");
		expect(found.code, found.stderr || found.stdout).toBe(0);
		expect(found.stdout).toContain("gif-1  Candidate (Creator)");

		const imported = await run(
			"import",
			candidate.id,
			"--seconds",
			"3",
			"--json",
		);
		expect(imported.code, imported.stderr || imported.stdout).toBe(0);
		expect(imported.json).toEqual({ ok: true, ...asset });
		const human = await run("import", candidate.id);
		expect(human.code, human.stderr || human.stdout).toBe(0);
		expect(human.stdout).toContain("asset_id asset-gif-1");

		for (const args of [
			["search", "cat", "--limit", "2.5"],
			["import", "gif-1", "--seconds", "Infinity"],
			["import", "gif-1", "--limit", "3"],
		]) {
			const invalid = await run(...args, "--json");
			expect(invalid.code).not.toBe(0);
			expect(invalid.json.error.code).toBe("usage");
		}
		expect(
			sent.filter((request) => request.path !== "/api/projects/open"),
		).toEqual([
			{
				path: `${projectPath}/giphy/search`,
				body: { query: "cat reaction", limit: 3 },
			},
			{ path: `${projectPath}/giphy/search`, body: { query: "cat reaction" } },
			{
				path: `${projectPath}/giphy/import`,
				body: { id: "gif-1", seconds: 3 },
			},
			{ path: `${projectPath}/giphy/import`, body: { id: "gif-1" } },
		]);
		expect(sent[0]).toEqual({
			path: "/api/projects/open",
			body: { path: project },
		});
	} finally {
		await server.stop(true);
		cleanup(root);
	}
});

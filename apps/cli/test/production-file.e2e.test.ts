import { expect, test } from "bun:test";
import {
	linkSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	MAX_PRODUCTION_FILE_BYTES,
	PRODUCTION_FILE_PAGE_CHARS,
} from "@fishcut/core/project/production-files";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

test("production notes are scoped to the opened project and protected by their observed content", async () => {
	const root = tempDir("fc-notes.");
	const project = join(root, "project");
	let daemon: RunningDaemon | undefined;
	try {
		daemon = await startDaemon(root, { FISHCUT_API_FAKE_ONLY: "1" });
		const dataDir = daemon.dataDir;
		const create = await cli(dataDir, [
			"create",
			project,
			"--json",
			"--no-start",
		]);
		expect(create.code, create.stderr || create.stdout).toBe(0);
		const run = (args: string[], stdin?: string, json = true) =>
			cli(
				dataDir,
				[
					"--no-start",
					"--project",
					project,
					...(json ? ["--json"] : []),
					"production-file",
					...args,
				],
				{ ...(stdin === undefined ? {} : { stdin }) },
			);
		expect((await run(["list"])).json).toEqual({ ok: true, files: [] });
		expect((await run(["read", "facts.md"])).json.error.code).toBe(
			"production_file_missing",
		);

		const initial = "확인한 사실\n내용\n";
		const wrote = await run(["write", "facts.md"], initial);
		expect(wrote.code, wrote.stderr || wrote.stdout).toBe(0);
		expect(wrote.json.file).toEqual({
			name: "facts.md",
			sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
			bytes: Buffer.byteLength(initial),
		});
		const known = wrote.json.file.sha256 as string;
		expect((await run(["list"])).json.files).toEqual([wrote.json.file]);
		expect((await run(["read", "facts.md"])).json.file).toEqual({
			...wrote.json.file,
			text: initial,
		});
		expect(
			(await run(["read", "facts.md"], undefined, false)).stdout,
		).toContain(initial);

		expect(
			(await run(["write", "facts.md"], "unobserved")).json.error.code,
		).toBe("production_file_conflict");
		const results = await Promise.all([
			run(["write", "facts.md", "--expected-sha", known], "update one"),
			run(["write", "facts.md", "--expected-sha", known], "update two"),
		]);
		expect(results.filter((r) => r.code === 0)).toHaveLength(1);
		const rejected = results.find((r) => r.code !== 0);
		expect(["production_file_busy", "production_file_conflict"]).toContain(
			rejected?.json.error.code,
		);
		const updated = readFileSync(join(project, "facts.md"), "utf8");
		expect(["update one", "update two"]).toContain(updated);
		expect(
			(await run(["write", "facts.md", "--expected-sha", known], "stale")).json
				.error.code,
		).toBe("production_file_conflict");
		expect(readFileSync(join(project, "facts.md"), "utf8")).toBe(updated);

		const outside = join(root, "private-note");
		writeFileSync(outside, "outside");
		symlinkSync(outside, join(project, "brief.md"));
		linkSync(outside, join(project, "visual_check.md"));
		mkdirSync(join(project, "script_draft.md"));
		writeFileSync(join(project, "script.txt"), new Uint8Array([0xff, 0x00]));
		for (const name of ["brief.md", "visual_check.md", "script_draft.md"])
			expect((await run(["read", name])).json.error.code).toBe(
				"production_file_unsafe",
			);
		expect((await run(["write", "brief.md"], "bad")).json.error.code).toBe(
			"production_file_unsafe",
		);
		expect(readFileSync(outside, "utf8")).toBe("outside");
		expect((await run(["read", "script.txt"])).json.error.code).toBe(
			"production_file_text",
		);
		expect(
			(await run(["list"])).json.files.map((f: { name: string }) => f.name),
		).toEqual(["facts.md"]);
		for (const name of [
			"../brief.md",
			"document.json",
			"stages.json",
			"review_../yes.md",
			"draft_../yes.md",
			"draft_words.md",
		])
			expect((await run(["write", name], "blocked")).json.error.code).toBe(
				"production_file_name",
			);

		for (const n of [1, 2]) {
			const name = `draft_${n}.md`;
			const draft = `초안 ${n}\n`;
			const written = await run(["write", name], draft);
			expect(written.code, written.stderr || written.stdout).toBe(0);
			expect((await run(["read", name])).json.file).toEqual({
				...written.json.file,
				text: draft,
			});
		}
		expect(
			(await run(["list"])).json.files.map(
				(file: { name: string }) => file.name,
			),
		).toEqual(["draft_1.md", "draft_2.md", "facts.md"]);

		expect(
			(await run(["write", "review_listener.md"], "listener notes")).code,
		).toBe(0);
		expect(
			(
				await run(
					["write", "review_large.md"],
					"a".repeat(MAX_PRODUCTION_FILE_BYTES + 1),
				)
			).json.error.code,
		).toBe("production_file_too_large");
		expect((await run(["read", "review_large.md"])).json.error.code).toBe(
			"production_file_missing",
		);

		const name = "review_pages.md";
		const opening = "Unique line";
		const pageOne =
			opening +
			"가".repeat(PRODUCTION_FILE_PAGE_CHARS - opening.length - 1) +
			"🙂";
		const tail = `\nhttps://example.test/original\n${join(root, "private", "note")}\nrepeat repeat\n`;
		const large = pageOne + tail;
		const saved = await run(["write", name], large);
		expect(saved.code, saved.stderr || saved.stdout).toBe(0);
		const originalSha = saved.json.file.sha256;
		const first = (await run(["read", name, "--offset", "0"])).json.file;
		expect(first).toMatchObject({
			text: pageOne,
			sha256: originalSha,
			next_offset: PRODUCTION_FILE_PAGE_CHARS,
		});
		const second = (
			await run(["read", name, "--offset", String(first.next_offset)])
		).json.file;
		expect(second).toMatchObject({
			text: tail,
			sha256: originalSha,
			next_offset: null,
		});
		const full = (await run(["read", name])).json.file;
		expect(full.text).toBe(large);
		expect(full).not.toHaveProperty("next_offset");

		for (const old of ["missing", "repeat"]) {
			const failed = await run(
				["edit", name, "--expected-sha", originalSha],
				JSON.stringify({ old, new: "changed" }),
			);
			expect(failed.json.error.code).toBe("production_file_match");
			expect(readFileSync(join(project, name), "utf8")).toBe(large);
		}
		const edited = await run(
			["edit", name, "--expected-sha", originalSha],
			JSON.stringify({ old: opening, new: "Updated line" }),
		);
		expect(edited.code, edited.stderr || edited.stdout).toBe(0);
		const editedText = `Updated line${large.slice(opening.length)}`;
		expect(readFileSync(join(project, name), "utf8")).toBe(editedText);
		const stale = await run(
			["append", name, "--expected-sha", originalSha],
			"stale",
		);
		expect(stale.json.error.code).toBe("production_file_conflict");
		const staleEdit = await run(
			["edit", name, "--expected-sha", originalSha],
			JSON.stringify({ old: "Updated line", new: "stale" }),
		);
		expect(staleEdit.json.error.code).toBe("production_file_conflict");
		expect(readFileSync(join(project, name), "utf8")).toBe(editedText);
		const appended = await run(
			["append", name, "--expected-sha", edited.json.file.sha256],
			"추가 자료",
		);
		expect(appended.code, appended.stderr || appended.stdout).toBe(0);
		expect(readFileSync(join(project, name), "utf8")).toBe(
			`${editedText}추가 자료`,
		);
	} finally {
		await daemon?.stop();
		cleanup(root);
	}
}, 30_000);

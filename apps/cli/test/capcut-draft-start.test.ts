// The CLI asks the daemon to start a CapCut draft's history (#1481) and writes none of the draft project's files. A
// daemon of an older build that does not know the request is one clear failure, never a start on the CLI's side.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { DRAFTS_DIR, DraftHistory } from "../src/capcut-edit/history.ts";
import { CliFailure } from "../src/client.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "fc-draft-start-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the CLI's start of a draft's history (#1481)", () => {
	test("a daemon of an older build (no such request) is one failure, daemon_outdated, and nothing is written", async () => {
		const draft = join(root, "draft");
		for (const [rel, text] of Object.entries(syntheticDrafts())) {
			if (!rel.startsWith("synthetic-basic/")) continue;
			const file = join(draft, rel.slice("synthetic-basic/".length));
			mkdirSync(join(file, ".."), { recursive: true });
			writeFileSync(file, text, "utf8");
		}
		const dataDir = join(root, "data");
		mkdirSync(dataDir, { recursive: true });
		const requests: string[] = [];
		// an old daemon: it answers /health without telling whether it is busy (kept, with a warning) and knows no
		// route of #1481
		const server = Bun.serve({
			unix: join(dataDir, "daemon.sock"),
			fetch(req) {
				const path = new URL(req.url).pathname;
				requests.push(`${req.method} ${path}`);
				if (path === "/health")
					return Response.json({
						build_id: "000000000000-1",
						git_sha: "0000000000000000000000000000000000001481",
						pid: process.pid,
					});
				return Response.json(
					{
						ok: false,
						error: {
							code: "not_found",
							message: `no route ${req.method} ${path}`,
							retryable: false,
							next_command: null,
							next_argv: null,
						},
					},
					{ status: 404 },
				);
			},
		});
		const notices: string[] = [];
		try {
			const error = await DraftHistory.open(draft, readDraftFolder(draft), {
				dataDir,
				notice: (line) => notices.push(line),
			}).catch((e: unknown) => e);
			expect(error).toBeInstanceOf(CliFailure);
			const body = (error as CliFailure).error;
			expect(body.code).toBe("daemon_outdated");
			expect(body.message).toContain("older build");
			expect(body.next_argv?.slice(-3)).toEqual([
				"stop",
				"--data-dir",
				dataDir,
			]);
			expect(requests).toContain("POST /api/capcut/draft-project");
			// the CLI did not fall back to making the project itself
			expect(existsSync(join(dataDir, DRAFTS_DIR))).toBe(false);
			expect(notices.join("\n")).toContain(
				"does not report whether it is busy",
			);
		} finally {
			await server.stop(true);
		}
	});
});

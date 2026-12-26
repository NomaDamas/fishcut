import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDocument, serializeDocument } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { cleanup, cli, startDaemon, tempDir } from "../../cli/test/helpers.ts";
import { createLanguageVersion } from "../src/bundle.ts";
import { ProjectRegistry } from "../src/projects.ts";

test("bundle, language version and remake respect the connected daemon's workspace before writing", async () => {
	const root = realpathSync(tempDir("fc-project-dest."));
	const home = join(root, "home");
	const normal = join(home, ".fishcut", "projects");
	const kept = join(normal, "kept");
	const managed = join(root, "managed");
	mkdirSync(kept, { recursive: true });
	const original = serializeDocument(
		createDocument({ name: "keep this video" }),
	);
	writeFileSync(join(kept, "document.json"), original);
	writeFileSync(join(kept, "notes.txt"), "keep this note");
	const env = {
		HOME: home,
		FISHCUT_PROJECTS_DIR: managed,
		FISHCUT_KEEP_DAEMON: "1",
	};
	const daemon = await startDaemon(root, env);
	const post = async (path: string, body: object) => {
		const response = await fetch(`http://localhost${path}`, {
			unix: daemon.socket,
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		return { status: response.status, json: await response.json() };
	};
	try {
		const make = async (name: string) => {
			const created = await post("/api/projects/open", {
				create: true,
				path: join(root, name),
				name,
			});
			expect(created.status).toBe(200);
			return `/api/projects/${created.json.project.id}`;
		};
		const donor = await make("donor");
		const source = await make("source");
		const bundle = join(root, "donor.fishcut-bundle");
		expect((await post(`${donor}/bundle`, { out: bundle })).status).toBe(200);
		expect((await post(`${donor}/close`, {})).status).toBe(200);
		const into = join(kept, "nested", "new");
		const alias = join(root, "alias");
		symlinkSync(kept, alias);
		// A pathless create also needs a fresh ownership check when the configured location changes after startup.
		renameSync(managed, `${managed}-previous`);
		symlinkSync(normal, managed);
		for (const dest of [into, join(alias, "nested", "new"), kept, undefined]) {
			for (const answer of [
				await post("/api/bundles/import", { bundle, into: dest }),
				await post(`${source}/language-version`, {
					language: "en",
					into: dest,
				}),
			]) {
				expect(answer.status).toBe(409);
				expect(answer.json.error.code).toBe("workspace_conflict");
			}
		}
		// Even a CLI whose own data directory is canonical must obey the isolated daemon selected with --socket.
		const remake = await cli(
			join(home, ".fishcut"),
			[
				"--socket",
				daemon.socket,
				"--project",
				join(root, "source"),
				"reference",
				"remake",
				"ref",
				"--draft-out",
				join(root, "draft"),
				"--project-out",
				into,
				"--json",
			],
			{ env },
		);
		expect(remake.json.error.code).toBe("workspace_conflict");
		expect(readdirSync(normal)).toEqual(["kept"]);
		expect(readdirSync(kept).sort()).toEqual(["document.json", "notes.txt"]);
		expect(readFileSync(join(kept, "document.json"), "utf8")).toBe(original);
		expect(readFileSync(join(kept, "notes.txt"), "utf8")).toBe(
			"keep this note",
		);
		expect(existsSync(join(root, "draft"))).toBe(false);
	} finally {
		await daemon.stop();
		cleanup(root);
	}
});

test.each(["before publication", "after replacement"])(
	"a failed language version preserves an independent writer's file %s",
	async (when) => {
		const root = realpathSync(tempDir("fc-project-dest."));
		const dest = join(root, "nested", "new");
		const file = when === "before publication" ? "mine.txt" : "document.json";
		const registry = new ProjectRegistry(
			new CommandRunner(createDefaultKinds(), createDefaultCommands()),
			undefined,
			(path) => {
				if (path !== dest || !existsSync(dest)) return;
				if (when === "before publication") {
					writeFileSync(join(dest, file), "independent writer");
				} else if (existsSync(join(dest, file))) {
					writeFileSync(join(root, "replacement"), "independent writer");
					renameSync(join(root, "replacement"), join(dest, file));
					throw new Error("destination replaced before open");
				}
			},
		);
		try {
			const source = registry.open(join(root, "source"), {
				create: true,
			}).project;
			await expect(
				createLanguageVersion(registry, source, { language: "en", into: dest }),
			).rejects.toThrow(
				when === "before publication"
					? "changed during import"
					: "destination replaced before open",
			);
			expect(readdirSync(dest)).toEqual([file]);
			expect(readFileSync(join(dest, file), "utf8")).toBe("independent writer");
		} finally {
			registry.closeAll();
			cleanup(root);
		}
	},
);

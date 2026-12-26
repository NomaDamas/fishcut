// A project lent for a piece of work (#2725) is not one the person has open (#2778): it is in no list, the kept list is
// not written for it, and only an `open` gives it to the person.
import { afterEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import type { ApiError } from "../src/errors.ts";
import type { OpenList } from "../src/open-projects.ts";
import { LOCK_FILE, type Project } from "../src/project.ts";
import { ProjectRegistry } from "../src/projects.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const done of cleanups.splice(0).reverse()) done();
});

/** A registry whose projects folder holds the videos "a" and "b", both taken off the list (목록에서 빼기). */
function fixture() {
	const root = mkdtempSync(join(tmpdir(), "fc-lend."));
	const written: OpenList[] = [];
	const registry = new ProjectRegistry(
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		undefined,
		undefined,
		root,
		(list) => written.push(list),
	);
	cleanups.push(() => {
		registry.closeAll();
		rmSync(root, { recursive: true, force: true });
	});
	const video = (name: string) => {
		const made = registry.open(join(root, name), {
			create: true,
			name,
		}).project;
		registry.close(made.id);
		return { dir: made.dir, id: made.id };
	};
	return {
		root,
		registry,
		written,
		kept: () => written.at(-1) as OpenList,
		a: video("a"),
		b: video("b"),
	};
}

const locked = (dir: string) => existsSync(join(dir, LOCK_FILE));
const code = (of: () => unknown) => {
	try {
		of();
	} catch (error) {
		return (error as ApiError).body.code;
	}
	return "no error";
};
/** A piece of work that goes on until it is told to end. */
function held(registry: ProjectRegistry, dir: string) {
	const started = Promise.withResolvers<Project>();
	const release = Promise.withResolvers<void>();
	const done = registry.lend(dir, async (project) => {
		started.resolve(project);
		await release.promise;
	});
	return {
		project: started.promise,
		end: async () => {
			release.resolve();
			await done;
		},
	};
}

test("a lent project is in no list and the kept list is not written for it", async () => {
	const { registry, written, kept, a } = fixture();
	const before = written.length;
	const loan = held(registry, a.dir);
	expect((await loan.project).dir).toBe(a.dir);
	expect(registry.list()).toEqual([]);
	expect(code(() => registry.get(a.id))).toBe("project_not_open");
	expect(locked(a.dir)).toBe(true);
	expect(written.length).toBe(before);
	await loan.end();
	expect(locked(a.dir)).toBe(false);
	expect(written.length).toBe(before);
	expect(kept().removed).toContain(a.dir);
});

// whatever writes the list during the loan, and so whenever the daemon ends, the video stays off it
test("a list written during a loan neither names the lent project nor forgets that it was taken off", async () => {
	const { registry, kept, a, b } = fixture();
	const loan = held(registry, a.dir);
	await loan.project;
	registry.open(b.dir);
	expect(kept().projects.map((p) => p.path)).toEqual([b.dir]);
	expect(kept().removed).toContain(a.dir);
	await loan.end();
});

test("two that borrow one folder share it, and the last one closes it", async () => {
	const { registry, a } = fixture();
	const first = held(registry, a.dir);
	const second = held(registry, a.dir);
	expect(await second.project).toBe(await first.project);
	await first.end();
	expect(locked(a.dir)).toBe(true);
	await second.end();
	expect(locked(a.dir)).toBe(false);
	expect(registry.list()).toEqual([]);
});

test("a lent folder that is opened is the same project, listed, and stays when the work ends", async () => {
	const { registry, kept, a } = fixture();
	const loan = held(registry, a.dir);
	const project = await loan.project;
	expect(code(() => registry.open(a.dir, { create: true }))).toBe(
		"project_exists",
	);
	const opened = registry.open(a.dir);
	expect(opened.opened).toBe(true);
	expect(opened.project).toBe(project);
	expect(registry.get(a.id)).toBe(project);
	expect(kept().projects.map((p) => p.path)).toEqual([a.dir]);
	expect(kept().removed).not.toContain(a.dir);
	await loan.end();
	expect(registry.get(a.id)).toBe(project);
	expect(locked(a.dir)).toBe(true);
});

test("work that fails closes what it borrowed", async () => {
	const { registry, a } = fixture();
	await expect(
		registry.lend(a.dir, async () => {
			throw new Error("the work failed");
		}),
	).rejects.toThrow("the work failed");
	expect(locked(a.dir)).toBe(false);
});

test("a daemon that stops closes what is lent and leaves the kept list", async () => {
	const { registry, written, a } = fixture();
	const loan = held(registry, a.dir);
	await loan.project;
	const before = written.length;
	registry.closeAll();
	expect(locked(a.dir)).toBe(false);
	await loan.end();
	expect(written.length).toBe(before);
});

test("a copied folder is refused while the other one is open or lent", async () => {
	const { registry, root, a } = fixture();
	const copy = join(root, "copy");
	cpSync(a.dir, copy, { recursive: true });
	const refused = async (of: Promise<unknown>) =>
		expect(of).rejects.toMatchObject({
			body: { code: "project_id_conflict" },
		});

	const loan = held(registry, a.dir);
	await loan.project;
	await refused(registry.lend(copy, async () => {}));
	expect(code(() => registry.open(copy))).toBe("project_id_conflict");
	expect(locked(copy)).toBe(false);
	await loan.end();

	registry.open(a.dir);
	await refused(registry.lend(copy, async () => {}));
});

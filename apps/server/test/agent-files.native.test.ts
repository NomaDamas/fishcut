// The opens behind the chat's file tools (#2572), with the folder already replaced by a link: no timing is needed.
import { afterEach, expect, test } from "bun:test";
import {
	constants,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DecidedFile, makeFolders, steadily } from "../src/agent-files.ts";

const mac = process.platform === "darwin";
const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const clean of cleanups.splice(0)) clean();
});
/** `project/notes` was decided; now it is a link to `outside`. */
function swapped() {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "fc-files-")));
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	const project = join(root, "project");
	const outside = join(root, "outside");
	mkdirSync(join(project, "real/deep"), { recursive: true });
	mkdirSync(join(outside, "deep"), { recursive: true });
	writeFileSync(join(outside, "secret.txt"), "OUTSIDE");
	symlinkSync(outside, join(project, "notes"));
	return { project, outside };
}
const NEW = constants.O_WRONLY | constants.O_CREAT;

test.skipIf(!mac)(
	"a link anywhere on the way ends the open, and makes and empties nothing",
	async () => {
		const { project, outside } = swapped();
		for (const [path, flags] of [
			["notes/new.txt", NEW],
			["notes/secret.txt", NEW],
			["notes/deep/new.txt", NEW],
			["notes/secret.txt", constants.O_RDONLY],
			["notes/secret.txt", constants.O_RDWR],
		] as const) {
			const file = new DecidedFile(join(project, path), flags);
			await expect(file.open()).rejects.toThrow("was replaced");
			await expect(file.replace("x", true)).rejects.toThrow("was replaced");
			await file.close();
		}
		for (const folder of ["notes/a", "notes/a/b", "notes/deep/a", "notes"])
			expect(() => makeFolders(join(project, folder))).toThrow("was replaced");
		expect(readdirSync(outside).sort()).toEqual(["deep", "secret.txt"]);
		expect(readdirSync(join(outside, "deep"))).toEqual([]);
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("OUTSIDE");
	},
);

test("missing folders are made one below the other", () => {
	const { project } = swapped();
	makeFolders(join(project, "real/\uac00/b c/d"));
	makeFolders(join(project, "real/\uac00/b c/d"));
	expect(readdirSync(join(project, "real/\uac00/b c"))).toEqual(["d"]);
	writeFileSync(join(project, "file"), "x");
	expect(() => makeFolders(join(project, "file/a"))).toThrow();
});

test("a file with another name is not emptied unless it had one when it was decided", async () => {
	const { project, outside } = swapped();
	const path = join(project, "real/a.txt");
	linkSync(join(outside, "secret.txt"), path);
	const file = new DecidedFile(path, NEW);
	await expect(file.replace("x", false)).rejects.toThrow("was replaced");
	await file.close();
	expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("OUTSIDE");
	const allowed = new DecidedFile(path, NEW);
	await allowed.replace("x", true);
	await allowed.close();
	expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("x");
	const folder = new DecidedFile(join(project, "real"), constants.O_RDONLY);
	await expect(folder.replace("x", true)).rejects.toThrow("was replaced");
	await folder.close();
});

test("a search in a folder that moved meanwhile gives nothing, also when it was put back", async () => {
	const { project } = swapped();
	const deep = join(project, "real/deep");
	const away = join(project, "away");
	const move = () => {
		renameSync(join(project, "real"), away);
		renameSync(away, join(project, "real"));
	};
	expect(await steadily(project, deep, async () => "found")).toBe("found");
	await expect(
		steadily(project, deep, async () => {
			move();
			return "found";
		}),
	).rejects.toThrow("was replaced");
	await expect(
		steadily(project, join(project, "notes"), async () => "found"),
	).rejects.toThrow("was replaced");
	// once is not enough to give up: a file may have been made there
	let tries = 0;
	expect(
		await steadily(project, deep, async () => {
			if (!tries++) writeFileSync(join(deep, "new.txt"), "");
			return tries;
		}),
	).toBe(2);
	// nothing in the sandbox can move a folder outside the project
	const other = await steadily(undefined, deep, async () => {
		move();
		return "found";
	});
	expect(other).toBe("found");
});

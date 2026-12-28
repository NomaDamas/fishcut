import { expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectRenderOutput } from "../src/export/render-output.ts";

const roles = [
	{ folder: "renders", suffix: ".mp4", bit: 1 },
	{ folder: "renders", suffix: ".wav", bit: 2 },
	{ folder: "covers", suffix: ".cover.jpg", bit: 4 },
] as const;

// 46a8a8ab3, 226f9896c: an automatically named video and its requested sidecars must land together.
test("a file saved after planning moves the entire requested output set to the next free name", () => {
	const root = mkdtempSync(join(tmpdir(), "fc-export-set."));
	try {
		for (const revision of [null, 2]) {
			const [first, fallback, third] =
				revision === null
					? (["sample", "sample-2", "sample-3"] as const)
					: ([
							"sample-r2",
							"sample-r2-12345678",
							"sample-r2-12345678-2",
						] as const);
			for (const requested of [1, 3, 5, 7]) {
				const active = roles.filter((role) => requested & role.bit);
				for (let occupied = 0; occupied <= 7; occupied++) {
					for (const late of active) {
						const dir = mkdtempSync(join(root, "case-"));
						for (const folder of ["renders", "covers", "staged"])
							mkdirSync(join(dir, folder));
						const names = {
							project: dir,
							stem: "sample",
							ext: ".mp4",
							hash: "123456789abcdef0",
							revision,
							folder: join(dir, "renders"),
							audioExt: requested & 2 ? ".wav" : null,
							coverDir: requested & 4 ? join(dir, "covers") : null,
						};
						const expected = new Map<string, string>();
						for (const role of roles.filter((r) => occupied & r.bit)) {
							const path = `${role.folder}/${first}${role.suffix}`;
							expected.set(path, `existing ${path}`);
							writeFileSync(join(dir, path), `existing ${path}`);
						}
						const planned = occupied & requested ? fallback : first;
						expect(selectRenderOutput(names).name).toBe(`${planned}.mp4`);
						const saved = `${late.folder}/${planned}${late.suffix}`;
						expected.set(saved, "saved after planning");
						writeFileSync(join(dir, saved), "saved after planning");
						const final = planned === first ? fallback : third;
						const staged = active.map((role) => {
							const path = join(dir, "staged", `output${role.suffix}`);
							const content = `new ${role.suffix}`;
							writeFileSync(path, content);
							expected.set(`${role.folder}/${final}${role.suffix}`, content);
							return path;
						});
						expect(selectRenderOutput(names, staged).name).toBe(`${final}.mp4`);
						const actual = new Map<string, string>();
						for (const folder of ["renders", "covers"]) {
							for (const file of readdirSync(join(dir, folder))) {
								const path = `${folder}/${file}`;
								actual.set(path, readFileSync(join(dir, path), "utf8"));
							}
						}
						expect(actual).toEqual(expected);
					}
				}
			}
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

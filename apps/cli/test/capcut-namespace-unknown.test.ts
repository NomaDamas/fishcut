// `./fishcut capcut` edits of a draft whose fishcut.json is of a version this code does not know (#1477): every write
// (--in-place, --out, undo) is refused, not retryable, and the draft stays byte for byte. All values plainly fake.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { run } from "../src/cli.ts";

const SLOW = 60_000;
const temp = mkdtempSync(join(tmpdir(), "capcut-ns-unknown-cli-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const media = join(temp, "media");
mkdirSync(media);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(media, f), `fake bytes of ${f}`);
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, "src", rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
}
const SEGMENT = "5EED0010-0000-4000-8000-000000000001";
const FUTURE = `${JSON.stringify({ schema: "fishcut.capcut-namespace", version: 2, segments: {} })}\n`;

async function capcut(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

let n = 0;
/** A fishcut-test-* copy of the synthetic draft, with the future fishcut.json unless `plain`. */
function fresh(plain = false): string {
	const d = join(temp, "drafts", `fishcut-test-ns-${n++}`);
	cpSync(join(temp, "src", "synthetic-basic"), d, { recursive: true });
	if (!plain) writeFileSync(join(d, "fishcut.json"), FUTURE);
	return d;
}

const bytes = (dir: string) =>
	readdirSync(dir, { recursive: true, encoding: "utf8" })
		.sort()
		.map((f) => {
			try {
				return [f, readFileSync(join(dir, f), "base64")];
			} catch {
				return [f, null];
			}
		});

const refused = (r: { code: number; out: string }) => {
	expect(r.code).toBe(1);
	const body = JSON.parse(r.out) as {
		error: { code: string; retryable: boolean; message: string };
	};
	expect(body.error.code).toBe("conflict");
	expect(body.error.retryable).toBe(false);
	expect(body.error.message).toContain("fishcut.json");
	expect(body.error.message).toContain("its version is 2");
};

const del = (d: string, ...flags: string[]) =>
	capcut(["segment", "delete", d, "--segment", SEGMENT, ...flags, "--json"]);

describe("a draft whose fishcut.json is of an unknown version is not written (#1477)", () => {
	// 1d198cabd: retries of a draft with a future Fishcut version return the same durable
	// conflict regardless of output mode, preserving the unknown data byte-for-byte.
	test(
		"generated future versions remain untouched on repeated save attempts",
		async () => {
			for (const version of [2, 3, 17]) {
				const draft = fresh(true);
				writeFileSync(
					join(draft, "fishcut.json"),
					JSON.stringify({
						schema: "fishcut.capcut-namespace",
						version,
						segments: { preserve: version },
					}),
				);
				const baseline = bytes(draft);
				const out = join(temp, `future-copy-${version}`);
				for (const flags of [["--in-place"], ["--out", out], ["--in-place"]]) {
					const result = await del(draft, ...flags);
					const body = JSON.parse(result.out);
					expect(body.error).toMatchObject({
						retryable: false,
						code: "conflict",
					});
					expect(body.error.message).toContain(`its version is ${version}`);
					expect(bytes(draft)).toEqual(baseline);
					expect(existsSync(out)).toBe(false);
				}
			}
		},
		SLOW,
	);
	test(
		"--in-place: refused, the draft byte-identical",
		async () => {
			const d = fresh();
			const before = bytes(d);
			refused(await del(d, "--in-place"));
			expect(bytes(d)).toEqual(before);
		},
		SLOW,
	);

	test(
		"--out: refused, no new draft, the source byte-identical",
		async () => {
			const d = fresh();
			const before = bytes(d);
			const out = join(temp, `copy-${n++}`);
			refused(await del(d, "--out", out));
			expect(existsSync(out)).toBe(false);
			expect(bytes(d)).toEqual(before);
		},
		SLOW,
	);

	test(
		"undo: a draft that got such a file after an edit is not written back",
		async () => {
			const d = fresh(true);
			expect((await del(d)).code).toBe(0);
			writeFileSync(join(d, "fishcut.json"), FUTURE);
			const before = bytes(d);
			refused(await capcut(["undo", d, "--json"]));
			expect(bytes(d)).toEqual(before);
		},
		SLOW,
	);

	test(
		"reading still works: capcut show",
		async () => {
			expect((await capcut(["show", fresh(), "--json"])).code).toBe(0);
		},
		SLOW,
	);
});

// Installing, listing, reading and removing reference datasets on disk (glossary 레퍼런스 데이터셋, #2215). Synthetic only.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fillerRows,
	SYNTHETIC_ID,
	suspiciousRows,
	syntheticManifest,
	syntheticRows,
	writeSyntheticDataset,
} from "../test/fixtures/reference-dataset.ts";
import { DatasetError, parseDatasetQuery, queryDataset } from "./dataset.ts";
import {
	installDataset,
	listDatasets,
	readDataset,
	removeDataset,
} from "./dataset-store.ts";

const made: string[] = [];
const temp = () => {
	const path = mkdtempSync(join(tmpdir(), "fishcut-dataset-"));
	made.push(path);
	return path;
};
afterAll(() => {
	for (const path of made) rmSync(path, { recursive: true, force: true });
});
async function code(work: () => unknown): Promise<string> {
	try {
		await work();
	} catch (error) {
		return error instanceof DatasetError ? error.code : `other:${error}`;
	}
	return "none";
}
const root = (data: string) => join(data, "reference-datasets");
const files = (dir: string) => readdirSync(dir).sort();

describe("install", () => {
	test("copies the rows it kept into <data>/reference-datasets/<id>/ and says what it did with the rest", async () => {
		const data = temp();
		const source = writeSyntheticDataset(join(temp(), "set"), {
			rows: [...syntheticRows(), ...suspiciousRows()],
			rawLines: ["", "{ not json", JSON.stringify(syntheticRows()[0])],
		});
		const { dataset, report } = await installDataset(data, source);
		expect(dataset.id).toBe(SYNTHETIC_ID);
		expect(files(root(data))).toEqual([SYNTHETIC_ID]);
		expect(files(join(root(data), SYNTHETIC_ID))).toEqual([
			"install.json",
			"manifest.json",
			"rows.jsonl",
		]);
		// 9 valid + 5 whose link or vocabulary is repaired are kept; the 3 with a bad id or platform, the broken line and the
		// repeated id are not
		expect(report.read).toBe(9 + 8 + 2);
		expect(report.kept).toBe(9 + 5);
		expect(report.refused).toEqual({
			bad_id: 2,
			bad_platform: 1,
			bad_json: 1,
			duplicate_id: 1,
		});
		expect(report.samples.map((s) => s.reason).sort()).toEqual([
			"bad_id",
			"bad_id",
			"bad_json",
			"bad_platform",
			"duplicate_id",
		]);
		expect(report.links_dropped).toBe(4);
		expect(report.roles_dropped).toBe(1);
		expect(report.devices_dropped).toBe(1);
		expect(dataset.count).toBe(report.kept);
		// the installed rows are the checked rows: no bad link and no unknown role is in the file
		const stored = readFileSync(
			join(root(data), SYNTHETIC_ID, "rows.jsonl"),
			"utf8",
		);
		for (const bad of [
			"http://www.tiktok.com",
			"evil.example",
			"javascript:",
			"banana",
			"bogus",
		])
			expect(stored).not.toContain(bad);
		const manifest = JSON.parse(
			readFileSync(join(root(data), SYNTHETIC_ID, "manifest.json"), "utf8"),
		);
		expect(manifest.count).toBe(report.kept);
		// readable by this user only
		expect(
			statSync(join(root(data), SYNTHETIC_ID, "rows.jsonl")).mode & 0o077,
		).toBe(0);
		expect(statSync(join(root(data), SYNTHETIC_ID)).mode & 0o077).toBe(0);
		// the source folder is not touched
		expect(files(source)).toEqual(["manifest.json", "rows.jsonl"]);
	});

	test("a manifest that cannot be read, a missing folder or file, and a dataset with no kept row write nothing", async () => {
		const data = temp();
		const work = temp();
		expect(await code(() => installDataset(data, join(work, "nowhere")))).toBe(
			"bad_path",
		);
		const empty = join(work, "empty");
		mkdirSync(empty);
		expect(await code(() => installDataset(data, empty))).toBe("bad_path");
		for (const manifest of [
			{ id: "../escape" },
			{ version: 2 },
			{ schema: "other" },
		]) {
			const source = writeSyntheticDataset(join(work, `m${Math.random()}`), {
				manifest,
			});
			expect(await code(() => installDataset(data, source))).toBe(
				"bad_manifest",
			);
		}
		const noRows = writeSyntheticDataset(join(work, "no-rows"), {
			rows: [],
			rawLines: [
				"{ not json",
				JSON.stringify({ id: "tiktok:x", platform: "tiktok" }),
			],
		});
		expect(await code(() => installDataset(data, noRows))).toBe("empty");
		expect(
			await code(() => installDataset(data, join(noRows, "rows.jsonl"))),
		).toBe("bad_path");
		// nothing was made: no dataset folder and no half-written staging folder
		expect(existsSync(root(data)) ? files(root(data)) : []).toEqual([]);
	});

	test("an id that is installed is not overwritten unless asked, and a replace swaps the whole dataset", async () => {
		const data = temp();
		const work = temp();
		const first = writeSyntheticDataset(join(work, "a"), {
			rows: syntheticRows().slice(0, 3),
		});
		await installDataset(data, first);
		const second = writeSyntheticDataset(join(work, "b"), {
			rows: syntheticRows().slice(3, 8),
		});
		expect(await code(() => installDataset(data, second))).toBe("exists");
		expect(listDatasets(data)[0]?.count).toBe(3);
		const replaced = await installDataset(data, second, { replace: true });
		expect(replaced.dataset.count).toBe(5);
		expect(files(root(data))).toEqual([SYNTHETIC_ID]);
		const index = await readDataset(data, SYNTHETIC_ID);
		expect(index.rows.map((r) => r.id)).toEqual(
			syntheticRows()
				.slice(3, 8)
				.map((r) => String(r.id)),
		);
	});

	test("a staging folder an install left behind is deleted by the next install once it is old", async () => {
		const data = temp();
		const stale = join(root(data), ".installing-deadbeef");
		const fresh = join(root(data), ".installing-cafef00d");
		mkdirSync(stale, { recursive: true });
		mkdirSync(fresh, { recursive: true });
		const old = new Date(Date.now() - 3 * 3600_000);
		utimesSync(stale, old, old);
		await installDataset(data, writeSyntheticDataset(join(temp(), "set")));
		expect(files(root(data))).toEqual([".installing-cafef00d", SYNTHETIC_ID]);
	});
});

describe("list, read and remove", () => {
	test("list reads only the small files: it names the datasets without opening the rows", async () => {
		const data = temp();
		const work = temp();
		await installDataset(data, writeSyntheticDataset(join(work, "a")));
		// the newest install is first: let the clock move
		await Bun.sleep(5);
		await installDataset(
			data,
			writeSyntheticDataset(join(work, "b"), {
				manifest: { id: "second-set", name: "둘째" },
			}),
		);
		// a rows file that is not even JSON does not matter to the list
		writeFileSync(join(root(data), "second-set", "rows.jsonl"), "garbage");
		const listed = listDatasets(data);
		expect(listed.map((d) => d.id)).toEqual(["second-set", SYNTHETIC_ID]);
		expect(listed[1]).toMatchObject({
			name: "합성 게시물 묶음 가",
			source: {
				name: "Fixture Source",
				collected_at: "2026-12-08T13:50:00.000Z",
			},
			limitations: ["본문은 출처가 200자에서 자른 값이다"],
			count: syntheticRows().length,
		});
		// not datasets: a loose file, a folder under another name than its manifest's id, a hidden folder
		writeFileSync(join(root(data), "note.txt"), "x");
		mkdirSync(join(root(data), "copied"));
		writeFileSync(
			join(root(data), "copied", "manifest.json"),
			JSON.stringify(syntheticManifest()),
		);
		expect(listDatasets(data).map((d) => d.id)).toEqual([
			"second-set",
			SYNTHETIC_ID,
		]);
		expect(listDatasets(temp())).toEqual([]);
	});

	test("reading checks every line again: a hand edit cannot put a bad link, id or role on the page", async () => {
		const data = temp();
		await installDataset(
			data,
			writeSyntheticDataset(join(temp(), "set"), {
				rows: syntheticRows().slice(0, 3),
			}),
		);
		const path = join(root(data), SYNTHETIC_ID, "rows.jsonl");
		const lines = readFileSync(path, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		lines[0].url = "https://evil.example/x";
		lines[1].beats = [{ role: "banana", devices: ["bogus"] }];
		lines[2].id = "youtube:../../etc/passwd";
		writeFileSync(
			path,
			`${lines.map((l) => JSON.stringify(l)).join("\n")}\n\n{ broken\n${JSON.stringify(lines[0])}\n`,
		);
		const index = await readDataset(data, SYNTHETIC_ID);
		// the row with a bad id and the broken line and the repeat are skipped; the other two are repaired
		expect(index.rows.map((r) => r.id)).toEqual([
			"tiktok:7000000000000000001",
			"tiktok:7000000000000000002",
		]);
		expect(index.rows[0]?.url).toBeNull();
		expect(index.rows[1]?.beats[0]).toMatchObject({ role: null, devices: [] });
	});

	test("an installed dataset answers a query, a missing one or an id that is a path is not found", async () => {
		const data = temp();
		await installDataset(
			data,
			writeSyntheticDataset(join(temp(), "set"), {
				rows: [...syntheticRows(), ...fillerRows(30)],
			}),
		);
		const index = await readDataset(data, SYNTHETIC_ID);
		const page = queryDataset(
			index,
			parseDatasetQuery(
				new URLSearchParams(
					"platform=tiktok&q=채움&limit=5&offset=5&sort=views",
				),
			),
		);
		expect(page.total).toBe(30);
		expect(page.rows.length).toBe(5);
		expect(page.rows[0]?.metrics.views).toBe(1_000 - 5);
		for (const id of ["nothing", "../x", "", "Upper", `${SYNTHETIC_ID}/..`])
			expect(await code(() => readDataset(data, id))).toBe("not_found");
		expect(() => removeDataset(data, "../x")).toThrow(DatasetError);
	});

	test("remove deletes the dataset's folder and nothing else", async () => {
		const data = temp();
		const work = temp();
		await installDataset(data, writeSyntheticDataset(join(work, "a")));
		await installDataset(
			data,
			writeSyntheticDataset(join(work, "b"), { manifest: { id: "other-set" } }),
		);
		writeFileSync(join(data, "reference-discovery.json"), "{}");
		removeDataset(data, SYNTHETIC_ID);
		expect(files(root(data))).toEqual(["other-set"]);
		expect(existsSync(join(data, "reference-discovery.json"))).toBe(true);
		expect(await code(async () => removeDataset(data, SYNTHETIC_ID))).toBe(
			"not_found",
		);
		expect(files(join(root(data), "other-set"))).toEqual([
			"install.json",
			"manifest.json",
			"rows.jsonl",
		]);
	});
});

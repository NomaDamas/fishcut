// Coverr music (`GET /audios`, #1270) through the fake service: the person's key in x-api-key, pages counted from 0,
// the API's non-commercial license on every track, music only, no premium tracks, files only from Coverr's host.
// The answer is in the shape https://api.coverr.co/docs/audios/ documents (not called live: no key was connected).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderError } from "../provider.ts";
import {
	type FakeAudioSearch,
	startFakeAudioSearch,
} from "../test/fake-audio-search.ts";
import { CoverrAudioProvider } from "./coverr.ts";
import { type AudioSearchRequest, DEFAULT_LICENSES } from "./search.ts";

let fake: FakeAudioSearch;
let dir: string;
const KEY = "cv-secret-key-0123456789";
const provider = (values: Record<string, string> = { COVERR_API_KEY: KEY }) =>
	new CoverrAudioProvider({
		env: {
			FISHCUT_API_FAKE_ONLY: "1",
			FISHCUT_API_BASE_COVERR_AUDIO: fake.base,
		},
		keys: (name) => values[name],
	});
const req = (over: Partial<AudioSearchRequest> = {}): AudioSearchRequest => ({
	query: "ambient",
	kind: "bgm",
	licenses: ["nc"],
	page: 1,
	...over,
});
async function code(p: Promise<unknown>): Promise<string> {
	try {
		await p;
	} catch (error) {
		if (error instanceof ProviderError) return error.code;
		throw error;
	}
	return "no error";
}

beforeAll(() => {
	fake = startFakeAudioSearch();
	dir = mkdtempSync(join(tmpdir(), "fc-coverr-audio-"));
});
afterAll(() => {
	fake.stop();
	rmSync(dir, { recursive: true, force: true });
});

describe("Coverr music", () => {
	test("no key: refused before any call; without the nc family or for effects, no call", async () => {
		const n = fake.requests.length;
		expect(await code(provider({}).search(req(), {}))).toBe("key_missing");
		expect(
			(await provider().search(req({ licenses: ["cc0"] }), {})).items,
		).toEqual([]);
		expect((await provider().search(req({ kind: "sfx" }), {})).items).toEqual(
			[],
		);
		expect(fake.requests.length).toBe(n);
	});

	test("search: the key only in x-api-key, pages from 0, every track nc, premium and file-less tracks dropped", async () => {
		const n = fake.requests.length;
		const page = await provider().search(req({ page: 2 }), {});
		const sent = fake.requests.slice(n);
		expect(sent.length).toBe(1);
		expect(sent[0]?.path).toBe("/audios");
		expect(sent[0]?.headers.get("x-api-key")).toBe(KEY);
		expect(sent[0]?.query.get("page")).toBe("1");
		expect(sent[0]?.query.get("query")).toBe("ambient");
		expect(sent[0]?.query.toString()).not.toContain(KEY);
		expect(page.items.map((i) => [i.id, i.duration_ms, i.file_type])).toEqual([
			["gpIAc9b7pk", 85260, "wav"],
			["Qm3xT8vLd2", 120000, "mp3"],
		]);
		// the premium track and the one with no file address are the two dropped
		expect(page.dropped).toBe(2);
		expect(page.page_count).toBe(2);
		for (const i of page.items) {
			expect(i.license.id).toBe("LicenseRef-Coverr-API");
			expect(i.license.group).toBe("nc");
			expect(i.license.commercial).toBe(false);
			expect(i.license.condition).toBe("비상업 이용만");
			expect(i.license.credit).toBe("required");
			expect(i.kind).toBe("bgm");
			expect(i.author).toBe("Coverr");
			expect(i.attribution_text).toContain("Coverr API (non-commercial)");
		}
		// the master file when Coverr gives one, else the smaller download (marked so)
		expect(page.items[0]?.preview_only).toBe(false);
		expect(page.items[0]?.media_url).toContain("/master.wav");
		expect(page.items[1]?.preview_only).toBe(true);
		expect(page.items[1]?.media_url).toContain("/preview-download.mp3");
		const all = await provider().search(
			req({ licenses: DEFAULT_LICENSES }),
			{},
		);
		expect(all.items.length).toBe(2);
	});

	test("lookup by id: found, a premium track and an unknown id are not, a bad id is refused", async () => {
		expect((await provider().lookup("gpIAc9b7pk", {}))?.title).toBe(
			"Zero Gravity",
		);
		expect(await provider().lookup("Pr3m1umTrk", {})).toBeUndefined();
		expect(await provider().lookup("nothing0", {})).toBeUndefined();
		expect(await code(provider().lookup("../x", {}))).toBe("bad_request");
	});

	test("preview and fetch write the file and a 출처 기록 with the non-commercial license", async () => {
		const p = provider();
		const item = (await p.search(req(), {})).items[0];
		if (!item) throw new Error("no result");
		const heard = await p.preview(item, {});
		expect(heard.type).toBe("audio/wav");
		const out = join(dir, "coverr.bin");
		const got = await p.fetch(item, out, { workDir: dir });
		expect(readFileSync(out).subarray(0, 4).toString()).toBe("RIFF");
		expect(got.record).toMatchObject({
			source: "coverr-audio",
			source_id: "gpIAc9b7pk",
			license_id: "LicenseRef-Coverr-API",
			attribution_text: item.attribution_text,
			preview_only: false,
		});
	});

	test("files only from Coverr's own host over https", async () => {
		const p = provider();
		const item = (await p.search(req(), {})).items[0];
		if (!item) throw new Error("no result");
		for (const bad of [
			"https://evil.example/a.wav",
			"http://storage.coverr.co/a.wav",
			"https://storage.googleapis.com/coverr-public/other.wav",
		])
			expect(await code(p.preview({ ...item, preview_url: bad }, {}))).toBe(
				"bad_result",
			);
	});
});

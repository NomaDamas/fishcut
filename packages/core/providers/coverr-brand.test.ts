// Coverr's logo (#1270): read from the official address only (https, Coverr's public bucket, the two logo paths),
// with no key, no redirects, only SVG and a size limit; served for both Coverr providers.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { CoverrAudioProvider } from "./audio/coverr.ts";
import {
	COVERR_LOGO_HOST,
	COVERR_LOGO_LIMIT,
	coverrLogoAddress,
	coverrLogoAllowed,
} from "./coverr-brand.ts";
import { ProviderError } from "./provider.ts";
import { startFakeAudioSearch } from "./test/fake-audio-search.ts";
import { CoverrProvider } from "./visual-search/coverr.ts";
import { PexelsProvider } from "./visual-search/pexels.ts";

const fake = {
	audio: undefined as ReturnType<typeof startFakeAudioSearch> | undefined,
};
beforeAll(() => {
	fake.audio = startFakeAudioSearch();
});
afterAll(() => fake.audio?.stop());

async function code(p: Promise<unknown>): Promise<string> {
	try {
		await p;
	} catch (error) {
		if (error instanceof ProviderError) return error.code;
		throw error;
	}
	return "no error";
}

describe("the official logo address", () => {
	test("Coverr's bucket and the two logo paths, nothing else", () => {
		expect(coverrLogoAddress("white", "https://api.coverr.co")).toBe(
			`https://${COVERR_LOGO_HOST}/coverr-public/logos/logo-white.svg`,
		);
		expect(coverrLogoAddress("dark", "https://api.coverr.co")).toBe(
			`https://${COVERR_LOGO_HOST}/coverr-public/logos/logo-dark.svg`,
		);
		expect(() =>
			coverrLogoAddress("../x" as "white", "https://api.coverr.co"),
		).toThrow(ProviderError);
		const ok = (u: string) => coverrLogoAllowed(new URL(u));
		expect(
			ok("https://storage.googleapis.com/coverr-public/logos/logo-dark.svg"),
		).toBe(true);
		for (const bad of [
			"https://storage.googleapis.com/coverr-public/logos/logo-dark.svg?x=1",
			"https://storage.googleapis.com/coverr-public/logos/logo-red.svg",
			"https://storage.googleapis.com/other/logos/logo-dark.svg",
			"https://evil.example/coverr-public/logos/logo-dark.svg",
			"https://storage.googleapis.com:8443/coverr-public/logos/logo-dark.svg",
		])
			expect([bad, ok(bad)]).toEqual([bad, false]);
	});
});

describe("reading the logo", () => {
	const stub = (
		seen: { url: string; init: RequestInit | undefined }[],
		body: Uint8Array,
		type: string,
	) =>
		(async (url: string | URL | Request, init?: RequestInit) => {
			seen.push({ url: String(url), init });
			return new Response(new Blob([body as Uint8Array<ArrayBuffer>]), {
				headers: { "content-type": type },
			});
		}) as typeof fetch;
	const svg = new TextEncoder().encode(
		"<svg xmlns='http://www.w3.org/2000/svg'/>",
	);

	test("both Coverr providers read the official file with no key and no redirects", async () => {
		const seen: { url: string; init: RequestInit | undefined }[] = [];
		for (const make of [
			(f: typeof fetch) =>
				new CoverrProvider({
					env: {},
					keys: () => "cv-secret-key-0123456789",
					fetch: f,
				}),
			(f: typeof fetch) =>
				new CoverrAudioProvider({
					env: {},
					keys: () => "cv-secret-key-0123456789",
					fetch: f,
				}),
		]) {
			const p = make(stub(seen, svg, "image/svg+xml; charset=utf-8"));
			expect(p.hasBrandLogo).toBe(true);
			const got = await p.brandLogo("white", {});
			expect(got.type).toBe("image/svg+xml");
			expect(got.bytes.length).toBe(svg.length);
		}
		expect(seen.map((s) => s.url)).toEqual([
			`https://${COVERR_LOGO_HOST}/coverr-public/logos/logo-white.svg`,
			`https://${COVERR_LOGO_HOST}/coverr-public/logos/logo-white.svg`,
		]);
		for (const s of seen) {
			expect(s.init?.redirect).toBe("error");
			expect(JSON.stringify(s.init?.headers ?? {})).not.toContain("cv-secret");
		}
	});

	test("only SVG, within the size limit, and not an unknown variant", async () => {
		const p = (body: Uint8Array, type: string) =>
			new CoverrProvider({
				env: {},
				keys: () => undefined,
				fetch: stub([], body, type),
			});
		expect(await code(p(svg, "text/html").brandLogo("dark", {}))).toBe(
			"bad_result",
		);
		expect(
			await code(
				p(new Uint8Array(COVERR_LOGO_LIMIT + 1), "image/svg+xml").brandLogo(
					"dark",
					{},
				),
			),
		).toBe("bad_result");
		expect(
			await code(p(svg, "image/svg+xml").brandLogo("red" as "dark", {})),
		).toBe("bad_request");
	});

	test("with the fake service (tests): the same read against this machine, never the real bucket", async () => {
		const base = fake.audio?.base ?? "";
		const p = new CoverrAudioProvider({
			env: { FISHCUT_API_FAKE_ONLY: "1", FISHCUT_API_BASE_COVERR_AUDIO: base },
			keys: () => undefined,
		});
		const got = await p.brandLogo("dark", {});
		expect(got.type).toBe("image/svg+xml");
		expect(new TextDecoder().decode(got.bytes)).toContain("<svg");
		expect(fake.audio?.requests.at(-1)?.path).toBe(
			"/coverr-public/logos/logo-dark.svg",
		);
	});

	test("a source whose terms do not ask for a logo has none", async () => {
		const p = new PexelsProvider({ env: {}, keys: () => undefined });
		expect(p.hasBrandLogo).toBe(false);
		expect(await code(p.brandLogo("dark", {}))).toBe("bad_request");
	});
});

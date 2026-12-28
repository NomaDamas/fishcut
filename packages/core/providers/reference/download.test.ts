// Reference download (#904, glossary 내려받기): the link check, the facts reader, the yt-dlp argument list, the yt-dlp
// provider against a stand-in program (a shell script that writes what yt-dlp writes), and the fake provider.
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";
import { POST_TEXT_MAX } from "../../kernel/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { ProviderError } from "../provider.ts";
import { createDefaultProviders } from "../setup.ts";
import { FakeDownloadProvider } from "../test/fake-download.ts";
import {
	checkDownloadUrl,
	cleanFacts,
	cleanPostText,
	isoDate,
} from "./download.ts";
import {
	downloadArgs,
	factsFromInfo,
	INSTALL_HINT,
	YtDlpProvider,
} from "./yt-dlp.ts";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});
function temp(): string {
	const dir = mkdtempSync(join(tmpdir(), "fishcutdl."));
	temps.push(dir);
	return dir;
}

/** A stand-in for yt-dlp: `--version` prints a version; a download writes download.mp4 and download.info.json. */
function standIn(dir: string, body: string): string {
	const file = join(dir, "fake-yt-dlp");
	writeFileSync(
		file,
		`#!/bin/sh
if [ "$1" = "--version" ]; then echo 2099.01.02; exit 0; fi
out=""; prev=""
for a in "$@"; do
  if [ "$prev" = "-o" ]; then out="$a"; fi
  prev="$a"
done
dir=$(dirname "$out")
${body}
`,
	);
	chmodSync(file, 0o755);
	return file;
}

describe("link and facts readers", () => {
	test("checkDownloadUrl takes one http or https link", () => {
		expect(checkDownloadUrl("https://example.com/watch?v=1")).toBe(
			"https://example.com/watch?v=1",
		);
		for (const bad of [
			"",
			undefined,
			"ftp://example.com/a",
			"file:///etc/passwd",
			"javascript:alert(1)",
			"not a link",
			"https://example.com/a b",
			`https://example.com/${"a".repeat(2000)}`,
			"-o /tmp/x",
		])
			expect(() => checkDownloadUrl(bad)).toThrow();
	});

	test("isoDate turns yt-dlp's YYYYMMDD into YYYY-MM-DD", () => {
		expect(isoDate("20261101")).toBe("2026-11-01");
		expect(isoDate("2026-11-01")).toBeUndefined();
		expect(isoDate(20261101)).toBeUndefined();
	});

	test("factsFromInfo keeps what the site said and leaves the rest out", () => {
		expect(
			factsFromInfo(
				{
					title: " 제목 ",
					duration: 12.5,
					uploader: "Up",
					channel: "Chan",
					upload_date: "20261101",
					view_count: 77,
					license: "CC BY",
					webpage_url: "https://example.com/v/1",
				},
				"https://short.link/x",
			),
		).toEqual({
			source_url: "https://example.com/v/1",
			title: "제목",
			duration_s: 12.5,
			uploader: "Up",
			channel: "Chan",
			upload_date: "2026-11-01",
			view_count: 77,
			license: "CC BY",
		});
		expect(
			factsFromInfo({ view_count: -1, duration: 0 }, "https://a.b/c"),
		).toEqual({ source_url: "https://a.b/c" });
		expect(() => factsFromInfo(null, "https://a.b/c")).toThrow(ProviderError);
	});

	test("factsFromInfo and cleanFacts keep the post text with its line breaks (#2886)", () => {
		const facts = factsFromInfo(
			{ description: "첫 줄 \r\n\r\n#tag  #other\u001b[31m\n" },
			"https://a.b/c",
		);
		expect(facts.description).toBe("첫 줄\n\n#tag #other [31m");
		expect(cleanFacts(facts, "https://a.b/c").description).toBe(
			"첫 줄\n\n#tag #other [31m",
		);
		expect(factsFromInfo({ description: " \n " }, "https://a.b/c")).toEqual({
			source_url: "https://a.b/c",
		});
		expect(
			cleanFacts(
				{ source_url: "https://a.b/c", description: 5 as unknown as string },
				"https://a.b/c",
			),
		).toEqual({ source_url: "https://a.b/c" });
	});

	test("cleanPostText folds runs of blank lines and stops at the limit without half a character", () => {
		expect(cleanPostText("a\n\n\n\n\nb")).toBe("a\n\nb");
		expect(cleanPostText("a\u2028b")).toBe("a\nb");
		expect(cleanPostText("x".repeat(POST_TEXT_MAX + 50))).toHaveLength(
			POST_TEXT_MAX,
		);
		const cut = cleanPostText(`${"x".repeat(POST_TEXT_MAX - 1)}😀`);
		expect(cut).toBe("x".repeat(POST_TEXT_MAX - 1));
	});

	test("downloadArgs ignore the user's yt-dlp config, take one video, and end with -- and the link", () => {
		const args = downloadArgs("https://example.com/-v", "/w");
		expect(args).toContain("--ignore-config");
		expect(args).toContain("--no-playlist");
		expect(args.slice(-2)).toEqual(["--", "https://example.com/-v"]);
		expect(args).not.toContain("--cookies");
		expect(args).not.toContain("--cookies-from-browser");
		expect(args[args.indexOf("-o") + 1]).toBe("/w/download.%(ext)s");
		expect(args[args.indexOf("--ffmpeg-location") + 1]).toBe(FFMPEG);
	});
});

describe("YtDlpProvider with a stand-in program", () => {
	test("downloads one file and reads the facts and the version", async () => {
		const dir = temp();
		const program = standIn(
			dir,
			`echo "download: 50.0%"; echo "download:100.0%"
echo video > "$dir/download.mp4"
echo '{"title":"T","upload_date":"20261101","view_count":5,"webpage_url":"https://example.com/v/9"}' > "$dir/download.info.json"`,
		);
		const work = join(dir, "work");
		mkdirSync(work);
		const seen: number[] = [];
		const r = await new YtDlpProvider(program).download(
			{ url: "https://example.com/v/9" },
			{ workDir: work, progress: (f) => seen.push(f) },
		);
		expect(r.file).toBe(join(work, "download.mp4"));
		expect(r.tool).toEqual({ name: "yt-dlp", version: "2099.01.02" });
		expect(r.facts).toEqual({
			source_url: "https://example.com/v/9",
			title: "T",
			upload_date: "2026-11-01",
			view_count: 5,
		});
		expect(seen).toContain(0.5);
	});

	// b3df3c88b: the diagnostic suffix keeps the last three lines and removes incidental local paths.
	test("the visible provider failure depends only on the last three diagnostic lines", async () => {
		for (const count of [3, 4, 7]) {
			const dir = temp();
			const lines = Array.from(
				{ length: count },
				(_, i) => `message-${i} /tmp/fixture-${i}.wav`,
			);
			const body = lines
				.map((line) => `echo '${line}' >&2`)
				.concat("exit 1")
				.join("\n");
			const provider = new YtDlpProvider(standIn(dir, body));
			const err = await provider
				.download({ url: "https://example.test/video" }, { workDir: dir })
				.catch((e: unknown) => e);
			expect(err).toBeInstanceOf(ProviderError);
			expect((err as ProviderError).message).toBe(
				"yt-dlp: exited 1: " +
					lines
						.slice(-3)
						.map((line) => `${line.split(" ")[0]} <path>`)
						.join(" | "),
			);
		}
	});
	test("a failing run is provider_failed with the tail of what yt-dlp said", async () => {
		const dir = temp();
		const program = standIn(dir, `echo "ERROR: Video unavailable" >&2; exit 1`);
		const work = join(dir, "work");
		mkdirSync(work);
		const error = await new YtDlpProvider(program)
			.download({ url: "https://example.com/v/9" }, { workDir: work })
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ProviderError);
		expect((error as ProviderError).code).toBe("provider_failed");
		expect((error as Error).message).toContain("Video unavailable");
	});

	test("two files, or none, are no_result", async () => {
		const dir = temp();
		const program = standIn(dir, "exit 0");
		const work = join(dir, "work");
		mkdirSync(work);
		const error = await new YtDlpProvider(program)
			.download({ url: "https://example.com/v/9" }, { workDir: work })
			.catch((e: unknown) => e);
		expect((error as ProviderError).code).toBe("no_result");
	});

	test("a link that is not http(s) is refused before any process starts", async () => {
		const error = await new YtDlpProvider("no-such-yt-dlp-program")
			.download({ url: "file:///etc/passwd" }, { workDir: temp() })
			.catch((e: unknown) => e);
		expect((error as ProviderError).code).toBe("bad_request");
	});

	test("cancel stops the run and leaves no result", async () => {
		const dir = temp();
		const program = standIn(dir, "sleep 30");
		const work = join(dir, "work");
		mkdirSync(work);
		const stop = new AbortController();
		const run = new YtDlpProvider(program)
			.download(
				{ url: "https://example.com/v/9" },
				{ workDir: work, signal: stop.signal },
			)
			.catch((e: unknown) => e);
		await Bun.sleep(300);
		stop.abort();
		const error = await run;
		expect((error as ProviderError).code).toBe("cancelled");
		expect(existsSync(join(work, "download.mp4"))).toBe(false);
	});

	test("a missing program is tool_missing with the install message, and available() says the same", async () => {
		const provider = new YtDlpProvider("no-such-yt-dlp-program");
		expect(await provider.available()).toEqual({
			ok: false,
			reason: INSTALL_HINT,
		});
		expect(INSTALL_HINT).toContain("uv tool install yt-dlp");
		expect(INSTALL_HINT).toContain("brew install yt-dlp");
		const error = await provider
			.download({ url: "https://example.com/v/9" }, { workDir: temp() })
			.catch((e: unknown) => e);
		expect((error as ProviderError).code).toBe("tool_missing");
		expect((error as Error).message).toBe(INSTALL_HINT);
	});
});

describe("providers", () => {
	test("yt-dlp is the shipped reference_download provider, and a module's provider comes after it", () => {
		const set = createDefaultProviders();
		const ids = set.registry
			.forCapability(CAPABILITIES.referenceDownload)
			.map((p) => p.id);
		expect(ids).toEqual(["yt-dlp"]);
		set.registry.register(new FakeDownloadProvider());
		expect(
			set.registry
				.forCapability(CAPABILITIES.referenceDownload)
				.map((p) => p.id),
		).toEqual(["yt-dlp", "fake-download"]);
	});

	test("the fake provider fails on a link with 'fail'", async () => {
		const fake = new FakeDownloadProvider();
		const fail = await fake
			.download({ url: "https://example.com/fail" }, { workDir: temp() })
			.catch((e: unknown) => e);
		expect((fail as ProviderError).code).toBe("provider_failed");
	});
});

const hasControl = (v: string): boolean =>
	[...v].some(
		(c) =>
			c.charCodeAt(0) < 32 ||
			(c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159),
	);

describe("remote text is cleaned", () => {
	// ef2c5b155 (#904): formatting from a site's metadata becomes plain, single-line text in all display fields.
	test("normalizing downloaded metadata preserves words and is stable on a second read", () => {
		const url = "https://example.test/video";
		for (const gap of ["\t", "\n", "\r\n", "\n\t", "  "]) {
			for (const word of ["영상", "café", "音楽", "Teaser"]) {
				const text = `  ${word}${gap}${word}  `;
				const facts = cleanFacts(
					{
						source_url: url,
						title: text,
						channel: text,
						uploader: text,
						license: text,
					},
					url,
				);
				const expected = `${word} ${word}`;
				expect(facts).toEqual({
					source_url: url,
					title: expected,
					channel: expected,
					uploader: expected,
					license: expected,
				});
				expect(cleanFacts(facts, url)).toEqual(facts);
			}
		}
	});
	const evil = "A\u001b]8;;http://evil\u0007click\u001b]8;;\u0007\u001b[2J\nB";
	test("factsFromInfo and cleanFacts strip control characters and reject a bad page link", () => {
		const facts = factsFromInfo(
			{
				title: evil,
				uploader: evil,
				channel: evil,
				webpage_url: "javascript:alert(1)",
			},
			"https://example.com/v",
		);
		for (const v of [facts.title, facts.uploader, facts.channel])
			expect(hasControl(v ?? "")).toBe(false);
		expect(facts.title).toContain("click");
		expect(facts.source_url).toBe("https://example.com/v");
		const again = cleanFacts(
			{ source_url: "x\u001b[2J", title: evil, upload_date: "\u001b[2J" },
			"https://example.com/v",
		);
		expect(again.source_url).toBe("https://example.com/v");
		expect(again.upload_date).toBeUndefined();
		expect(hasControl(again.title ?? "")).toBe(false);
	});
});

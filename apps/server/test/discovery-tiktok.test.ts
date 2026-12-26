import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	DiscoveryProviderError,
	DiscoveryRegistry,
} from "@fishcut/core/discovery";
import { TikTokTrendsProvider } from "@fishcut/core/discovery/tiktok-trends";
import { Daemon } from "../src/daemon.ts";
import { discoverRoute } from "../src/discover-routes.ts";
import type { ProjectRegistry } from "../src/projects.ts";
import { ReferenceDiscoveryService } from "../src/reference-discovery.ts";

async function cli(data: string, ...args: string[]) {
	const child = Bun.spawn(
		[
			process.execPath,
			resolve(import.meta.dir, "../../cli/main.ts"),
			"--no-start",
			"--data-dir",
			data,
			"--json",
			"discover",
			...args,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	const [out, err, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	expect(code, err).toBe(0);
	return JSON.parse(out);
}

test("an explicit CLI search reads at most two pages, retains prior observations and never refreshes on view", async () => {
	const data = mkdtempSync(join(tmpdir(), "fishcut-trends-cli-"));
	const token = "synthetic-trend-secret";
	const advertiser = "1234567890123456789";
	const urls: URL[] = [];
	const link = "https://www.tiktok.com/@fixture/video/55";
	const provider = new TikTokTrendsProvider({
		env: { FISHCUT_TIKTOK_ADVERTISER_ID: advertiser },
		keyPresent: () => true,
		keys: () => token,
		fetch: async (url) => {
			urls.push(url);
			return Response.json({
				code: 0,
				data: {
					list: url.pathname.endsWith("/trending_list/")
						? [
								{
									hashtag_id: "2",
									hashtag_name: "여행",
									top_country_list: ["KR"],
								},
							]
						: [
								{
									hashtag_id: "2",
									top_video_list: [
										{ video_id: "55", share_url: link },
										{
											video_id: "56",
											share_url: "https://www.tiktok.com/@fixture/video/56",
										},
									],
								},
							],
				},
			});
		},
	});
	const daemon = new Daemon({
		dataDir: data,
		discoveryRegistry: new DiscoveryRegistry().register(provider),
		channelSync: { auto: false },
	});
	try {
		await daemon.start();
		const svc = daemon.referenceDiscovery;
		const at = new Date().toISOString();
		svc.import({
			url: link,
			user_notes: "Keep this",
			title: "User title",
			metrics: { views: 10, observed_at: at },
			evidence: { source: "external observation", observed_at: at },
		});
		expect(svc.providers()[0]?.state).toBe("ready");
		expect(() =>
			svc.start({ platform: "tiktok", query: "abc", period: "year" }),
		).toThrow();
		expect(() =>
			svc.start({ platform: "tiktok", query: "abc", country_code: "USA" }),
		).toThrow();
		expect(urls).toHaveLength(0);
		const started = await cli(
			data,
			"search",
			"#여행",
			"--platform",
			"tiktok",
			"--params",
			'{"country_code":"kr"}',
		);
		expect(started.search).toMatchObject({
			period: "week",
			country_code: "KR",
			platform: "tiktok",
			provider: provider.id,
		});
		const results = await cli(data, "results", started.search.id);
		expect(results.candidates).toHaveLength(2);
		expect(results.candidates[0]).toMatchObject({
			user_notes: "Keep this",
			title: "User title",
			metrics: { views: 10 },
			evidence: { source: "external observation" },
		});
		expect(results.candidates[1]).toMatchObject({
			metrics: { views: null },
			evidence: { source: provider.id },
		});
		svc.save("tiktok:56", {});
		svc.saved();
		expect(urls).toHaveLength(2);
		expect(urls[1]?.searchParams.get("date_range")).toBe("7DAY");
		const stored = readFileSync(join(data, "reference-discovery.json"), "utf8");
		expect(stored).not.toContain(token);
		expect(stored).not.toContain(advertiser);
		expect(stored).not.toContain("hashtag_id");
	} finally {
		await daemon.stop();
		rmSync(data, { recursive: true, force: true });
	}
});

test("the CLI opts in per link and the default path issues no lookup", async () => {
	const data = mkdtempSync(join(tmpdir(), "fishcut-oembed-cli-"));
	const daemon = new Daemon({
		dataDir: data,
		discoveryRegistry: new DiscoveryRegistry(),
		channelSync: { auto: false },
	});
	const lookup = spyOn(
		daemon.referenceDiscovery,
		"readTikTok",
	).mockResolvedValue({ sourceId: "12345", title: "Clip", creator: "Channel" });
	const link = "https://www.tiktok.com/@sample/video/12345";
	const run = async (...flags: string[]) =>
		(await cli(data, "import", link, ...flags)).candidate;
	try {
		await daemon.start();
		expect(await run()).toMatchObject({ title: link, creator: null });
		expect(lookup).not.toHaveBeenCalled();
		expect(await run("--tiktok-oembed")).toMatchObject({
			title: "Clip",
			creator: "Channel",
			metrics: { views: null },
		});
		expect(lookup).toHaveBeenCalledTimes(1);
	} finally {
		lookup.mockRestore();
		await daemon.stop();
		rmSync(data, { recursive: true, force: true });
	}
});

test("discover import only looks up single, explicit, local TikTok links and preserves the previous observation on failure", async () => {
	const data = mkdtempSync(join(tmpdir(), "fishcut-oembed-"));
	const link = "https://www.tiktok.com/@sample/video/12345";
	let calls = 0;
	const service = new ReferenceDiscoveryService(
		data,
		new DiscoveryRegistry(),
		{},
		async () => {
			if (++calls > 1)
				throw new DiscoveryProviderError("rate_limited", "Please wait");
			return { sourceId: "12345", title: "Title", creator: "Creator" };
		},
	);
	const call = (body: Record<string, unknown>, remote = false) =>
		discoverRoute(
			"POST",
			["api", "discover", "import"],
			new URL("http://localhost/api/discover/import"),
			async () => body,
			service,
			{ list: () => [] } as unknown as ProjectRegistry,
			() => "human",
			{ socket: false, remote },
		);
	try {
		await call({ url: link, user_notes: "Keep me" });
		await expect(
			call({ url: link, tiktok_oembed: true }, true),
		).rejects.toMatchObject({ status: 403 });
		await expect(
			call({ url: "https://www.instagram.com/reel/abc/", tiktok_oembed: true }),
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call({ url: link, tiktok_oembed: "true" }),
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call({ candidates: [{ url: link, tiktok_oembed: true }] }),
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call({ candidates: [{ url: link }], tiktok_oembed: true }),
		).rejects.toMatchObject({ status: 400 });
		expect(calls).toBe(0);
		expect(await call({ url: link, tiktok_oembed: true })).toMatchObject({
			candidate: {
				title: "Title",
				creator: "Creator",
				user_notes: "Keep me",
				metrics: { views: null },
			},
		});
		await expect(
			call({ url: link, tiktok_oembed: true, user_notes: "Ignored" }),
		).rejects.toMatchObject({ status: 429 });
		expect(calls).toBe(2);
		expect(service.results()).toHaveLength(1);
		expect(service.candidate("tiktok:12345")).toMatchObject({
			title: "Title",
			user_notes: "Keep me",
		});
	} finally {
		service.stop();
		rmSync(data, { recursive: true, force: true });
	}
});

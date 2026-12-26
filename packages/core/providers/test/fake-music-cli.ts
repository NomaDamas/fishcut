// Program side of the fake music provider: `bun fake-music-cli.ts <request.json> <result.json>`.
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [requestPath, resultPath] = process.argv.slice(2);
if (!requestPath || !resultPath) {
	console.error("usage: bun fake-music-cli.ts <request.json> <result.json>");
	process.exit(2);
}
const req = JSON.parse(readFileSync(requestPath, "utf8")) as {
	file: string;
	segments: { start_us: number; duration_us: number }[];
};
const name = basename(req.file);
let result: unknown;
if (name.includes("ratelimited"))
	result = { error: { code: "rate_limited", message: "429 from the service" } };
else if (name.includes("offline"))
	result = { error: { code: "network", message: "cannot reach the service" } };
else if (name.includes("garbage")) result = { matches: "not a list" };
else
	result = {
		matches: req.segments.map((s, i) =>
			i % 2 === 0
				? {
						...s,
						matched: true,
						title: "Fake Song",
						artist: "Fake Artist",
						url: "https://example.invalid/track/42",
						isrc: "XX0000000001",
						provider_track_id: "42",
					}
				: { ...s, matched: false },
		),
	};
req.segments.forEach((_, i) => {
	console.log(
		JSON.stringify({
			progress: (i + 1) / req.segments.length,
			message: `window ${i + 1}`,
		}),
	);
});
writeFileSync(resultPath, `${JSON.stringify(result)}\n`);

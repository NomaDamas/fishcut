// Program side of the fake reference analysis provider (fake-reference.ts): reads the request file, writes the
// result file in the local shim's shape. Deterministic; the video file must exist (as the real shim needs).
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const [requestPath, resultPath] = process.argv.slice(2);
if (!requestPath || !resultPath)
	throw new Error("usage: fake-reference-cli <request> <result>");
const req = JSON.parse(readFileSync(requestPath, "utf8")) as {
	video: string;
	duration_s: number;
	transcript: boolean;
};
if (!existsSync(req.video)) {
	console.error(`no video at ${req.video}`);
	process.exit(3);
}
const delay = Number(process.env.FISHCUT_FAKE_REFERENCE_DELAY_MS ?? 0);
if (delay > 0) await Bun.sleep(delay);
console.log(JSON.stringify({ progress: 0.5, message: "편집점" }));
const cuts = [0];
// whole seconds, none in the last half second (a probe may give 3.008 s for a 3 s file)
for (let t = 1; t < req.duration_s - 0.5; t++) cuts.push(t);
cuts.push(req.duration_s);
const lines: [number, number, string][] = [];
if (req.transcript)
	for (let t = 0; t + 0.8 <= req.duration_s; t++)
		lines.push([t + 0.1, t + 0.8, `줄 ${t + 1}`]);
writeFileSync(
	resultPath,
	JSON.stringify({
		cuts,
		lines,
		transcript_source: req.transcript ? "fake transcript" : null,
	}),
);

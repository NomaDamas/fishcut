// Program behind the fake transcription provider (fake-transcribe.ts):
//   bun fake-transcribe-cli.ts <request.json> <result.json>
// Answers with the words in the file named by FISHCUT_FAKE_TRANSCRIPT.
import { readFileSync, writeFileSync } from "node:fs";

const [requestPath, resultPath] = Bun.argv.slice(2);
if (!requestPath || !resultPath) {
	console.error("usage: fake-transcribe-cli.ts <request> <result>");
	process.exit(2);
}
const file = process.env.FISHCUT_FAKE_TRANSCRIPT;
if (!file) {
	console.error("FISHCUT_FAKE_TRANSCRIPT is not set");
	process.exit(3);
}
JSON.parse(readFileSync(requestPath, "utf8"));
console.log(JSON.stringify({ progress: 0.5, message: "hearing" }));
const words = JSON.parse(readFileSync(file, "utf8"));
writeFileSync(resultPath, JSON.stringify({ words, info: { fake: true } }));

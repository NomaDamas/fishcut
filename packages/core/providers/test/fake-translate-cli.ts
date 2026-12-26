// Program behind the fake translation provider (fake-translate.ts):
//   bun fake-translate-cli.ts <request.json> <result.json>
// Answers each line from the JSON object named by FISHCUT_FAKE_TRANSLATIONS, else "[<to>] <line>".
import { readFileSync, writeFileSync } from "node:fs";

const [requestPath, resultPath] = Bun.argv.slice(2);
if (!requestPath || !resultPath) {
	console.error("usage: fake-translate-cli.ts <request> <result>");
	process.exit(2);
}
const req = JSON.parse(readFileSync(requestPath, "utf8")) as {
	texts: string[];
	to: string;
};
const file = process.env.FISHCUT_FAKE_TRANSLATIONS;
const known: { [line: string]: string } = file
	? JSON.parse(readFileSync(file, "utf8"))
	: {};
console.log(JSON.stringify({ progress: 0.5, message: "translating" }));
writeFileSync(
	resultPath,
	JSON.stringify({
		texts: req.texts.map((t) => known[t] ?? `[${req.to}] ${t}`),
	}),
);

// What the word timing says while its first run fetches its models (#1666): whispermlx fetches them by itself, minutes in
// which nothing else moves. The provider and its shim (align_job.py) are the real ones; `uv` runs the shim with python3
// and `uvx` writes a transcript of one word, so nothing is fetched. The model cache is a folder of this test's own.
import { afterAll, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ModelCatalog, type ModelEntry } from "../catalog.ts";
import { useHub, writeModel, writeRepo } from "../test/fake-hf.ts";
import { WhisperMlxProvider } from "./local-speech.ts";

const root = mkdtempSync("/tmp/fc-align-wait-");
const hub = join(root, "hub");
const bin = join(root, "bin");
const leaveHub = useHub(hub);
const path = process.env.PATH;
mkdirSync(bin);
for (const [name, text] of [
	// uv run --quiet --script align_job.py <request> <result>
	["uv", 'shift 3\nexec python3 "$@"\n'],
	[
		"uvx",
		`while [ $# -gt 0 ]; do [ "$1" = --output_dir ] && out="$2"; shift; done
echo '{"segments":[{"words":[{"word":"하나","start":0.1,"end":0.4}]}]}' > "$out/voice.json"
`,
	],
] as const) {
	writeFileSync(join(bin, name), `#!/bin/sh\n${text}`);
	chmodSync(join(bin, name), 0o755);
}
process.env.PATH = `${bin}:${path}`;
afterAll(() => {
	process.env.PATH = path;
	leaveHub();
	rmSync(root, { recursive: true, force: true });
});

const model = ModelCatalog.shipped().get(
	"whisper-large-v3-turbo",
) as ModelEntry;
let runs = 0;
/** The first thing one word timing says. */
async function says(language: string): Promise<string | undefined> {
	const workDir = join(root, `run${runs++}`);
	mkdirSync(workDir);
	const audio = join(workDir, "voice.wav");
	writeFileSync(audio, "fixture");
	const said: (string | undefined)[] = [];
	const { words } = await new WhisperMlxProvider().align(
		{ model, language, audio },
		{ workDir, progress: (_fraction, message) => said.push(message) },
	);
	expect(words).toEqual([{ text: "하나", start_us: 100_000, end_us: 400_000 }]);
	return said[0];
}

test("a first run says that it fetches its models, in the languages that need one that is not here", async () => {
	const fetching = "단어 시각 모델 받는 중 (처음 한 번)";
	expect(await says("ko")).toBe(fetching);
	expect(await says("en")).toBe(fetching);
	// only Korean reads with the aligner of its own
	await writeRepo(hub, "mlx-community/whisper-large-v3-turbo");
	expect(await says("ko")).toBe(fetching);
	expect(await says("en")).toBe("whispermlx");
	await writeModel(hub, "whisper-large-v3-turbo");
	expect(await says("ko")).toBe("whispermlx");
});

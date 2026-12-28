// 자막 글자 수 (#2071): the style check's `subtitle_chars` warns when a subtitle chunk has more than SUBTITLE_CHARS_TARGET
// characters (spaces and punctuation counted), and counts the ones over SUBTITLE_CHARS_MAX. The level is warn, so the
// report's `ok` does not change. Korean guides count characters, not 어절, so five short 어절 pass and a long one fails.
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import { createDocument, type VideoDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import {
	checkStyle,
	findFrame,
	findStyle,
	SUBTITLE_CHARS_MAX,
	SUBTITLE_CHARS_TARGET,
} from "./index.ts";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const US = 1_000_000;

function apply(
	doc: VideoDocument,
	commands: Command | Command[],
): VideoDocument {
	const r = runner.apply(doc, commands, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 1));
	return r.doc;
}

const base = (): VideoDocument =>
	apply(createDocument({ name: "subtitle-chars" }), {
		type: "frame.apply",
		params: { frame: "letterbox", style: "dev-demo" },
	});

/** A subtitle chunk `id` showing `text` for 1.5 s from `at`. */
function chunk(id: string, at: number, text: string): Command {
	return {
		type: "segment.add",
		params: {
			track_id: "trk_subtitle",
			id,
			at_us: at,
			duration_us: 1.5 * US,
			asset: { id: `asset_${id}`, kind: "text", props: { text } },
		},
	};
}

const frame = findFrame("letterbox");
const style = findStyle("dev-demo");
if (!frame || !style) throw new Error("missing letterbox or dev-demo");

const item = (doc: VideoDocument) =>
	checkStyle(doc, style, frame).checks.find((c) => c.id === "subtitle_chars");

describe("subtitle_chars", () => {
	test("the target is 15 and the exception ceiling is 18", () => {
		expect(SUBTITLE_CHARS_TARGET).toBe(15);
		expect(SUBTITLE_CHARS_MAX).toBe(18);
	});

	test("chunks of 15 characters or fewer pass, spaces and punctuation counted", () => {
		// "넷째는 슬로우 인, 슬로우" is 14 characters with its spaces and comma; 15 exactly is the edge
		const fifteen = "가".repeat(15);
		const doc = apply(base(), [
			chunk("s1", 3 * US, "넷째는 슬로우 인, 슬로우"),
			chunk("s2", 5 * US, fifteen),
		]);
		const it = item(doc);
		expect(it?.level).toBe("warn");
		expect(it?.ok).toBe(true);
		expect(it?.value).toBe("가장 긴 15자");
	});

	test("16 characters warn and the value names the longest one", () => {
		const doc = apply(base(), [
			chunk("s1", 3 * US, "가".repeat(16)),
			chunk("s2", 5 * US, "짧은 줄"),
		]);
		const it = item(doc);
		expect(it?.ok).toBe(false);
		expect(it?.value).toBe(
			"15자 넘는 덩어리 1개(18자 넘는 것 0개), 가장 긴 16자(s1, 3.00초)",
		);
	});

	test("chunks over 18 characters are counted apart from the 16 to 18 exceptions", () => {
		const doc = apply(base(), [
			chunk("s1", 3 * US, "가".repeat(18)),
			chunk("s2", 5 * US, "나".repeat(19)),
		]);
		expect(item(doc)?.value).toBe(
			"15자 넘는 덩어리 2개(18자 넘는 것 1개), 가장 긴 19자(s2, 5.00초)",
		);
	});

	test("five short 어절 pass and a two-어절 chunk over 15 characters warns", () => {
		const doc = apply(base(), [
			chunk("s1", 3 * US, "이게 왜 안 돼요"),
			chunk("s2", 5 * US, "애니메이터들이 천구백팔십일 년"),
		]);
		const it = item(doc);
		expect(it?.ok).toBe(false);
		expect(it?.value).toContain("가장 긴 16자");
	});

	test("a warning does not make the report fail by itself", () => {
		const doc = apply(base(), [chunk("s1", 3 * US, "가".repeat(17))]);
		const report = checkStyle(doc, style, frame);
		const failed = report.checks.filter((c) => !c.ok && c.level === "error");
		const withoutChars = failed.filter((c) => c.id !== "subtitle_chars");
		expect(failed).toEqual(withoutChars);
	});

	test("a line break counts as one space", () => {
		const doc = apply(base(), [
			chunk("s1", 3 * US, "가가가가가가가\n나나나나나나나"),
		]);
		expect(item(doc)?.value).toBe("가장 긴 15자");
	});

	test("a document without subtitles reports 자막 없음 and passes", () => {
		const it = item(base());
		expect(it?.ok).toBe(true);
		expect(it?.value).toBe("자막 없음");
	});
});

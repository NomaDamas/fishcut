import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import { createDocument } from "../document/build.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { audioMixProfile, loudnessTarget } from "./audio-mix.ts";
import { checkStyle, findFrame, findStyle } from "./index.ts";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());

const started = (style?: string) => {
	const r = runner.apply(
		createDocument({ name: "t" }),
		{
			type: "frame.apply",
			params: { frame: "letterbox", ...(style ? { style } : {}) },
		},
		{ actor: "ai" },
	);
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
};

describe("the profile target of the script style (#1391)", () => {
	test("a styled document reads its profile's target; one without a style has none", () => {
		expect(loudnessTarget(started("dev-demo"))).toBe(
			audioMixProfile("spoken").target_lufs,
		);
		expect(loudnessTarget(started())).toBeUndefined();
		expect(loudnessTarget(createDocument({ name: "draft" }))).toBeUndefined();
	});

	test("style check lists a narration piece that is not at the target and takes one that is", () => {
		const style = findStyle("dev-demo");
		const frame = findFrame("letterbox");
		if (!style || !frame) throw new Error("templates missing");
		const withVoice = (props: { [k: string]: number }) => {
			const r = runner.apply(
				started("dev-demo"),
				{
					type: "segment.add",
					params: {
						track_id: "trk_narration",
						id: "seg_voice",
						at_us: 0,
						duration_us: 2_000_000,
						asset: {
							id: "asset_voice",
							kind: "audio",
							source: {
								root: "project",
								path: "v.wav",
								sha256: "0".repeat(64),
							},
							props: { duration_us: 2_000_000 },
						},
						props,
					},
				},
				{ actor: "ai" },
			);
			if (!r.ok) throw new Error(JSON.stringify(r.errors));
			return checkStyle(r.doc, style, frame).checks.find(
				(c) => c.id === "narration_loudness",
			);
		};
		expect(withVoice({})).toMatchObject({ ok: false, level: "warn" });
		expect(withVoice({ loudness_target_lufs: -20 })?.ok).toBe(false);
		expect(withVoice({ loudness_target_lufs: -16 })?.ok).toBe(true);
		// 545d8b9d0 (#1391, #1392): a voice segment's recorded target must match the style across levels.
		for (let target = -36; target <= -4; target++) {
			expect(
				withVoice({ loudness_target_lufs: target })?.ok,
				String(target),
			).toBe(target === -16);
		}
	});
});

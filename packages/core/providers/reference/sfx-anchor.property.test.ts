import { expect, test } from "bun:test";
import { buildAnalysisRecord } from "./analysis-record.ts";

// fb319b03c (#1429): provider events put their visual anchor under on.what; losing it also lost whether the sound led or followed the picture.
test("sound events retain their chosen anchor and the signed distance to its frame", () => {
	for (const offsetUs of [-375_000, -1, 0, 1, 125_000, 450_000]) {
		for (const atUs of [1_000_000, 3_000_000]) {
			for (const direct of [undefined, "saved anchor"]) {
				const event = {
					t: atUs / 1e6,
					type: "pop",
					anchor: direct,
					on: {
						what: "caption appears",
						type: "subtitle_in",
						dt: offsetUs / 1e6,
					},
				};
				const record = buildAnalysisRecord({
					breakdown: {
						summary: { duration: 6 },
						shots: [],
						audio: { sfx: { events: [event] } },
					},
				});
				const [sound] = record.sfx;
				expect(sound?.anchor).toBe(direct ?? event.on.what);
				expect(sound?.anchor_type).toBe(event.on.type);
				if (!sound || sound.anchor_offset_us === null)
					throw new Error("missing time relative to the screen anchor");
				expect(sound.at_us).toBe(atUs);
				expect(sound.at_us - sound.anchor_offset_us).toBe(atUs + offsetUs);
			}
		}
	}
});

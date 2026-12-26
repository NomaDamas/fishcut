import { describe, expect, test } from "bun:test";
import { libraryRows } from "../src/widgets/library-sounds/lib/rows.ts";

const sounds = [
	{
		id: "sfx_missing",
		kind: "sfx" as const,
		name: "없는 소리",
		artist: "",
		duration_us: 1,
		use_for: [],
		tier: "core",
		available: false,
	},
	{
		id: "sfx_ready",
		kind: "sfx" as const,
		name: "사용 가능한 소리",
		artist: "",
		duration_us: 1,
		use_for: [],
		tier: "core",
		available: true,
	},
];

describe("libraryRows", () => {
	test("puts sounds available on this machine before missing indexed sounds", () => {
		expect(libraryRows(sounds, "sfx", [], "").map((sound) => sound.id)).toEqual(
			["sfx_ready", "sfx_missing"],
		);
	});
});

// The moving 프리비즈 scene from a cut's track (#1588), on synthetic tracks: hands that move become wrist keys that
// change over the whole cut and land where the picture has them; a hand outside every person box is not a hand; a
// moving object is keyed along its track; a shot without its track is an error, never a still scene.
import { describe, expect, test } from "bun:test";
import { stage3dOutline } from "../visual/types.ts";
import type { RecordShot } from "./analysis-record.ts";
import { PREVIZ_RULES } from "./previz.ts";
import { PinholeCamera } from "./previz-camera.ts";
import {
	boxHandTracks,
	canonicalPropColor,
	canonicalPropScale,
	inferInteraction,
	type MotionKey,
	PREVIZ_SCENE_SCHEMA,
	personFrameWidth,
	previzCutKind,
	previzMotionScene,
	previzMotionStage,
} from "./previz-motion.ts";
import {
	type HandFrame,
	type HandTrack,
	handTracks,
	type ObjectTrack,
	objectTracks,
	PREVIZ_TRACK_SCHEMA,
	type PrevizTrack,
	type TrackHand,
	type TrackRow,
	type TrackSample,
} from "./previz-track.ts";

const W = 576;
const H = 1024;
const FPS = 30;

// a hand drawn upright (fingers up, wrist at the bottom), in units of the wrist-to-middle-knuckle length
const LAYOUT: readonly [number, number][] = [
	[0, 0],
	[-0.3, -0.25],
	[-0.55, -0.45],
	[-0.7, -0.65],
	[-0.85, -0.85],
	[-0.35, -1],
	[-0.38, -1.3],
	[-0.4, -1.6],
	[-0.42, -1.9],
	[-0.1, -1.05],
	[-0.1, -1.4],
	[-0.1, -1.7],
	[-0.1, -2.0],
	[0.12, -1.0],
	[0.13, -1.33],
	[0.14, -1.6],
	[0.15, -1.85],
	[0.32, -0.9],
	[0.35, -1.15],
	[0.37, -1.35],
	[0.39, -1.55],
];

/** A hand whose wrist is at picture spot (u, v), `s` picture widths from wrist to middle knuckle. */
function hand(u: number, v: number, s: number, side = "Right"): TrackHand {
	return {
		side,
		score: 0.95,
		img: LAYOUT.map(([x, y]) => [u + x * s, v + (y * s * W) / H, 0]),
		world: LAYOUT.map(([x, y]) => [x * 0.09, y * 0.09, 0]),
	};
}

const person = (box: [number, number, number, number]) => ({
	label: "person",
	conf: 0.9,
	box,
	color: null,
});

function track(
	n: number,
	row: (f: number) => TrackRow,
	sample: (f: number) => Omit<TrackSample, "f">,
	every = 3,
): PrevizTrack {
	const samples: TrackSample[] = [];
	for (let f = 0; f < n; f += every) samples.push({ f, ...sample(f) });
	return {
		schema: PREVIZ_TRACK_SCHEMA,
		id: "shot_001",
		fps: FPS,
		frames: n,
		size: [W, H],
		rows: Array.from({ length: n }, (_, f) => row(f)),
		samples,
	};
}

function shot(n: number, id = "shot_001", start_us = 0): RecordShot {
	return {
		id,
		index: 1,
		start_us,
		end_us: start_us + Math.round((n * 1e6) / FPS),
		framing: {
			shot_size: "close-up",
			camera_angle: null,
			subject: "hands",
			position: "centred",
			center: { x: 0.5, y: 0.5 },
			face: null,
		},
		camera: {
			support: "fixed",
			motion: "static",
			move: null,
			shake: null,
			zoom_per_s: 0,
			pan_px_per_s: 0,
			pan_dir_deg: 0,
			rot_deg_per_s: 0,
		},
		production: {
			kind: "live_action",
			confidence: null,
			origin: null,
			decided_by: null,
			role: null,
		},
	};
}

// two hands working on a desk, circling; the arms come in from the bottom edge (RT-DETR reads them as a person)
const N = 36;
const wristAt = (f: number, i: number): [number, number] => [
	(i === 0 ? 0.35 : 0.65) + 0.06 * Math.sin((2 * Math.PI * f) / N + i),
	0.62 + 0.04 * Math.cos((2 * Math.PI * f) / N + i),
];
const handsTrack = (extra: TrackHand[] = []) =>
	track(
		N,
		(f) => ({
			pose: null,
			hands: [
				hand(...wristAt(f, 0), 0.08, "Left"),
				hand(...wristAt(f, 1), 0.08, "Right"),
				...extra,
			],
			face: null,
		}),
		() => ({
			boxes: [person([0.15, 0.45, 0.9, 1.0])],
			surface_color: "#e8e6e1",
			wall_color: "#f2f2f2",
		}),
	);

const handKeys = (keys: readonly MotionKey[], side: "l" | "r") =>
	keys
		.filter((k) => k.set[`hand_${side}`])
		.map((k) => ({
			f: k.f,
			p: k.set[`hand_${side}`] as [number, number, number],
		}));

describe("track to hands", () => {
	test("a hand outside every person box is dropped; the two real hands become two tracks", () => {
		// a hand printed on a sheet at the top of the picture, far from the arms
		const t = handsTrack([hand(0.5, 0.2, 0.05)]);
		const hs = handTracks(t, PREVIZ_RULES.track);
		expect(hs).toHaveLength(2);
		for (const h of hs)
			for (const fr of h.frames) expect(fr?.wrist[1] ?? 1).toBeGreaterThan(0.5);
	});

	test("the metric hand size comes from the palm bones", () => {
		const hs = handTracks(handsTrack(), PREVIZ_RULES.track);
		// wrist to middle knuckle: 0.09 x 1.05 m over 0.08 x 1.05 picture widths
		expect(hs[0]?.frames[0]?.m_per_width).toBeCloseTo(0.09 / 0.08, 1);
	});
});

describe("moving scene of a hands cut", () => {
	const t = handsTrack();
	const s = previzMotionScene(shot(N), t, { fps: FPS, frames: N });
	const ch = s.characters[0];

	// 726cdd90e (#1588): a measured moving subject gives a nominally fixed camera drift; a frozen track keeps it fixed.
	test("camera movement survives static shot labels across track lengths", () => {
		for (const frames of [24, 31, N]) {
			for (const moving of [false, true]) {
				const rows = Array.from(
					{ length: frames },
					(_, i) => t.rows[moving ? i : 0] as TrackRow,
				);
				const observed = {
					...t,
					frames,
					rows,
					samples: t.samples.filter((row) => row.f < frames),
				};
				const scene = previzMotionScene(shot(frames), observed, {
					fps: FPS,
					frames,
				});
				const positions = new Set(
					scene.camera.keys.map((k) => JSON.stringify(k.position)),
				);
				// 079969829: all generated cuts that need a character select CozyClay's pinned rig.
				expect(scene.characters[0]?.model).toBe("x-bot-tpose");
				expect(positions.size > 1, JSON.stringify({ frames, moving })).toBe(
					moving,
				);
			}
		}
	});

	test("the person filming their hands acts them: a visible rig with both wrists keyed", () => {
		expect(s.schema).toBe(PREVIZ_SCENE_SCHEMA);
		expect(s.plan.kind).toBe("hands");
		expect(s.plan.hands).toBe(2);
		expect(ch?.hidden).toBeFalsy();
		expect(s.frames).toBe(N);
	});

	test("no hold: the wrist keys change all through the cut", () => {
		for (const side of ["l", "r"] as const) {
			const ks = handKeys(ch?.motion.keys ?? [], side);
			// a key every frame, the last on the last frame
			expect(ks.length).toBeGreaterThanOrEqual(N - 1);
			expect(ks.at(-1)?.f).toBe(N - 1);
			// neighbouring keys differ: nothing stands still for long
			let still = 0;
			let longest = 0;
			for (let i = 1; i < ks.length; i++) {
				const a = ks[i - 1]?.p as [number, number, number];
				const b = ks[i]?.p as [number, number, number];
				still =
					Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) < 1e-4
						? still + 1
						: 0;
				longest = Math.max(longest, still);
			}
			expect(longest).toBeLessThan(3);
		}
	});

	test("each wrist target lies on the camera ray of the measured wrist", () => {
		const k0 = s.camera.keys[0];
		if (!k0) throw new Error("no camera key");
		const cam = PinholeCamera.lookAt(
			k0.position,
			k0.look,
			s.camera.fov_deg,
			9 / 16,
		);
		// the picture's left hand is the person's left hand (they face where the camera looks)
		for (const [side, i] of [
			["l", 0],
			["r", 1],
		] as const)
			for (const k of handKeys(ch?.motion.keys ?? [], side).filter(
				(x) => x.f % 6 === 0,
			)) {
				const p = cam.project(k.p);
				const hsm = handTracks(t, PREVIZ_RULES.track);
				const want = hsm
					.map((h) => h.frames[k.f]?.wrist)
					.find((w) => w && Math.abs(w[0] - wristAt(k.f, i)[0]) < 0.03);
				expect(p).not.toBeNull();
				expect(want).toBeDefined();
				expect(Math.abs((p?.[0] ?? 9) - (want?.[0] ?? 0))).toBeLessThan(0.02);
				expect(Math.abs((p?.[1] ?? 9) - (want?.[1] ?? 0))).toBeLessThan(0.02);
			}
	});

	test("the checks ask for the wrists where the picture has them", () => {
		expect(s.checks.length).toBeGreaterThan(0);
		for (const c of s.checks)
			expect(["LeftHand", "RightHand"]).toContain(c.bone);
	});
});

describe("when MediaPipe finds no hand", () => {
	test("an arm the frame cuts off (a cropped person box) stands in for the hand and moves with the box", () => {
		const n = 30;
		const t = track(
			n,
			() => ({ pose: null, hands: [], face: null }),
			(f) => ({
				boxes: [person([0.55 - (0.15 * f) / n, 0.45, 1.0, 0.62])],
			}),
		);
		expect(handTracks(t, PREVIZ_RULES.track)).toEqual([]);
		const hs = boxHandTracks(t);
		expect(hs).toHaveLength(1);
		const first = hs[0]?.frames[0];
		const last = hs[0]?.frames[n - 1];
		// the fingertips at the box's inner (left) end, the wrist toward the right edge the arm comes in from
		expect(first?.index[0]).toBeCloseTo(0.58, 2);
		expect((first?.wrist[0] ?? 0) > (first?.index[0] ?? 1)).toBe(true);
		expect((last?.index[0] ?? 1) < (first?.index[0] ?? 0) - 0.1).toBe(true);
		const s = previzMotionScene(shot(n), t, { fps: FPS, frames: n });
		expect(s.plan.kind).toBe("hands");
		expect(s.plan.hands).toBe(1);
		const firstKey = s.characters[0]?.motion.keys[0]?.set;
		expect(Number(firstKey?.armw_l ?? 0) + Number(firstKey?.armw_r ?? 0)).toBe(
			1,
		);
	});
});

describe("cut kind", () => {
	// d061427e8 (#1588): noisy small shoulder detections cannot push the camera beyond its framing cap.
	test("wider measured shoulders never increase the camera's framing width", () => {
		for (const [size, cap] of [
			["wide", 1.55],
			["medium", 1.25],
			["close-up", 1.05],
		] as const) {
			for (const yaw of [-80, -30, 0, 45, 85]) {
				let previous: number = cap;
				for (const span of [0.01, 0.05, 0.12, 0.24, 0.5, 0.95]) {
					const width = personFrameWidth({
						shoulder_span: span,
						shot_size: size,
						shoulder_width_m: 0.34,
						yaw_deg: yaw,
						fallback_m: 1,
						range_m: [0.35, 3],
					});
					expect(width).toBeLessThanOrEqual(previous);
					expect(width).toBeGreaterThanOrEqual(0.35);
					previous = width;
				}
			}
		}
	});
	test("wide person framing caps a tiny detector span", () => {
		expect(
			personFrameWidth({
				shoulder_span: 0.03,
				person_box_width: 0.06,
				shot_size: "wide",
				shoulder_width_m: 0.34,
				yaw_deg: 0,
				fallback_m: 1,
				range_m: [0.35, 3],
			}),
		).toBe(1.55);
		expect(
			personFrameWidth({
				shoulder_span: 0.5,
				shot_size: "close-up",
				shoulder_width_m: 0.34,
				yaw_deg: 0,
				fallback_m: 1,
				range_m: [0.35, 3],
			}),
		).toBeCloseTo(0.68, 2);
	});

	test("known prop scale and colour are stable against detector outliers", () => {
		// d061427e8 (#1588): quantising an already stabilised prop is idempotent, with bounded dimensions.
		for (let i = 0; i < 256; i++) {
			const color =
				"#" +
				[i, (i * 3) % 256, 255 - i]
					.map((c) => c.toString(16).padStart(2, "0"))
					.join("");
			const quantized = canonicalPropColor(color);
			expect(canonicalPropColor(quantized)).toBe(quantized);
			const scale = canonicalPropScale([i / 80, (255 - i) / 80, 1]);
			expect(canonicalPropScale(scale)).toEqual(scale);
			expect(Math.min(...scale)).toBeGreaterThanOrEqual(0.9);
			expect(Math.max(...scale)).toBeLessThanOrEqual(1.1);
		}
		expect(canonicalPropScale([1.6, 0.6, 1])).toEqual([1.1, 0.9, 1]);
		expect(canonicalPropColor("#c04040")).toBe("#c04040");
		expect(canonicalPropColor("#c94447")).toBe("#c04040");
	});

	test("a whole body the pose sees upright inside a person box is a person, however small the box", () => {
		const pose = Array.from({ length: 33 }, () => [0.3, 0.5, 0, 0.99]);
		pose[0] = [0.3, 0.42, 0, 0.99];
		pose[11] = [0.34, 0.47, 0, 0.99];
		pose[12] = [0.24, 0.48, 0, 0.99];
		pose[23] = [0.32, 0.64, 0, 0.99];
		pose[24] = [0.26, 0.65, 0, 0.99];
		const body = track(
			20,
			() => ({ pose: { img: pose, world: pose }, hands: [], face: null }),
			() => ({ boxes: [person([0.0, 0.33, 0.55, 0.73])] }),
		);
		expect(previzCutKind(body, [])).toBe("person");
		// a squat pose made up over arms on a desk (wider than its torso is long) is not one
		const squat = pose.map((p) => [...p]);
		squat[11] = [0.6, 0.47, 0, 0.99];
		squat[12] = [0.1, 0.48, 0, 0.99];
		const arms = track(
			20,
			() => ({ pose: { img: squat, world: squat }, hands: [], face: null }),
			() => ({ boxes: [person([0.0, 0.33, 0.7, 0.73])] }),
		);
		expect(previzCutKind(arms, [])).toBe("objects");
	});
});

describe("objects", () => {
	const interactionHand = (n: number): HandTrack => {
		const frame: HandFrame = {
			wrist: [0.45, 0.55],
			knuckle: [0.5, 0.5],
			index: [0.5, 0.48],
			thumb: [0.53, 0.51],
			center: [0.5, 0.52],
			box: [0.4, 0.4, 0.6, 0.7],
			grip: 0.5,
			point: 0,
			m_per_width: 0,
		};
		return {
			frames: Array.from({ length: n }, () => frame),
			share: 1,
			label: "test",
		};
	};

	const interactionObject = (
		kind: ObjectTrack["kind"],
		n: number,
	): ObjectTrack => ({
		kind,
		label: kind,
		conf: 1,
		color: null,
		boxes: Array.from(
			{ length: n },
			(_, f) =>
				[
					0.45,
					0.65 - (0.15 * f) / Math.max(1, n - 1),
					0.55,
					0.75 - (0.15 * f) / Math.max(1, n - 1),
				] as [number, number, number, number],
		),
		share: 1,
		travel: 0.15,
	});

	// d061427e8 (#1588): changing how many frames sample the same gesture preserves its observed action.
	test("a measured lift counts as a pour for drinking vessels only when a hand overlaps the motion", () => {
		for (const n of [3, 6, 12, 30]) {
			for (const kind of ["jar", "cup", "bottle", "mug", "tumbler"] as const) {
				const obj = interactionObject(kind, n);
				expect(inferInteraction([obj], [interactionHand(n)])[0]?.action).toBe(
					"pour",
				);
				expect(inferInteraction([obj], [])).toEqual([null]);
			}
		}
	});
	test("records a measured pour interaction with deterministic evidence", () => {
		const result = inferInteraction(
			[interactionObject("jar", 12)],
			[interactionHand(12)],
		)[0];
		expect(result).toMatchObject({ action: "pour", hand: "l" });
		expect(result?.evidence).toContain("vertical_range=0.15");
	});

	test("a cup that slides across the desk is keyed along its track", () => {
		const n = 30;
		const cupBox = (f: number): [number, number, number, number] => {
			const x = 0.3 + (0.3 * f) / n;
			return [x, 0.5, x + 0.12, 0.58];
		};
		const t = track(
			n,
			() => ({ pose: null, hands: [], face: null }),
			(f) => ({
				boxes: [
					{ label: "cup", conf: 0.9, box: cupBox(f), color: "#c04040" },
					{
						label: "dining table",
						conf: 0.8,
						box: [0, 0.35, 1, 1],
						color: null,
					},
				],
				surface_color: "#d9d4cc",
				wall_color: "#efefef",
			}),
		);
		const objs = objectTracks(t, PREVIZ_RULES.track);
		expect(objs.map((o) => o.kind)).toContain("cup");
		const s = previzMotionScene(shot(n), t, { fps: FPS, frames: n });
		expect(s.plan.kind).toBe("objects");
		const cup = s.props.find((p) => p.kind === "cup");
		expect(cup).toBeDefined();
		const keys = Object.values(s.characters[0]?.motion.object_keys ?? {})[0] as
			| { f: number; pos: number[] }[]
			| undefined;
		expect(keys?.length ?? 0).toBeGreaterThan(5);
		const xs = (keys ?? []).map((k) => k.pos[0] as number);
		expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(0.05);
	});
});

describe("the stage of a batch", () => {
	// 1fdf486ca (#1468): synthetic wrist and flat prop positions reproject to the measured picture at each location.
	test("the scene puts two wrists and a flat keyboard on their observed rays across the desk", () => {
		for (const x of [0.35, 0.45, 0.56]) {
			for (const y of [0.57, 0.65, 0.73]) {
				const n = 12;
				const t = track(
					n,
					() => ({
						pose: null,
						face: null,
						hands: [
							hand(x - 0.12, y, 0.06, "Left"),
							hand(x + 0.12, y, 0.06, "Right"),
						],
					}),
					() => ({
						boxes: [
							person([0.15, 0.45, 0.9, 1]),
							{
								label: "keyboard",
								conf: 0.95,
								box: [x - 0.13, y + 0.06, x + 0.13, y + 0.14],
								color: null,
							},
						],
					}),
				);
				const s = previzMotionScene(shot(n), t, { fps: FPS, frames: n });
				const k = s.camera.keys[0],
					character = s.characters[0];
				if (!k || !character) throw new Error("missing camera or character");
				const cam = PinholeCamera.lookAt(
					k.position,
					k.look,
					s.camera.fov_deg,
					9 / 16,
				);
				for (const [side, wantX] of [
					["l", x - 0.12],
					["r", x + 0.12],
				] as const) {
					const wrists = handKeys(character.motion.keys, side);
					expect(wrists.length).toBeGreaterThan(0);
					for (const wrist of wrists) {
						const projected = cam.project(wrist.p);
						expect(projected).not.toBeNull();
						expect(Math.abs((projected?.[0] ?? 2) - wantX)).toBeLessThan(0.02);
						expect(Math.abs((projected?.[1] ?? 2) - y)).toBeLessThan(0.02);
					}
				}
				const keyboard = s.props.find((p) => p.kind === "keyboard");
				if (!keyboard) throw new Error("missing measured keyboard");
				const screen = cam.project(keyboard.position);
				expect(screen).not.toBeNull();
				expect(Math.abs((screen?.[0] ?? 2) - x)).toBeLessThan(0.02);
				expect(Math.abs((screen?.[1] ?? 2) - (y + 0.1))).toBeLessThan(0.02);
			}
		}
	});
	test("one moving scene per shot, a valid 3D stage outline", () => {
		const a = shot(N, "shot_001", 0);
		const b = shot(N, "shot_002", a.end_us);
		const stage = previzMotionStage(
			[a, b],
			new Map([
				["shot_001", handsTrack()],
				["shot_002", { ...handsTrack(), id: "shot_002" }],
			]),
			{ fps: FPS },
		);
		expect(stage3dOutline(stage)).toMatchObject({ w: 1080, h: 1920, fps: FPS });
		expect(stage.cuts.map((c) => [c.id, c.frames])).toEqual([
			["shot_001", N],
			["shot_002", N],
		]);
	});

	test("a shot without its track, or with a track of another length, is an error, not a still scene", () => {
		const a = shot(N);
		expect(() => previzMotionStage([a], new Map(), { fps: FPS })).toThrow(
			/no track of shot_001/,
		);
		const short = { ...handsTrack(), rows: handsTrack().rows.slice(0, N - 3) };
		expect(() =>
			previzMotionStage([a], new Map([["shot_001", short]]), { fps: FPS }),
		).toThrow(/frames/);
	});
});

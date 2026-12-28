import { expect, test } from "bun:test";
import { audioDocument, sine } from "../test/fixtures/audio-document.ts";
import {
	AudioMixer,
	type AudioPlanSource,
	type MixOptions,
	mixBlock,
	type PcmBuffer,
	type PcmLookup,
	TruePeakLimiter,
} from "./audio.ts";
import { Planner } from "./planner.ts";

/** Test-only copy of AudioMixer's original growing-queue algorithm (pre-optimization). */
class GrowingQueueReference {
	readonly sample_rate: number;
	readonly channels: number;
	private readonly block: number;
	private limiter!: TruePeakLimiter;
	private inPos = 0;
	private queue: Float32Array[] = [];
	private queueStart = 0;

	constructor(
		private readonly plans: AudioPlanSource,
		private readonly pcm: PcmLookup,
		private readonly options: MixOptions = {},
	) {
		this.sample_rate = options.sample_rate ?? 48_000;
		this.channels = options.channels ?? 2;
		this.block = options.block ?? 512;
		this.seek(0);
	}

	seek(s: number): void {
		this.limiter = new TruePeakLimiter(
			this.channels,
			this.sample_rate,
			this.options,
		);
		this.inPos = s;
		this.queue = Array.from(
			{ length: this.channels },
			() => new Float32Array(0),
		);
		this.queueStart = s;
		const prime = this.take(this.limiter.delay);
		const sink = Array.from(
			{ length: this.channels },
			() => new Float32Array(this.limiter.delay),
		);
		this.limiter.process(prime, sink, 0, this.limiter.delay);
	}

	private take(n: number): Float32Array[] {
		while ((this.queue[0]?.length ?? 0) < n) {
			const plan = this.plans.audioBlock(
				this.inPos,
				this.block,
				this.sample_rate,
			);
			const mixed = mixBlock(plan, this.pcm, this.channels);
			this.queue = this.queue.map((q, c) => {
				const next = new Float32Array(q.length + this.block);
				next.set(q);
				next.set(mixed[c] as Float32Array, q.length);
				return next;
			});
			this.inPos += this.block;
		}
		const out = this.queue.map((q) => q.slice(0, n));
		this.queue = this.queue.map((q) => q.slice(n));
		this.queueStart += n;
		return out;
	}

	read(length: number): Float32Array[] {
		const input = this.take(length);
		const out = Array.from(
			{ length: this.channels },
			() => new Float32Array(length),
		);
		this.limiter.process(input, out, 0, length);
		return out;
	}
}

function setup() {
	const ids = ["a", "b", "c"];
	const doc = audioDocument(
		ids.map((id, i) => ({
			id,
			at_us: i * 37_000,
			duration_us: 1_700_000,
			props: {
				volume: 0.3 + i * 0.1,
				fade_in_us: 80_000,
				fade_out_us: 120_000,
			},
		})),
	);
	const planner = new Planner(doc);
	const sources = new Map<string, PcmBuffer>(
		ids.map((id, i) => [id, sine(3, 330 + i * 110, 0.4, i * 0.17)]),
	);
	const pcm: PcmLookup = (id) => sources.get(id.replace(/-pcm$/, ""));
	return { planner, pcm };
}

function expectChannelsEqual(
	a: readonly Float32Array[],
	b: readonly Float32Array[],
) {
	expect(a.length).toBe(b.length);
	for (let c = 0; c < a.length; c++) expect(a[c]).toEqual(b[c]);
}

test("block-list queue matches the original growing queue across partial reads and seeks", () => {
	const { planner, pcm } = setup();
	for (const options of [
		{ sample_rate: 48_000, channels: 2 },
		{ sample_rate: 48_000, channels: 1, block: 37, window: 31 },
	] satisfies MixOptions[]) {
		const actual = new AudioMixer(planner, pcm, options);
		const reference = new GrowingQueueReference(planner, pcm, options);
		for (const length of [0, 1, 68, 2, 443, 512, 4096, 17, 53, 1025])
			expectChannelsEqual(actual.read(length), reference.read(length));
		for (const seek of [0, 137, 50_003]) {
			actual.seek(seek);
			reference.seek(seek);
			for (const length of [1, 69, 512, 4096, 11])
				expectChannelsEqual(actual.read(length), reference.read(length));
		}
	}
});

test("short and empty plans retain the original zero-padding behavior", () => {
	const shortPlans = (): AudioPlanSource => ({
		audioBlock: (start, _length, sample_rate) => ({
			sample_rate,
			start,
			length: start === 0 ? 0 : 3,
			voices: [],
		}),
	});
	const options = { channels: 1, block: 37, window: 31 };
	const actual = new AudioMixer(shortPlans(), () => undefined, options);
	const reference = new GrowingQueueReference(
		shortPlans(),
		() => undefined,
		options,
	);
	expectChannelsEqual(actual.read(1_000), reference.read(1_000));
	expect(actual.read(128)[0]).toEqual(new Float32Array(128));
});

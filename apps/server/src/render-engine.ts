import { Buffer } from "node:buffer";
import { unlinkSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import type { SolidRasterPlan } from "@fishcut/core/compositor";

export interface RenderFrameKey {
	readonly document_revision: string;
	readonly plan_hash: string;
	readonly frame: number;
	readonly source_fingerprint: string;
	readonly font_fingerprint: string;
	readonly lut_fingerprint: string;
	readonly clip_fingerprint: string;
	readonly effect_fingerprint: string;
	readonly keyframe_fingerprint: string;
	readonly global_settings_fingerprint: string;
	readonly coverage_fingerprint: string;
	readonly draw_width: number;
	readonly draw_height: number;
	readonly fps: string;
	readonly color_mode: string;
	readonly alpha_mode: string;
	readonly renderer_version: string;
	readonly backend: string;
}

export interface RenderWorkerStats {
	readonly hits: number;
	readonly misses: number;
	readonly puts: number;
	readonly evictions: number;
	readonly bytes: number;
	readonly entries: number;
	readonly in_flight: number;
}

export interface RenderWorkerResponse {
	readonly version: number;
	readonly request_id: number;
	readonly ok: boolean;
	readonly status: string;
	readonly cache_hit: boolean;
	readonly document_revision?: string;
	readonly plan_hash?: string;
	readonly renderer_version?: string;
	readonly stats: RenderWorkerStats;
	readonly error?: string;
	readonly payload?: Uint8Array;
	readonly payload_lengths?: readonly number[];
	readonly payload_path?: string;
	readonly video_reader?: {
		readonly sessions_created: number;
		readonly sessions_reused: number;
		readonly frames_decoded: number;
		readonly frames_skipped: number;
		readonly seeks: number;
	};
}

export interface RenderWorkerTelemetry {
	readonly enabled: boolean;
	readonly started: boolean;
	readonly requests: number;
	readonly hits: number;
	readonly misses: number;
	readonly last_error?: string;
}

interface WorkerProcess {
	readonly stdin: { write(data: Uint8Array): unknown; end?(): unknown };
	readonly stdout: AsyncIterable<Uint8Array>;
	readonly exited: Promise<number>;
	kill(signal?: string): void;
}

type WorkerSpawner = (command: readonly string[]) => WorkerProcess;

const PROTOCOL_VERSION = 1;
const MAX_HEADER_BYTES = 1 << 20;
const MAX_PAYLOAD_BYTES = 256 << 20;

function defaultSpawner(command: readonly string[]): WorkerProcess {
	return Bun.spawn([...command], {
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
	}) as unknown as WorkerProcess;
}

export function renderWorkerCommand(
	env: NodeJS.ProcessEnv = process.env,
): readonly string[] | undefined {
	const path = env.FISHCUT_RENDER_WORKER?.trim();
	return path ? [path] : undefined;
}

export function validateRenderFrameKey(key: RenderFrameKey): void {
	for (const [name, value] of Object.entries(key)) {
		if (typeof value === "string" && !value.trim())
			throw new Error(`render key ${name} is empty`);
	}
	if (!Number.isInteger(key.frame) || key.frame < 0)
		throw new Error("render key frame must be a non-negative integer");
	if (key.draw_width <= 0 || key.draw_height <= 0)
		throw new Error("render key draw size must be positive");
}

function encodeMessage(
	header: object,
	payload: Uint8Array<ArrayBufferLike>,
): Uint8Array<ArrayBuffer> {
	const json = Buffer.from(JSON.stringify(header));
	if (json.length === 0 || json.length > MAX_HEADER_BYTES)
		throw new Error("render worker header is too large");
	if (payload.length > MAX_PAYLOAD_BYTES)
		throw new Error("render worker payload is too large");
	const frame = Buffer.allocUnsafe(12 + json.length + payload.length);
	frame.writeUInt32BE(json.length, 0);
	frame.writeBigUInt64BE(BigInt(payload.length), 4);
	json.copy(frame, 12);
	Buffer.from(payload).copy(frame, 12 + json.length);
	return frame;
}

function decodeHeader(bytes: Uint8Array): RenderWorkerResponse {
	return JSON.parse(
		Buffer.from(bytes).toString("utf8"),
	) as RenderWorkerResponse;
}

/** One daemon-owned Rust process. The worker is optional until the native binary is packaged. */
export class RustRenderWorker {
	readonly #process: WorkerProcess;
	readonly #pending = new Map<
		number,
		{
			resolve: (value: RenderWorkerResponse) => void;
			reject: (error: unknown) => void;
		}
	>();
	readonly #telemetry = {
		started: true,
		requests: 0,
		hits: 0,
		misses: 0,
		last_error: undefined as string | undefined,
	};
	#nextRequestId = 1;
	#stopped = false;
	#readLoop: Promise<void>;

	constructor(
		command: readonly string[],
		spawn: WorkerSpawner = defaultSpawner,
	) {
		if (command.length === 0) throw new Error("render worker command is empty");
		this.#process = spawn(command);
		this.#readLoop = this.#readResponses();
		void this.#process.exited.then((code) => {
			if (!this.#stopped && code !== 0)
				this.#fail(new Error(`render worker exited ${code}`));
		});
	}

	telemetry(): RenderWorkerTelemetry {
		return { enabled: true, ...this.#telemetry };
	}

	async reserve(key: RenderFrameKey): Promise<RenderWorkerResponse> {
		return this.#request("reserve", key);
	}

	async publish(
		key: RenderFrameKey,
		payload: Uint8Array<ArrayBufferLike>,
	): Promise<RenderWorkerResponse> {
		return this.#request("publish", key, payload);
	}

	async cancel(key: RenderFrameKey): Promise<RenderWorkerResponse> {
		return this.#request("cancel", key);
	}

	async renderSolid(plan: SolidRasterPlan): Promise<RenderWorkerResponse> {
		return this.#requestRaster("render_solid", plan);
	}

	async renderSolidFile(
		plan: SolidRasterPlan,
		outputPath: string,
	): Promise<RenderWorkerResponse> {
		return this.#requestRaster("render_solid_file", plan, outputPath);
	}

	async renderSolidBatch(
		plans: readonly SolidRasterPlan[],
	): Promise<RenderWorkerResponse> {
		return this.#requestRaster("render_solid_batch", plans);
	}
	async stop(): Promise<void> {
		if (this.#stopped) return;
		this.#stopped = true;
		try {
			this.#process.stdin.end?.();
		} catch {
			// The worker may already have closed its pipe.
		}
		this.#process.kill("SIGTERM");
		await Promise.race([
			this.#process.exited,
			new Promise<void>((resolve) => setTimeout(resolve, 3_000)),
		]);
		this.#fail(new Error("render worker stopped"));
		await this.#readLoop.catch(() => {});
	}

	async #request(
		op: string,
		key: RenderFrameKey,
		payload: Uint8Array<ArrayBufferLike> = new Uint8Array(),
	): Promise<RenderWorkerResponse> {
		return this.#send(op, key, payload);
	}

	async #requestRaster(
		op: "render_solid" | "render_solid_batch" | "render_solid_file",
		plan: SolidRasterPlan | readonly SolidRasterPlan[],
		outputPath?: string,
	): Promise<RenderWorkerResponse> {
		return this.#send(
			op,
			undefined,
			new Uint8Array(),
			["render_solid", "render_solid_file"].includes(op)
				? (plan as SolidRasterPlan)
				: undefined,
			op === "render_solid_batch"
				? (plan as readonly SolidRasterPlan[])
				: undefined,
			outputPath,
		);
	}

	async #send(
		op: string,
		key: RenderFrameKey | undefined,
		payload: Uint8Array<ArrayBufferLike>,
		raster_plan?: SolidRasterPlan,
		raster_plans?: readonly SolidRasterPlan[],
		outputPath?: string,
	): Promise<RenderWorkerResponse> {
		if (this.#stopped) throw new Error("render worker is stopped");
		if (key) validateRenderFrameKey(key);
		const request_id = this.#nextRequestId++;
		const response = new Promise<RenderWorkerResponse>((resolve, reject) =>
			this.#pending.set(request_id, { resolve, reject }),
		);
		this.#telemetry.requests++;
		try {
			this.#process.stdin.write(
				encodeMessage(
					{
						version: PROTOCOL_VERSION,
						request_id,
						op,
						key: key ?? null,
						...(raster_plan ? { raster_plan } : {}),
						...(raster_plans ? { raster_plans } : {}),
						...(outputPath ? { raster_output_path: outputPath } : {}),
					},
					payload,
				),
			);
		} catch (error) {
			this.#pending.delete(request_id);
			throw error;
		}
		const result = await response;
		if (result.cache_hit) this.#telemetry.hits++;
		else if (result.status === "leader" || result.status === "follower")
			this.#telemetry.misses++;
		return result;
	}

	async #readResponses(): Promise<void> {
		let buffer = Buffer.alloc(0);
		try {
			for await (const chunk of this.#process.stdout) {
				buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
				while (buffer.length >= 12) {
					const headerLength = buffer.readUInt32BE(0);
					const payloadLength = Number(buffer.readBigUInt64BE(4));
					if (
						headerLength > MAX_HEADER_BYTES ||
						payloadLength > MAX_PAYLOAD_BYTES
					)
						throw new Error("render worker response is too large");
					const length = 12 + headerLength + payloadLength;
					if (buffer.length < length) break;
					const header = decodeHeader(buffer.subarray(12, 12 + headerLength));
					const payload = buffer.subarray(12 + headerLength, length);
					buffer = buffer.subarray(length);
					const response = {
						...header,
						payload: new Uint8Array(payload),
					};
					const pending = this.#pending.get(response.request_id);
					if (!pending) continue;
					this.#pending.delete(response.request_id);
					if (response.ok) pending.resolve(response);
					else pending.reject(new Error(response.error ?? response.status));
				}
			}
		} catch (error) {
			this.#fail(error);
		}
	}

	#fail(error: unknown): void {
		const reason = error instanceof Error ? error : new Error(String(error));
		this.#telemetry.last_error = reason.message;
		for (const pending of this.#pending.values()) pending.reject(reason);
		this.#pending.clear();
	}
}

/**
 * Bridges the daemon-owned stdin worker to export/page clients over one Unix
 * socket. This keeps one Rust process per daemon while allowing render jobs to
 * reuse the same cache without inheriting the worker's stdin stream.
 */
export class RenderWorkerSocketBridge {
	readonly socketPath: string;
	readonly #server;
	readonly #ready: Promise<void>;
	#queue = Promise.resolve();

	constructor(
		private readonly worker: RustRenderWorker,
		socketPath: string,
	) {
		this.socketPath = socketPath;
		try {
			unlinkSync(socketPath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		this.#server = createServer((socket) => this.#handle(socket));
		this.#ready = new Promise<void>((resolve, reject) => {
			this.#server.once("error", reject);
			this.#server.listen(socketPath, resolve);
		});
	}

	async ready(): Promise<void> {
		await this.#ready;
	}

	async stop(): Promise<void> {
		await this.#ready.catch(() => {});
		await new Promise<void>((resolve) => this.#server.close(() => resolve()));
		try {
			unlinkSync(this.socketPath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}

	#handle(socket: Socket): void {
		let buffer = Buffer.alloc(0);
		socket.on("data", (chunk) => {
			buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
			while (buffer.length >= 12) {
				const headerLength = buffer.readUInt32BE(0);
				const payloadLength = Number(buffer.readBigUInt64BE(4));
				if (
					headerLength > MAX_HEADER_BYTES ||
					payloadLength > MAX_PAYLOAD_BYTES
				) {
					socket.destroy(new Error("render worker request is too large"));
					return;
				}
				const length = 12 + headerLength + payloadLength;
				if (buffer.length < length) return;
				const request = JSON.parse(
					buffer.subarray(12, 12 + headerLength).toString("utf8"),
				) as {
					version: number;
					request_id: number;
					op:
						| "reserve"
						| "publish"
						| "cancel"
						| "render_solid"
						| "render_solid_batch"
						| "render_solid_file";
					key: RenderFrameKey | null;
					raster_plan?: SolidRasterPlan;
					raster_plans?: readonly SolidRasterPlan[];
					raster_output_path?: string;
				};
				const payload = new Uint8Array(
					buffer.subarray(12 + headerLength, length),
				);
				buffer = buffer.subarray(length);
				this.#queue = this.#queue
					.then(() => this.#dispatch(socket, request, payload))
					.catch(() => {
						socket.destroy();
					});
			}
		});
	}

	async #dispatch(
		socket: Socket,
		request: {
			version: number;
			request_id: number;
			op:
				| "reserve"
				| "publish"
				| "cancel"
				| "render_solid"
				| "render_solid_batch"
				| "render_solid_file";
			key: RenderFrameKey | null;
			raster_plan?: SolidRasterPlan;
			raster_plans?: readonly SolidRasterPlan[];
			raster_output_path?: string;
		},
		payload: Uint8Array,
	): Promise<void> {
		if (request.version !== PROTOCOL_VERSION)
			throw new Error(`unsupported render worker version ${request.version}`);
		const response =
			request.op === "reserve"
				? await this.worker.reserve(request.key as RenderFrameKey)
				: request.op === "publish"
					? await this.worker.publish(request.key as RenderFrameKey, payload)
					: request.op === "cancel"
						? await this.worker.cancel(request.key as RenderFrameKey)
						: request.op === "render_solid_batch"
							? await this.worker.renderSolidBatch(request.raster_plans ?? [])
							: request.op === "render_solid_file"
								? await this.worker.renderSolidFile(
										request.raster_plan ?? {
											width: 0,
											height: 0,
											background: [0, 0, 0, 0],
											ops: [],
										},
										request.raster_output_path ?? "",
									)
								: await this.worker.renderSolid(
										request.raster_plan ?? {
											width: 0,
											height: 0,
											background: [0, 0, 0, 0],
											ops: [],
										},
									);
		const responsePayload = response.payload ?? new Uint8Array();
		const { payload: _payload, ...header } = response;
		socket.write(
			encodeMessage(
				{ ...header, request_id: request.request_id },
				responsePayload,
			),
		);
	}
}

// Electron main process of the renderer (started by render.ts in a job's worker process):
//   electron --user-data-dir=<tmp> main.cjs <job.json>
// Opens one hidden window on the bundled page, hands it the job, and pipes the RGBA frames it sends into ffmpeg
// (the export settings' codec, size and container, BT.709 tagged, with the encoded audio copied in; or FFV1 for a
// lossless capture). The frames are `encoder.width` x `encoder.height`: the document size, or the output size when
// that is larger (render.ts `drawSize`, #2207). stdout carries
// NDJSON lines `{"fc":"progress"|"result"|"error", ...}`; everything else Chromium prints goes to stderr.
// When stdin closes (the worker died or cancelled), ffmpeg is killed and the app exits.
const { app, BrowserWindow, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { writeFrame } = require("./write-frame.cjs");

app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("force-device-scale-factor", "1");

const job = JSON.parse(
	fs.readFileSync(process.argv[process.argv.length - 1], "utf8"),
);
const enc = job.encoder;
let ffmpeg = null;
let ffmpegDone = null;
let ffmpegErr = "";
let renderCacheSocket;
let renderCacheConnecting;
let renderCacheBuffer = Buffer.alloc(0);
let renderCacheRequestId = 1;
const renderCachePending = new Map();
const nativeFileHandoffs = new Set();
const nativeFileHandoffRoots = new Set();

function discardNativeHandoffRoot(root) {
	nativeFileHandoffRoots.delete(root);
	fs.rmSync(root, { force: true, recursive: true });
}

function discardNativeHandoffs() {
	for (const root of nativeFileHandoffRoots)
		fs.rmSync(root, { force: true, recursive: true });
	nativeFileHandoffRoots.clear();
}

process.on("exit", discardNativeHandoffs);

function say(line) {
	process.stdout.write(`${JSON.stringify({ fc: line.event, ...line })}\n`);
}

/** A failure as one readable line (the page sends plain Errors; anything else still never reads "[object Object]"). */
function describe(e) {
	if (e && typeof e.message === "string" && e.message) return e.message;
	if (typeof e === "string" && e) return e;
	try {
		const text = JSON.stringify(e);
		if (text && text !== "{}") return text;
	} catch {
		// a cycle: the fixed text below
	}
	return "the renderer page failed without a message";
}

/** What ffmpeg said, short enough for an error. */
const encoderSaid = () =>
	ffmpegErr.trim().split("\n").slice(-5).join(" | ").slice(-1000);

function renderCacheKey() {
	return job.page.render_cache?.socket;
}

function onRenderCacheData(chunk) {
	renderCacheBuffer = Buffer.concat([renderCacheBuffer, chunk]);
	while (renderCacheBuffer.length >= 12) {
		const headerLength = renderCacheBuffer.readUInt32BE(0);
		const payloadLength = Number(renderCacheBuffer.readBigUInt64BE(4));
		if (headerLength > 1 << 20 || payloadLength > 256 << 20) {
			const error = new Error("render cache response is too large");
			for (const pending of renderCachePending.values()) pending.reject(error);
			renderCachePending.clear();
			renderCacheSocket?.destroy(error);
			return;
		}
		const total = 12 + headerLength + payloadLength;
		if (renderCacheBuffer.length < total) return;
		const header = JSON.parse(
			renderCacheBuffer.subarray(12, 12 + headerLength).toString("utf8"),
		);
		const payload = renderCacheBuffer.subarray(12 + headerLength, total);
		renderCacheBuffer = renderCacheBuffer.subarray(total);
		const pending = renderCachePending.get(header.request_id);
		if (!pending) continue;
		renderCachePending.delete(header.request_id);
		pending.resolve({ header, payload });
	}
}

function connectRenderCache() {
	const socketPath = renderCacheKey();
	if (!socketPath) return Promise.reject(new Error("render cache is disabled"));
	if (renderCacheSocket && !renderCacheSocket.destroyed)
		return Promise.resolve(renderCacheSocket);
	if (renderCacheConnecting) return renderCacheConnecting;
	renderCacheConnecting = new Promise((resolve, reject) => {
		const socket = net.createConnection(socketPath);
		const fail = (error) => {
			renderCacheConnecting = undefined;
			socket.destroy();
			reject(error);
		};
		socket.once("connect", () => {
			renderCacheConnecting = undefined;
			renderCacheSocket = socket;
			socket.on("data", onRenderCacheData);
			socket.on("error", (error) => {
				for (const pending of renderCachePending.values())
					pending.reject(error);
				renderCachePending.clear();
			});
			socket.on("close", () => {
				renderCacheSocket = undefined;
			});
			resolve(socket);
		});
		socket.once("error", fail);
	});
	return renderCacheConnecting;
}

async function renderCacheRequest(
	op,
	key,
	payload = Buffer.alloc(0),
	rasterPlan,
	rasterOutputPath,
) {
	try {
		const socket = await connectRenderCache();
		const request_id = renderCacheRequestId++;
		const header = Buffer.from(
			JSON.stringify({
				version: 1,
				request_id,
				op,
				key: key ?? null,
				...(rasterPlan ? { raster_plan: rasterPlan } : {}),
				...(rasterOutputPath ? { raster_output_path: rasterOutputPath } : {}),
			}),
		);
		const frame = Buffer.alloc(12 + header.length + payload.length);
		frame.writeUInt32BE(header.length, 0);
		frame.writeBigUInt64BE(BigInt(payload.length), 4);
		header.copy(frame, 12);
		payload.copy(frame, 12 + header.length);
		const response = new Promise((resolve, reject) =>
			renderCachePending.set(request_id, { resolve, reject }),
		);
		socket.write(frame);
		return await Promise.race([
			response,
			new Promise((resolve) =>
				setTimeout(
					() => resolve(undefined),
					["render_solid", "render_solid_file"].includes(op) ? 10_000 : 1_000,
				),
			),
		]);
	} catch {
		return undefined;
	}
}

/** A failure of one step, in the parts the job record keeps. */
function failed(step, message, details = {}) {
	return Object.assign(new Error(message), {
		failure: {
			code: "render_failed",
			message,
			retryable: false,
			details: { step, ...details },
		},
	});
}

/** The parts the page kept of its last failure (page.ts), or undefined when it is gone or failed before it ran. */
async function pageFailure(win) {
	try {
		return (
			(await win.webContents.executeJavaScript(
				"window.fishcutFailure ?? null",
			)) ?? undefined
		);
	} catch {
		// the page is gone: the error that stopped it is the one to report
		return undefined;
	}
}

function encoderArgs() {
	const input = [
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-f",
		"rawvideo",
		"-pix_fmt",
		"rgba",
		"-s",
		`${enc.width}x${enc.height}`,
		"-r",
		`${enc.fps.num}/${enc.fps.den}`,
		"-i",
		"-",
	];
	if (enc.kind === "lossless")
		return [
			...input,
			"-c:v",
			"ffv1",
			"-pix_fmt",
			"gbrp",
			"-f",
			"matroska",
			enc.out,
		];
	const v = enc.video;
	const scaled = v.width !== enc.width || v.height !== enc.height;
	const rate =
		v.kbps !== undefined
			? [
					"-b:v",
					`${v.kbps}k`,
					"-maxrate",
					`${Math.round(v.kbps * 1.5)}k`,
					"-bufsize",
					`${v.kbps * 2}k`,
				]
			: v.crf !== undefined
				? ["-crf", String(v.crf)]
				: [];
	// x264 and x265 take a speed preset; ProRes does not
	const preset = /^libx26[45]$/.test(v.encoder)
		? ["-preset", enc.preset ?? "medium"]
		: [];
	const pixFmt = v.args[v.args.indexOf("-pix_fmt") + 1] ?? "yuv420p";
	// An alpha codec (HEVC 알파) takes the RGBA frames as BGRA and converts to YUV itself (VideoToolbox), so the
	// filter only scales and reorders; the colour flags below still tag the file BT.709.
	const filter = v.alpha
		? `${scaled ? `scale=${v.width}:${v.height}:flags=lanczos,` : ""}format=${pixFmt}`
		: // An export larger than the document is drawn at its own size, so nothing is scaled here. A smaller one is
			// drawn at the document size and scaled down here (lanczos). The rawvideo input carries no colour tags;
			// setparams tags the frames (the encoder flags alone leave primaries and transfer unknown on this ffmpeg).
			`${scaled ? `scale=${v.width}:${v.height}:flags=lanczos,` : ""}scale=out_color_matrix=bt709:out_range=tv,format=${pixFmt},setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv`;
	return [
		...input,
		...(enc.audio ? ["-i", enc.audio] : []),
		"-map",
		"0:v",
		...(enc.audio ? ["-map", "1:a", "-c:a", "copy"] : []),
		"-vf",
		filter,
		"-c:v",
		v.encoder,
		...v.args,
		...preset,
		...rate,
		"-colorspace",
		"bt709",
		"-color_primaries",
		"bt709",
		"-color_trc",
		"bt709",
		"-color_range",
		"tv",
		// A constant tag naming the maker, no time in it: the CapCut Proof refuses a golden that says Fishcut made it
		// (scripts/capcut-proof/testset/golden-manifest.py `provenance`).
		"-metadata",
		"comment=Fishcut export",
		"-movflags",
		"+faststart",
		"-f",
		v.container,
		enc.out,
	];
}

function startEncoder() {
	// the pinned ffmpeg the daemon names in the job (render.ts, packages/core/ffmpeg); never one on PATH
	if (!enc.ffmpeg) throw new Error("the export job names no ffmpeg");
	ffmpeg = spawn(enc.ffmpeg, encoderArgs(), {
		stdio: ["pipe", "ignore", "pipe"],
	});
	ffmpeg.stderr.on("data", (d) => {
		ffmpegErr = (ffmpegErr + d).slice(-4000);
	});
	ffmpeg.stdin.on("error", () => {});
	ffmpegDone = new Promise((resolve, reject) => {
		ffmpeg.on("error", (e) =>
			reject(
				failed(
					"encode",
					`ffmpeg could not be started (${e.code ?? e.message})`,
				),
			),
		);
		ffmpeg.on("close", (code, signal) =>
			code === 0
				? resolve()
				: reject(
						failed(
							"encode",
							`ffmpeg ${signal ? `was stopped by ${signal}` : `exited ${code}`}: ${encoderSaid() || "it wrote no reason"}`,
							{
								encoder: enc.video?.encoder ?? enc.kind,
								exit_code: code,
								signal,
								stderr: encoderSaid(),
							},
						),
					),
		);
	});
	// a page that fails first is reported instead; this one must not end the app unhandled
	ffmpegDone.catch(() => {});
}

function abort(code) {
	if (ffmpeg && ffmpeg.exitCode === null) ffmpeg.kill("SIGKILL");
	app.exit(code);
}

// Cancel: the daemon sends SIGTERM to the job's whole process group, so ffmpeg gets it too. Measured on Electron 45
// (#947 row 55): the SIGTERM handler below does not run; Chromium handles the signal itself and quits, sometimes
// with `before-quit`, often with no JavaScript event at all, so this app cannot be relied on to stop ffmpeg on a
// cancel. ffmpeg stops on its own SIGTERM, finishing its file first, and may outlive this app and the worker; the
// daemon's job queue waits for the group to be empty before the job reads `canceled` (apps/server/src/jobs.ts).
process.on("SIGTERM", () => abort(143));
app.on("before-quit", () => {
	if (ffmpeg && ffmpeg.exitCode === null) ffmpeg.kill("SIGKILL");
});
// The parent holds our stdin open; when it goes away, stop at once.
process.stdin.on("end", () => abort(3));
process.stdin.on("error", () => abort(3));
process.stdin.resume();

ipcMain.handle("job", () => job.page);
ipcMain.handle("read", (_e, file) => new Uint8Array(fs.readFileSync(file)));
// Files too large to read whole (#1341) are read by byte range: `from..to` inclusive, never more than 64 MiB at once.
ipcMain.handle("size", (_e, file) => fs.statSync(file).size);
ipcMain.handle("readRange", (_e, file, from, to) => {
	const length = Math.min(to - from + 1, 64 * 1024 * 1024);
	if (!(length > 0)) return new Uint8Array(0);
	const fd = fs.openSync(file, "r");
	try {
		const buf = Buffer.allocUnsafe(length);
		const n = fs.readSync(fd, buf, 0, length, from);
		return new Uint8Array(buf.buffer, buf.byteOffset, n);
	} finally {
		fs.closeSync(fd);
	}
});
ipcMain.handle("frame", (_e, rgba) =>
	!ffmpeg || ffmpeg.exitCode !== null
		? Promise.reject(new Error(`ffmpeg is not running: ${encoderSaid()}`))
		: writeFrame(ffmpeg.stdin, rgba),
);
ipcMain.handle("cacheReserve", async (_e, key) => {
	const response = await renderCacheRequest("reserve", key);
	if (!response) return undefined;
	return {
		...response.header,
		...(response.payload.length > 0
			? { payload: new Uint8Array(response.payload) }
			: {}),
	};
});
ipcMain.handle("cachePublish", async (_e, key, rgba) => {
	const response = await renderCacheRequest("publish", key, Buffer.from(rgba));
	return response?.header;
});
ipcMain.handle("cacheCancel", async (_e, key) => {
	const response = await renderCacheRequest("cancel", key);
	return Boolean(response);
});
ipcMain.handle("renderSolid", async (_e, plan) => {
	const response = await renderCacheRequest(
		"render_solid",
		null,
		Buffer.alloc(0),
		plan,
	);
	if (!response) return undefined;
	return {
		...response.header,
		...(response.payload.length > 0
			? { payload: new Uint8Array(response.payload) }
			: {}),
	};
});
ipcMain.handle("renderSolidFile", async (_e, plan) => {
	const handoffDir = job.page.native_handoff_dir;
	if (typeof handoffDir !== "string" || !path.isAbsolute(handoffDir))
		return {
			status: "fallback",
			error: "native handoff directory is unavailable",
		};
	fs.mkdirSync(handoffDir, { recursive: true });
	const root = fs.mkdtempSync(path.join(handoffDir, "frame-"));
	nativeFileHandoffRoots.add(root);
	const outputPath = path.join(root, "frame.rgba");
	const response = await renderCacheRequest(
		"render_solid_file",
		null,
		Buffer.alloc(0),
		plan,
		outputPath,
	);
	if (!response) {
		discardNativeHandoffRoot(root);
		return undefined;
	}
	if (response.header.status !== "rendered") {
		discardNativeHandoffRoot(root);
		return { ...response.header };
	}
	nativeFileHandoffs.add(outputPath);
	return { ...response.header, payload_path: outputPath };
});
ipcMain.handle("frameFile", async (_e, file) => {
	if (!ffmpeg || ffmpeg.exitCode !== null)
		throw new Error(`ffmpeg is not running: ${encoderSaid()}`);
	const source = fs.createReadStream(file);
	try {
		for await (const chunk of source) {
			await new Promise((resolve, reject) => {
				const fail = (error) => {
					ffmpeg.stdin.off("error", fail);
					reject(error);
				};
				ffmpeg.stdin.once("error", fail);
				try {
					ffmpeg.stdin.write(chunk, (error) => {
						ffmpeg.stdin.off("error", fail);
						if (error) reject(error);
						else resolve();
					});
				} catch (error) {
					ffmpeg.stdin.off("error", fail);
					reject(error);
				}
			});
		}
	} finally {
		source.destroy();
		if (nativeFileHandoffs.delete(file))
			discardNativeHandoffRoot(path.dirname(file));
	}
});
ipcMain.handle("hashFile", async (_e, file) => {
	const hash = createHash("sha256");
	const source = fs.createReadStream(file);
	try {
		for await (const chunk of source) hash.update(chunk);
		return hash.digest("hex");
	} finally {
		source.destroy();
	}
});
ipcMain.handle("discardFile", (_e, file) => {
	if (!nativeFileHandoffs.delete(file)) return false;
	discardNativeHandoffRoot(path.dirname(file));
	return true;
});
ipcMain.on("progress", (_e, done, total) =>
	say({ event: "progress", done, total }),
);

app.whenReady().then(async () => {
	app.dock?.hide();
	let win;
	try {
		startEncoder();
		// the window stays the document's size: the page draws on an OffscreenCanvas, so a bigger export does not need
		// a bigger window (a 4320x7680 hidden window would only cost a surface)
		const doc = job.page.doc.canvas;
		win = new BrowserWindow({
			show: false,
			width: doc.width,
			height: doc.height,
			useContentSize: true,
			webPreferences: {
				preload: path.join(__dirname, "preload.cjs"),
				backgroundThrottling: false,
				webSecurity: false,
				contextIsolation: true,
				offscreen: false,
			},
		});
		win.webContents.on("render-process-gone", (_e, d) => {
			const message = `renderer gone: ${d.reason}`;
			say({
				event: "error",
				message,
				failure: failed("draw", message, {
					reason: d.reason,
					exit_code: d.exitCode,
				}).failure,
			});
			abort(1);
		});
		await win.loadFile(job.html);
		const result = await win.webContents.executeJavaScript(
			"window.fishcutRender()",
		);
		ffmpeg.stdin.end();
		await ffmpegDone;
		say({
			event: "result",
			result: {
				...result,
				electron: process.versions.electron,
				chrome: process.versions.chrome,
			},
		});
		app.exit(0);
	} catch (e) {
		// an encoder that stopped closes its pipe, and the page then fails on the write: the encoder's own end is the cause
		const encoder =
			ffmpeg &&
			!e?.failure &&
			(ffmpeg.exitCode !== null || /EPIPE|ffmpeg/.test(describe(e)))
				? await Promise.race([
						ffmpegDone.then(
							() => undefined,
							(stopped) => stopped,
						),
						new Promise((resolve) => setTimeout(resolve, 2000)),
					])
				: undefined;
		const failure =
			encoder?.failure ?? e?.failure ?? (win && (await pageFailure(win)));
		say({
			event: "error",
			message: describe(encoder ?? e),
			...(failure ? { failure } : {}),
		});
		abort(1);
	}
});

"use strict";
// electron --user-data-dir=<private temporary profile> main.cjs <private job.json>
// The worker supplies an already approved bundle. Only the pixels of the host's canvas
// go to stdout. This window has no export preload, document, file URLs or IPC handlers.
const { createHash } = require("node:crypto");
const {
	constants,
	openSync,
	closeSync,
	fstatSync,
	readFileSync,
} = require("node:fs");
const { isAbsolute } = require("node:path");
const { app, BrowserWindow, session } = require("electron");
const codes = require("../../../../packages/core/providers/visual/skill-renderer-exit.json");
const { writeFrame } = require("../export/page/write-frame.cjs");
const limits = require("./limits.json");

app.enableSandbox();
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND");
app.commandLine.appendSwitch("force-device-scale-factor", "1");

// This process owns one job. Pass fixed exit codes instead of exposing the page's exceptions.
let failureCode = 1;
let exiting = false;
function fail(message, code = failureCode) {
	// Tearing down a timed-out page also rejects the outstanding draw. Preserve the first exit.
	if (exiting) return;
	exiting = true;
	process.stderr.write(`skill-renderer: ${message}\n`);
	app.exit(code);
}

function deadline() {
	return setTimeout(
		() => fail("frame capture timed out", codes.timeout),
		30_000,
	);
}

function readJob(path) {
	if (
		!isAbsolute(path) ||
		!isAbsolute(app.commandLine.getSwitchValue("user-data-dir"))
	)
		throw new Error("expected private input and profile");
	const fd = openSync(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.nlink !== 1 || stat.size > limits.maxJobBytes)
			throw new Error("invalid input file");
		const job = JSON.parse(readFileSync(fd, "utf8"));
		const { w, h, fps, cuts, source } = job;
		const inRange = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max;
		if (
			typeof source !== "string" ||
			!source.trim() ||
			!inRange(w, limits.maxSide) ||
			!inRange(h, limits.maxSide) ||
			w % 2 ||
			h % 2 ||
			w * h > limits.maxPixels ||
			!inRange(fps, limits.maxFps) ||
			!Array.isArray(cuts) ||
			!inRange(cuts.length, limits.maxCuts) ||
			cuts.some((c) => !inRange(c?.frames, limits.maxFrames)) ||
			cuts.reduce((sum, c) => sum + c.frames, 0) > limits.maxFrames
		)
			throw new Error("invalid render job");
		return job;
	} finally {
		closeSync(fd);
	}
}

function createWindow() {
	const ses = session.fromPartition("skill-render", { cache: false });
	ses.enableNetworkEmulation({ offline: true });
	ses.setPermissionCheckHandler(() => false);
	ses.setPermissionRequestHandler((_content, _permission, done) => done(false));
	ses.setDisplayMediaRequestHandler((_request, done) => done(null));
	ses.on("will-download", (event) => event.preventDefault());
	const win = new BrowserWindow({
		show: false,
		webPreferences: {
			session: ses,
			sandbox: true,
			contextIsolation: true,
			webSecurity: true,
			nodeIntegration: false,
			nodeIntegrationInWorker: false,
			nodeIntegrationInSubFrames: false,
			webviewTag: false,
			allowRunningInsecureContent: false,
			devTools: false,
			disableDialogs: true,
			spellcheck: false,
			backgroundThrottling: false,
		},
	});
	const wc = win.webContents;
	wc.setAudioMuted(true);
	wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
	wc.setWindowOpenHandler(() => ({ action: "deny" }));
	for (const event of [
		"will-navigate",
		"will-frame-navigate",
		"will-redirect",
		"will-attach-webview",
	])
		wc.on(event, (e) => e.preventDefault());
	wc.on("render-process-gone", () => fail("renderer exited"));
	return win;
}

// These two functions execute in separate Chromium worlds. The capture world keeps
// the original element and its own native APIs even if a bundle rewrites the DOM.
function installCapture() {
	const canvas = document.querySelector("canvas");
	const { width, height } = canvas;
	const buffer = document.createElement("canvas");
	buffer.width = width;
	buffer.height = height;
	const ctx = buffer.getContext("2d", { willReadFrequently: true });
	globalThis.readPixels = () => {
		if (canvas.width !== width || canvas.height !== height)
			throw new Error("canvas size changed");
		ctx.globalCompositeOperation = "copy";
		ctx.drawImage(canvas, 0, 0);
		return ctx.getImageData(0, 0, width, height).data.buffer;
	};
}

function installRenderer(json) {
	const { source, w, h, fps, scene, cuts } = JSON.parse(json);
	for (const key of [
		"RTCPeerConnection",
		"webkitRTCPeerConnection",
		"WebTransport",
		"print",
	])
		Object.defineProperty(globalThis, key, {
			value: undefined,
			configurable: false,
			writable: false,
		});
	const canvas = document.querySelector("canvas");
	// Reading the canvas happens after the async draw completes, possibly on another tick.
	const getContext = canvas.getContext.bind(canvas);
	canvas.getContext = (kind, options) =>
		getContext(
			kind,
			["webgl2", "webgl", "experimental-webgl"].includes(kind)
				? { ...options, preserveDrawingBuffer: true }
				: options,
		);
	Object.defineProperty(globalThis, "drawSkillFrame", {
		value: async (index, frame) => {
			try {
				await globalThis.fishcutRender({
					canvas,
					scene,
					cut: cuts[index],
					frame,
					time: frame / fps,
					w,
					h,
					fps,
				});
				return true;
			} catch {
				return false;
			}
		},
	});
	// This is script text, never markup. CSP allows only the exact approved source.
	const script = document.createElement("script");
	let failed = false;
	window.addEventListener(
		"error",
		() => {
			failed = true;
		},
		{ once: true },
	);
	script.textContent = source;
	document.head.append(script);
	return !failed && typeof globalThis.fishcutRender === "function";
}

async function capture(job) {
	const { w, h, source, cuts } = job;
	const digest = createHash("sha256").update(source).digest("base64");
	const policy = `default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; script-src 'sha256-${digest}'`;
	const html = `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><canvas width="${w}" height="${h}"></canvas>`;
	const win = createWindow();
	const wc = win.webContents;
	await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
	// The initial data URL is Fishcut's static, empty canvas. Block all loads, even
	// subsequent data URLs, before executing a single byte of the renderer.
	wc.session.webRequest.onBeforeRequest((_request, done) =>
		done({ cancel: true }),
	);
	wc.on("frame-created", () => fail("child frame denied"));
	const captureWorld = (code) =>
		wc.executeJavaScriptInIsolatedWorld(1001, [{ code }]);
	await captureWorld(`(${installCapture.toString()})()`);
	failureCode = codes.entrypoint;
	// A JSON string literal keeps all supplied data (including __proto__) out of executable syntax.
	const data = JSON.stringify(JSON.stringify(job));
	const ready = await wc.executeJavaScript(
		`(${installRenderer.toString()})(${data})`,
	);
	if (ready !== true) throw new Error("missing callback");
	clearTimeout(startup);
	for (const [i, cut] of cuts.entries()) {
		for (let frame = 0; frame < cut.frames; frame++) {
			failureCode = codes.draw;
			const timer = deadline();
			const drawn = await wc.executeJavaScript(`drawSkillFrame(${i},${frame})`);
			if (drawn !== true) throw new Error("draw failed");
			const rgba = await captureWorld("readPixels()");
			if (!(rgba instanceof ArrayBuffer) || rgba.byteLength !== w * h * 4)
				throw new Error("invalid pixels");
			failureCode = codes.output;
			await writeFrame(process.stdout, rgba);
			clearTimeout(timer);
		}
	}
}

process.stdout.on("error", () => fail("output closed", codes.output));
const startup = deadline();
app
	.whenReady()
	.then(async () => {
		app.dock?.hide();
		failureCode = codes.input;
		const job = readJob(process.argv.at(-1));
		failureCode = 1;
		await capture(job);
		if (!exiting) app.exit(0);
	})
	.catch(() => fail("could not render the supplied job"));

// Electron main for candidate (가). Usage (the bench driver runs this):
//   electron browser/main.cjs <job.json>
// job.json: { root, outDir, run, tasks: [{ id, fn, args }], ffmpeg } (ffmpeg: the pinned one, packages/core/ffmpeg). Each task calls window.bench[fn](...args) in a
// hidden window and its JSON result goes to <outDir>/browser-run<run>.json. Frame streams from the page are piped
// into ffmpeg here (rawvideo rgba -> FFV1 gbrp lossless, or H.264 BT.709 limited).
const { app, BrowserWindow, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

app.commandLine.appendSwitch("disable-renderer-backgrounding");

const job = JSON.parse(
	fs.readFileSync(process.argv[process.argv.length - 1], "utf8"),
);
process.env.FISHCUT_BENCH_ROOT = job.root;
const W = 1080;
const H = 1920;
const streams = new Map();

function encoderArgs(kind, out) {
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
		`${W}x${H}`,
		"-r",
		"30",
		"-i",
		"-",
	];
	if (kind === "lossless")
		return [...input, "-c:v", "ffv1", "-pix_fmt", "gbrp", out];
	return [
		...input,
		"-vf",
		"scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv",
		"-c:v",
		"libx264",
		"-preset",
		"medium",
		"-crf",
		"18",
		"-threads",
		"1",
		"-colorspace",
		"bt709",
		"-color_primaries",
		"bt709",
		"-color_trc",
		"bt709",
		"-color_range",
		"tv",
		"-movflags",
		"+faststart",
		out,
	];
}

ipcMain.handle(
	"read",
	(_e, rel) => new Uint8Array(fs.readFileSync(path.join(job.root, rel))),
);
ipcMain.handle("begin", (_e, name, kind) => {
	const out = path.join(
		job.outDir,
		`${name}.${kind === "lossless" ? "mkv" : "mp4"}`,
	);
	const proc = spawn(job.ffmpeg, encoderArgs(kind, out), {
		stdio: ["pipe", "ignore", "pipe"],
	});
	let err = "";
	proc.stderr.on("data", (d) => {
		err += d;
	});
	const done = new Promise((resolve, reject) =>
		proc.on("close", (code) =>
			code === 0 ? resolve(out) : reject(new Error(`ffmpeg ${code}: ${err}`)),
		),
	);
	streams.set(name, { proc, done });
});
ipcMain.handle("frame", (_e, name, rgba) => {
	const s = streams.get(name);
	const buf = Buffer.from(rgba);
	return new Promise((resolve) => {
		if (s.proc.stdin.write(buf)) resolve();
		else s.proc.stdin.once("drain", resolve);
	});
});
ipcMain.handle("end", async (_e, name) => {
	const s = streams.get(name);
	s.proc.stdin.end();
	await s.done;
	streams.delete(name);
});

app.whenReady().then(async () => {
	const results = {
		userAgent: "",
		electron: process.versions.electron,
		chrome: process.versions.chrome,
		gpu: null,
		tasks: {},
	};
	let code = 0;
	try {
		const win = new BrowserWindow({
			show: false,
			width: W,
			height: H,
			useContentSize: true,
			webPreferences: {
				preload: path.join(__dirname, "preload.cjs"),
				backgroundThrottling: false,
				webSecurity: false,
				contextIsolation: true,
			},
		});
		await win.loadFile(path.join(__dirname, "page.html"));
		results.userAgent =
			await win.webContents.executeJavaScript("bench.userAgent()");
		for (const t of job.tasks) {
			const call = `bench.${t.fn}(...${JSON.stringify(t.args ?? [])})`;
			const r = await win.webContents.executeJavaScript(call);
			if (t.capture) {
				// Capture the reference box from the page (Chrome HTML text) as RGBA.
				const img = await win.webContents.capturePage(
					{ x: r.rect.x, y: r.rect.y, width: r.rect.w, height: r.rect.h },
					{ stayHidden: true },
				);
				const size = img.getSize();
				const bgra = img.toBitmap();
				const rgba = Buffer.alloc(bgra.length);
				for (let i = 0; i < bgra.length; i += 4) {
					rgba[i] = bgra[i + 2];
					rgba[i + 1] = bgra[i + 1];
					rgba[i + 2] = bgra[i];
					rgba[i + 3] = 255;
				}
				const file = path.join(job.outDir, `${t.id}.rgba`);
				fs.writeFileSync(file, rgba);
				r.capture = { file, width: size.width, height: size.height };
			}
			results.tasks[t.id] = r;
		}
		results.gpu = await app.getGPUFeatureStatus();
	} catch (e) {
		results.error = String(e?.stack ?? e);
		code = 1;
	}
	fs.writeFileSync(
		path.join(job.outDir, `browser-run${job.run}.json`),
		JSON.stringify(results),
	);
	app.exit(code);
});

"use strict";
// Ad-hoc signs the packed app before the DMG is made (#630), and the pinned ffmpeg/ffprobe inside it (#1114). There is no Developer ID certificate, and
// Electron's own linker signature does not cover the files electron-builder adds, so without this the
// app fails `codesign --verify` and Apple Silicon may refuse to open it.
const { execFileSync } = require("node:child_process");
const { join } = require("node:path");

exports.default = async function adhocSign(context) {
	if (context.electronPlatformName !== "darwin") return;
	const app = join(
		context.appOutDir,
		`${context.packager.appInfo.productFilename}.app`,
	);
	// The pinned ffmpeg and ffprobe sit in Contents/Resources (the program folder, #1114), where --deep does not look
	// for code, so they get their own signature first; the app's seal then covers them as resources.
	const ffmpegBin = join(
		app,
		"Contents",
		"Resources",
		"fishcut",
		"ffmpeg",
		"bin",
	);
	const programs = ["ffmpeg", "ffprobe"].map((name) => join(ffmpegBin, name));
	execFileSync("codesign", ["--force", "--sign", "-", ...programs], {
		stdio: "inherit",
	});
	execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], {
		stdio: "inherit",
	});
	execFileSync("codesign", ["--verify", "--deep", "--strict", app], {
		stdio: "inherit",
	});
	execFileSync("codesign", ["--verify", "--strict", ...programs], {
		stdio: "inherit",
	});
};

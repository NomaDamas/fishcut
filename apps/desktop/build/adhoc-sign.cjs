"use strict";
// Ad-hoc signs the packed app before the DMG is made (#630), and the pinned ffmpeg/ffprobe inside it (#1114). There is no Developer ID certificate, and
// Electron's own linker signature does not cover the files electron-builder adds, so without this the
// app fails `codesign --verify` and Apple Silicon may refuse to open it. uv and uvx (#2809) keep their publisher's
// signature, which is only checked here.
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
	const folder = join(app, "Contents", "Resources", "fishcut");
	const programs = ["ffmpeg/bin/ffmpeg", "ffmpeg/bin/ffprobe"].map((name) =>
		join(folder, name),
	);
	const published = ["uv/libexec/uv", "uv/libexec/uvx"].map((name) =>
		join(folder, name),
	);
	execFileSync("codesign", ["--force", "--sign", "-", ...programs], {
		stdio: "inherit",
	});
	execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], {
		stdio: "inherit",
	});
	execFileSync("codesign", ["--verify", "--deep", "--strict", app], {
		stdio: "inherit",
	});
	execFileSync(
		"codesign",
		["--verify", "--strict", ...programs, ...published],
		{ stdio: "inherit" },
	);
};

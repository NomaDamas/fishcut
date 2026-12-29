"use strict";
// Sandboxed preload. The page talks to the daemon over HTTP like any browser tab; the app only tells it that it
// runs in the desktop shell (the platform, so the page makes room for the window buttons), takes the page's theme
// choice for the window appearance, and offers the two things a browser tab cannot do: the native folder picker
// (home, project folder; the export dialog's 저장 위치 with its one-time grant), revealing an exported file in Finder and saving or removing an API key (main hands the value
// to the bundled CLI on stdin; the daemon takes key changes on its socket only, so the page cannot do it over HTTP) and registering or removing a Pi provider (the same way, #2464). main.cjs checks every message (bridge.cjs).
// Two messages go the other way, both without data: the app menu's "설정…" asks the page to open its settings screen, and
// Cmd+W asks it to close that screen when the page reported it open (setSettingsOpen, #2110).
// No Electron or Node object reaches the page. A sandboxed preload cannot require local files, so the channel
// names repeat bridge.cjs's CHANNELS (apps/desktop/test/bridge.test.ts keeps them equal).
const { contextBridge, ipcRenderer, webFrame } = require("electron");

// The page's zoom (View > 확대/축소) as the CSS variable --win-zoom (#2166): the window buttons are drawn by macOS and do not
// zoom, so the page's head divides its numbers by it to stay beside them. A zoom change resizes the page's viewport.
function markZoom() {
	document.documentElement?.style.setProperty(
		"--win-zoom",
		String(webFrame.getZoomFactor()),
	);
}
markZoom();
window.addEventListener("DOMContentLoaded", markZoom);
window.addEventListener("resize", markZoom);

const THEME_PREFERENCES = new Set(["light", "dark", "system"]);

contextBridge.exposeInMainWorld("fishcutDesktop", {
	platform: process.platform,
	openEditor(projectId, atSeconds) {
		if (typeof projectId !== "string") return Promise.resolve(false);
		// the second to open at goes only when there is one; windows.cjs checks its range
		return typeof atSeconds === "number"
			? ipcRenderer.invoke("fishcut:open-editor", projectId, atSeconds)
			: ipcRenderer.invoke("fishcut:open-editor", projectId);
	},
	onReopenEditor(listener) {
		if (typeof listener !== "function") return () => {};
		const handler = (_event, atSeconds) =>
			listener(typeof atSeconds === "number" ? atSeconds : undefined);
		ipcRenderer.on("fishcut:reopen-editor", handler);
		return () => ipcRenderer.removeListener("fishcut:reopen-editor", handler);
	},
	onRevealAssistant(listener) {
		if (typeof listener !== "function") return () => {};
		const handler = (_event, id) => {
			if (typeof id === "string") listener(id);
		};
		ipcRenderer.on("fishcut:reveal-assistant", handler);
		return () =>
			ipcRenderer.removeListener("fishcut:reveal-assistant", handler);
	},
	showDashboard(view, projectId) {
		return ipcRenderer.invoke("fishcut:show-dashboard", view, projectId);
	},
	setTheme(preference) {
		if (THEME_PREFERENCES.has(preference))
			ipcRenderer.send("fishcut:theme", preference);
	},
	/** The folder the person picks in the native dialog, or null when they cancel. */
	pickFolder(purpose = "project") {
		return purpose === "project" || purpose === "model"
			? ipcRenderer.invoke("fishcut:pick-folder", purpose)
			: Promise.resolve(null);
	},
	/** The export dialog's 저장 위치: {folder, grant} after the native dialog (main asks the daemon's socket for the
	 *  one-time grant), or null. */
	pickExportFolder() {
		return ipcRenderer.invoke("fishcut:pick-export-folder");
	},
	/** Shows an exported mp4 in Finder; resolves true when main accepted the path. */
	showFile(path) {
		return typeof path === "string"
			? ipcRenderer.invoke("fishcut:show-file", path)
			: Promise.resolve(false);
	},
	/** Reveal a source in an open project. The main process resolves both IDs through the daemon. */
	showAsset(projectId, assetId) {
		return typeof projectId === "string" && typeof assetId === "string"
			? ipcRenderer.invoke("fishcut:show-asset", projectId, assetId)
			: Promise.resolve(false);
	},
	/** Saves an API key into the keychain; resolves {ok} or {ok: false, error}. The value is not echoed back. */
	saveKey(name, value) {
		return typeof name === "string" && typeof value === "string"
			? ipcRenderer.invoke("fishcut:key-save", name, value)
			: Promise.resolve({ ok: false, error: "bad request" });
	},
	/** Removes an API key's keychain item; resolves {ok} or {ok: false, error}. */
	removeKey(name) {
		return typeof name === "string"
			? ipcRenderer.invoke("fishcut:key-remove", name)
			: Promise.resolve({ ok: false, error: "bad request" });
	},
	/** Registers or updates a Pi provider (the CLI's `agent providers register`); resolves the CLI's JSON or {ok: false, error}. */
	providerSave(body) {
		return typeof body === "object" && body !== null && !Array.isArray(body)
			? ipcRenderer.invoke("fishcut:provider-save", body)
			: Promise.resolve({ ok: false, error: "bad request" });
	},
	/** Removes a Pi provider and its stored key (the CLI's `agent providers remove`); resolves the CLI's JSON or {ok: false, error}. */
	providerRemove(id) {
		return typeof id === "string"
			? ipcRenderer.invoke("fishcut:provider-remove", id)
			: Promise.resolve({ ok: false, error: "bad request" });
	},
	skillAction(action, name) {
		if (
			action === "install"
				? name !== undefined
				: !["enable", "disable", "remove", "restore", "open"].includes(
						action,
					) ||
					typeof name !== "string" ||
					name.length > 256
		)
			return Promise.resolve({ ok: false, error: "bad request" });
		return ipcRenderer.invoke("fishcut:skill-action", action, name);
	},
	/** Which outside agents have this app's skill (the CLI's `external-agents list`). */
	externalAgents() {
		return ipcRenderer.invoke("fishcut:external-agents");
	},
	/** Links Fishcut's skill into an outside agent's skill folder, or removes that link (the CLI's `external-agents`). */
	externalAgent(action, id) {
		return ["connect", "replace", "disconnect"].includes(action) &&
			typeof id === "string"
			? ipcRenderer.invoke("fishcut:external-agent", action, id)
			: Promise.resolve({ ok: false, error: "bad request" });
	},
	/** Disconnects a publishing channel (the CLI's `publish disconnect`); resolves {ok} or {ok: false, error}. */
	disconnectChannel(id) {
		return typeof id === "string"
			? ipcRenderer.invoke("fishcut:publish-disconnect", id)
			: Promise.resolve({ ok: false, error: "bad request" });
	},
	disconnectTikTokBusiness(mode, channelId, localOnly) {
		if (localOnly !== undefined && typeof localOnly !== "boolean")
			return Promise.resolve({ ok: false, error: "bad request" });
		return (mode === "accounts" && typeof channelId === "string") ||
			(mode === "discovery" && channelId === undefined)
			? ipcRenderer.invoke(
					"fishcut:tiktok-business-disconnect",
					mode,
					channelId,
					localOnly,
				)
			: Promise.resolve({ ok: false, error: "bad request" });
	},
	/** Tells main whether the page's settings screen is open (#2110): Cmd+W is the menu's, so main decides there. */
	setSettingsOpen(open) {
		if (typeof open === "boolean")
			ipcRenderer.send("fishcut:settings-open", open);
	},
	/** Cmd+W while the settings screen is open (#2110): calls `listener` with no argument; returns the function that stops it. */
	onCloseSettings(listener) {
		if (typeof listener !== "function") return () => {};
		const handler = () => listener();
		ipcRenderer.on("fishcut:close-settings", handler);
		return () => ipcRenderer.removeListener("fishcut:close-settings", handler);
	},
	/** The app menu's "설정…" (#1126): calls `listener` with no argument; returns the function that stops it. */
	onOpenSettings(listener) {
		if (typeof listener !== "function") return () => {};
		const handler = () => listener();
		ipcRenderer.on("fishcut:open-settings", handler);
		return () => ipcRenderer.removeListener("fishcut:open-settings", handler);
	},
});

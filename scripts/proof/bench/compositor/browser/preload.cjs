// Exposes the bench host API to the page (read fixtures, stream frames to ffmpeg in the main process).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("benchHost", {
	root: process.env.FISHCUT_BENCH_ROOT,
	read: (path) => ipcRenderer.invoke("read", path),
	beginStream: (name, kind) => ipcRenderer.invoke("begin", name, kind),
	frame: (name, rgba) => ipcRenderer.invoke("frame", name, rgba),
	endStream: (name) => ipcRenderer.invoke("end", name),
});

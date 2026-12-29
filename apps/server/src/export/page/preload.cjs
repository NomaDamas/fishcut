// Bridge between the renderer page and the Electron main process (main.cjs): the job, file reads, frames out.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fishcutHost", {
	job: () => ipcRenderer.invoke("job"),
	read: (path) => ipcRenderer.invoke("read", path),
	readRange: (path, from, to) =>
		ipcRenderer.invoke("readRange", path, from, to),
	size: (path) => ipcRenderer.invoke("size", path),
	frame: (rgba) => ipcRenderer.invoke("frame", rgba),
	cacheReserve: (key) => ipcRenderer.invoke("cacheReserve", key),
	cachePublish: (key, rgba) => ipcRenderer.invoke("cachePublish", key, rgba),
	cacheCancel: (key) => ipcRenderer.invoke("cacheCancel", key),
	renderSolid: (plan) => ipcRenderer.invoke("renderSolid", plan),
	renderSolidFile: (plan) => ipcRenderer.invoke("renderSolidFile", plan),
	frameFile: (file) => ipcRenderer.invoke("frameFile", file),
	hashFile: (file) => ipcRenderer.invoke("hashFile", file),
	discardFile: (file) => ipcRenderer.invoke("discardFile", file),
	progress: (done, total) => ipcRenderer.send("progress", done, total),
});

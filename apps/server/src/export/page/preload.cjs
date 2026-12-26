// Bridge between the renderer page and the Electron main process (main.cjs): the job, file reads, frames out.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fishcutHost", {
	job: () => ipcRenderer.invoke("job"),
	read: (path) => ipcRenderer.invoke("read", path),
	readRange: (path, from, to) =>
		ipcRenderer.invoke("readRange", path, from, to),
	size: (path) => ipcRenderer.invoke("size", path),
	frame: (rgba) => ipcRenderer.invoke("frame", rgba),
	progress: (done, total) => ipcRenderer.send("progress", done, total),
});

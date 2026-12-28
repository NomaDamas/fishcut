// A page that opens a project's editor can ask it to start on one of its left panels (레퍼런스 찾기's 가져가 분석 opens
// the 레퍼런스 tab, #2196), and on the 분석 작업면 of one reference there (the one it downloaded or found, #2198). The
// editor may open in another window (the desktop app's editor window, a browser tab), so the ask is kept in this
// origin's localStorage, which those windows share, and the editor takes it once when it opens.

const KEY = "fishcut.editor-panel-ask";
/** An ask older than this is from an editor that never opened; it does not move a later, unrelated open. */
const FRESH_MS = 60_000;

export type EditorPanelAsk = "reference";

/** What the editor starts on: the panel, and the reference whose 분석 작업면 opens on it. */
export interface EditorPanelTake {
	panel: EditorPanelAsk;
	reference?: string;
}

interface Ask extends EditorPanelTake {
	project: string;
	at: number;
}

export function askEditorPanel(
	project: string,
	panel: EditorPanelAsk,
	reference?: string,
): void {
	try {
		localStorage.setItem(
			KEY,
			JSON.stringify({
				project,
				panel,
				...(reference ? { reference } : {}),
				at: Date.now(),
			} satisfies Ask),
		);
	} catch {
		// no storage (a private window that refuses it): the editor opens on its usual panel
	}
}

/** The panel (and reference) asked for this project, once: it is removed as it is read. Null when there is no fresh
 * ask for it. */
export function takeEditorPanel(project: string): EditorPanelTake | null {
	try {
		const raw = localStorage.getItem(KEY);
		if (!raw) return null;
		const ask = JSON.parse(raw) as Partial<Ask>;
		if (ask.project !== project) return null;
		localStorage.removeItem(KEY);
		if (typeof ask.at !== "number" || Date.now() - ask.at > FRESH_MS)
			return null;
		if (ask.panel !== "reference") return null;
		return typeof ask.reference === "string" && ask.reference
			? { panel: ask.panel, reference: ask.reference }
			: { panel: ask.panel };
	} catch {
		return null;
	}
}

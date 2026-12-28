// 보기 (#2499) in the preview's head: the menu for what lies over the Mac editor's picture, and its keys. A 플랫폼 화면
// and its 여백 are previewView's; the 눈금자 and how the 안내선 and the 격자 show are guideView's; the lines and the grid
// themselves are the document's, so putting one in is an edit (#2595).
import {
	GRID_PRESETS,
	type GuideAxis,
	gridPresetOf,
	guideSide,
	type VideoDocument,
} from "@fishcut/core/document";
import { hasSafeZone } from "@fishcut/core/templates/safe-zones";
import { useEffect, useRef, useState } from "react";
import type { DocumentEditor } from "@/features/edit";
import {
	addGuide,
	clearGuides,
	GRID_NAMES,
	type GuideView,
	guideView,
	newGuideId,
	pickedGuide,
	presetGrid,
	setGuideView,
} from "@/features/guides";
import {
	isMac,
	keyBelongsToField,
	MODAL_LAYER,
	useStore,
	useWorkspacePaneVisible,
} from "@/shared/lib";
import {
	ContextMenu,
	type MenuEntry,
	PreviewViewIcon,
	separator,
} from "@/shared/ui";
import {
	choosePreviewApp,
	type PreviewView,
	previewKeyOf,
	previewView,
	togglePreviewApp,
	togglePreviewZone,
} from "../model/preview-view.ts";
import { PLATFORM_APPS } from "./PlatformView.tsx";
import s from "./PreviewViewButton.module.css";

/** The menu's items: one app (or 영상만), 여백, the 안내선 and the 격자. */
function entries(
	doc: VideoDocument,
	view: PreviewView,
	lines: GuideView,
	mac: boolean,
): MenuEntry[] {
	const chord = (key: string) => (mac ? `⌘${key}` : `Ctrl+${key}`);
	const choice = (
		id: string,
		label: string,
		checked: boolean,
		shortcut?: string,
	): MenuEntry => ({
		kind: "item",
		id,
		label,
		radio: true,
		checked,
		...(shortcut ? { shortcut } : {}),
	});
	const toggle = (
		id: string,
		label: string,
		checked: boolean,
		shortcut?: string,
	): MenuEntry => ({
		kind: "item",
		id,
		label,
		checked,
		...(shortcut ? { shortcut } : {}),
	});
	const { width, height } = doc.canvas;
	const reason = !hasSafeZone(width, height)
		? "여백은 9:16 영상에만 있습니다"
		: view.app === null
			? "플랫폼 화면을 고르면 켤 수 있습니다"
			: undefined;
	const { grid } = doc;
	const preset = grid && gridPresetOf(grid, doc.canvas);
	return [
		choice("view-app-none", "영상만", view.app === null),
		...PLATFORM_APPS.map(({ id, name }) =>
			choice(
				`view-app-${id}`,
				name,
				view.app === id,
				view.lastApp === id ? chord(";") : undefined,
			),
		),
		separator,
		{
			...toggle("view-zone", "여백", view.zone && reason === undefined),
			...(reason ? { disabled: true, reason } : {}),
		},
		separator,
		toggle("view-ruler", "눈금자", lines.ruler, mac ? "⇧R" : "Shift+R"),
		toggle("view-guides", "안내선 표시", lines.guides),
		toggle("view-guides-lock", "안내선 잠금", lines.locked),
		toggle("view-snap", "안내선과 격자에 붙기", lines.snap),
		{ kind: "item", id: "view-guide-x", label: "세로 안내선 추가" },
		{ kind: "item", id: "view-guide-y", label: "가로 안내선 추가" },
		{
			kind: "item",
			id: "view-guides-clear",
			label: "안내선 모두 지우기",
			...(doc.guides
				? {}
				: { disabled: true, reason: "놓은 안내선이 없습니다" }),
		},
		separator,
		toggle("view-grid", "격자 표시", !!grid && lines.grid, chord("'")),
		{
			kind: "item",
			id: "view-grid-kind",
			label: "격자 고르기",
			submenu: [
				choice("view-grid-none", "없음", !grid),
				...GRID_PRESETS.map((id) =>
					choice(`view-grid-${id}`, GRID_NAMES[id], preset === id),
				),
			],
		},
		{ kind: "item", id: "view-grid-settings", label: "격자와 안내선 설정…" },
	];
}

/** ⌘' and the menu's 격자 표시: hides and shows the document's grid; a document without one gets the last one picked. */
function toggleGrid(doc: VideoDocument, editor: DocumentEditor): void {
	const { grid, lastGrid } = guideView.get();
	setGuideView({ grid: doc.grid ? !grid : true });
	if (!doc.grid)
		void editor.apply(presetGrid(lastGrid), `격자 ${GRID_NAMES[lastGrid]}`);
}

function putGuide(
	doc: VideoDocument,
	editor: DocumentEditor,
	axis: GuideAxis,
): void {
	const id = newGuideId();
	setGuideView({ guides: true });
	pickedGuide.set(id);
	const middle = Math.round(guideSide(axis, doc.canvas) / 2);
	void editor.apply(addGuide(id, axis, middle), "안내선 추가");
}

/** ⌘', ⌘; and ⇧R while this preview is the one on screen. A field, the AI 작업실, an open menu and a modal window keep
 * them (keys.ts; MODAL_LAYER also sees a native dialog that does not say aria-modal, such as 프로젝트 설정). */
function usePreviewKeys(
	run: { [key in "app" | "grid" | "ruler"]: () => void },
) {
	const paneVisible = useWorkspacePaneVisible();
	const latest = useRef(run);
	latest.current = run;
	useEffect(() => {
		if (!paneVisible) return;
		const onKey = (e: KeyboardEvent) => {
			const what = previewKeyOf(e);
			if (
				!what ||
				e.defaultPrevented ||
				keyBelongsToField(e) ||
				document.querySelector(MODAL_LAYER) ||
				(e.target instanceof Element && e.target.closest("#ai-dock"))
			)
				return;
			e.preventDefault();
			if (!e.repeat) latest.current[what]();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [paneVisible]);
}

export function PreviewViewButton({
	doc,
	editor,
	onOpenGuides,
}: {
	doc: VideoDocument;
	editor: DocumentEditor;
	/** Opens the 격자 and 안내선 fields of the 속성 panel. */
	onOpenGuides?: ((id?: string) => void) | undefined;
}) {
	const view = useStore(previewView);
	const lines = useStore(guideView);
	const button = useRef<HTMLButtonElement>(null);
	const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
	const toggleRuler = () => setGuideView({ ruler: !guideView.get().ruler });
	usePreviewKeys({
		app: togglePreviewApp,
		grid: () => toggleGrid(doc, editor),
		ruler: toggleRuler,
	});
	const pick = (id: string): void => {
		const app = PLATFORM_APPS.find((a) => `view-app-${a.id}` === id);
		const grid = GRID_PRESETS.find((g) => `view-grid-${g}` === id);
		if (id === "view-zone") togglePreviewZone();
		else if (id.startsWith("view-app-")) choosePreviewApp(app?.id ?? null);
		else if (id === "view-ruler") toggleRuler();
		else if (id === "view-guides") setGuideView({ guides: !lines.guides });
		else if (id === "view-guides-lock") setGuideView({ locked: !lines.locked });
		else if (id === "view-snap") setGuideView({ snap: !lines.snap });
		else if (id === "view-guide-x") putGuide(doc, editor, "x");
		else if (id === "view-guide-y") putGuide(doc, editor, "y");
		else if (id === "view-guides-clear")
			void editor.apply(clearGuides(), "안내선 모두 지우기");
		else if (id === "view-grid") toggleGrid(doc, editor);
		else if (id === "view-grid-settings") onOpenGuides?.();
		else if (grid) {
			setGuideView({ grid: true, lastGrid: grid });
			void editor.apply(presetGrid(grid), `격자 ${GRID_NAMES[grid]}`);
		} else if (id === "view-grid-none")
			void editor.apply(presetGrid("none"), "격자 없애기");
	};
	// what is over the picture now, so the button says it (the picture itself is hidden from a screen reader)
	const { width, height } = doc.canvas;
	const preset = doc.grid && gridPresetOf(doc.grid, doc.canvas);
	const count = doc.guides?.length ?? 0;
	const on = [
		PLATFORM_APPS.find(({ id }) => id === view.app)?.name,
		view.app && view.zone && hasSafeZone(width, height) ? "여백" : undefined,
		doc.grid && lines.grid ? (preset ? GRID_NAMES[preset] : "격자") : undefined,
		count > 0 && lines.guides ? `안내선 ${count}개` : undefined,
	].filter(Boolean);
	const label = on.length > 0 ? `보기: ${on.join(", ")}` : "보기";
	return (
		<>
			<button
				ref={button}
				type="button"
				className={s.button}
				data-testid="preview-view"
				data-on={on.length > 0 ? "" : undefined}
				aria-haspopup="menu"
				aria-expanded={menu !== null}
				aria-label={label}
				title={label}
				onClick={(e) => {
					if (menu) {
						setMenu(null);
						return;
					}
					const box = e.currentTarget.getBoundingClientRect();
					setMenu({ x: box.left, y: box.bottom + 4 });
				}}
			>
				<PreviewViewIcon size={13} />
				보기
			</button>
			{menu ? (
				<ContextMenu
					x={menu.x}
					y={menu.y}
					opener={button}
					label="보기"
					testId="preview-view-menu"
					entries={entries(doc, view, lines, isMac())}
					onPick={pick}
					onClose={() => setMenu(null)}
				/>
			) : null}
		</>
	);
}

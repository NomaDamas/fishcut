// The parts a phone's pages share (#2520): the window they stand in, the bar on top, its round 44px buttons, the sheet
// that comes up from the foot, the drawer that comes in from the side, the rows in both, and the line that says what was
// done. Sheet and drawer are the shared Dialog (the native modal <dialog>), so the page under them is inert, Escape closes
// them and the focus goes back to what opened them.
import {
	type ComponentProps,
	createContext,
	type PointerEvent,
	type ReactNode,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { standsOver } from "../lib/stands-over.ts";
import { useStartsOver } from "../lib/use-starts-over.ts";
import { useVisibleArea } from "../lib/use-visible-area.ts";
import { Button, type ButtonProps } from "./Button.tsx";
import { Dialog } from "./Dialog.tsx";
import { glass, thickGlass } from "./glass.ts";
import { CloseIcon } from "./icons.tsx";
import s from "./Phone.module.css";

const Keyboard = createContext(false);
/** Whether the on-screen keyboard is up. */
export const usePhoneKeyboard = (): boolean => useContext(Keyboard);

/** The phone's window: the pages stand in the part of it the keyboard leaves. */
export function PhoneWindow({ children }: { children: ReactNode }) {
	const root = useRef<HTMLDivElement>(null);
	const keyboard = useVisibleArea(root);
	const [notice, setNotice] = useState<PhoneNoticeText>();
	const gone = useCallback(() => setNotice(undefined), []);
	const shown = useMemo(() => ({ notice, onGone: gone }), [notice, gone]);
	return (
		<Keyboard value={keyboard}>
			<Notify value={setNotice}>
				<Shown value={shown}>
					<div
						ref={root}
						className={`mac-window phone-window ${s.window}`}
						data-keyboard={keyboard || undefined}
					>
						{children}
						<PhoneNotice notice={notice} onGone={gone} />
					</div>
				</Shown>
			</Notify>
		</Keyboard>
	);
}

/** 휴대폰 알림: what a press did, in one line, and what may be pressed about it. */
export interface PhoneNoticeText {
	text: string;
	/** It did not work: `text` is the reason. */
	failed?: boolean;
	actions?: readonly { label: string; onPress(): void }[];
}

const Notify = createContext<(notice: PhoneNoticeText) => void>(() => {});
/** The line that stands now, for a sheet: what is under a modal dialog cannot be seen or pressed. */
const Shown = createContext<{
	notice: PhoneNoticeText | undefined;
	onGone(): void;
} | null>(null);
/** Says what was done over the foot of the window. It stays while the person goes to another page; a new one takes its place. */
export const usePhoneNotice = (): ((notice: PhoneNoticeText) => void) =>
	useContext(Notify);

/** How long a line stands, and one that can be answered. What it offers is also where it was done. */
const NOTICE_MS = 4000;
const ANSWER_MS = 10_000;

/** The foot of the page under it says how high it is (`--phone-foot`). */
export const overWindow = standsOver("--phone-foot", undefined, (box) =>
	box.closest<HTMLElement>(".phone-window"),
);

function PhoneNotice({
	notice,
	onGone,
	inSheet = false,
}: {
	notice: PhoneNoticeText | undefined;
	onGone(): void;
	/** The copy an open sheet shows, over the dimmed page above it. */
	inSheet?: boolean;
}) {
	// there before its words are: a screen reader reads what comes into it
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!notice) return;
		let timer: ReturnType<typeof setTimeout>;
		const wait = (ms: number) => {
			timer = setTimeout(() => {
				// it does not go from under a finger or a key that stands on one of its buttons
				const on = document.activeElement?.parentElement;
				if (on?.closest("[data-phone-notice]")) wait(NOTICE_MS);
				else onGone();
			}, ms);
		};
		wait(notice.actions ? ANSWER_MS : NOTICE_MS);
		return () => clearTimeout(timer);
	}, [notice, onGone]);
	return (
		<div
			ref={box}
			role="status"
			tabIndex={-1}
			className={inSheet ? `${s.notices} ${s.inSheet}` : s.notices}
			data-testid={inSheet ? "phone-sheet-notice" : "phone-notice"}
			data-phone-notice
		>
			{notice && (
				<div
					className={`${s.notice} ${thickGlass}`}
					data-failed={notice.failed || undefined}
				>
					<span>{notice.text}</span>
					{notice.actions?.map(({ label, onPress }) => (
						<button
							type="button"
							key={label}
							onClick={() => {
								// its button goes: the focus stays near where it was
								box.current?.focus({ preventScroll: true });
								onGone();
								onPress();
							}}
						>
							{label}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

/** Which way a page comes in: deeper, back out, or it was there. */
export type PhoneEnter = "forward" | "back" | undefined;

export function PhoneScreen({
	enter,
	children,
	...rest
}: {
	enter?: PhoneEnter;
	children: ReactNode;
	"data-testid"?: string;
}) {
	return (
		<main
			className={s.page}
			data-enter={enter}
			data-testid={rest["data-testid"]}
		>
			{children}
		</main>
	);
}

const places = new Map<string, number>();

/** A list that is where the person left it when they come back to its page. */
export function useKeptScroll(key: string): RefObject<HTMLDivElement | null> {
	const box = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const list = box.current;
		if (!list) return;
		list.scrollTop = places.get(key) ?? 0;
		const keep = () => places.set(key, list.scrollTop);
		list.addEventListener("scroll", keep, { passive: true });
		return () => list.removeEventListener("scroll", keep);
	}, [key]);
	return box;
}

const overTop = standsOver("--over-top");
export function PhoneBar({
	lead,
	title,
	sub,
	over = false,
	children,
}: {
	/** The button at the start: back, or the sidebar's. */
	lead?: ReactNode;
	title?: string | undefined;
	sub?: ReactNode;
	/** The page's list goes on under the bar: its parts are glass then, the buttons by `PhoneIconButton`'s `floats`. */
	over?: boolean;
	/** The buttons at the end. */
	children?: ReactNode;
}) {
	return (
		<header
			ref={over ? overTop : undefined}
			className={s.bar}
			data-over={over || undefined}
		>
			{lead}
			<div
				className={
					over && title !== undefined ? `${s.names} ${thickGlass}` : s.names
				}
			>
				{title !== undefined && <h1>{title}</h1>}
				{sub && <span>{sub}</span>}
			</div>
			{children}
		</header>
	);
}

/** A round button of 44px around one icon; `label` is its name. */
export function PhoneIconButton({
	label,
	floats,
	className,
	...rest
}: {
	label: string;
	/** Over a list: a round of glass. */
	floats?: boolean;
} & Omit<ComponentProps<"button">, "aria-label" | "type">) {
	return (
		<button
			type="button"
			aria-label={label}
			className={[s.icon, floats && glass, className].filter(Boolean).join(" ")}
			{...rest}
		/>
	);
}

/** The shared button at a finger's size. */
export function PhoneButton({ className, ...rest }: ButtonProps) {
	return (
		<Button
			className={className ? `${s.button} ${className}` : s.button}
			{...rest}
		/>
	);
}

/** How far a sheet's grip is drawn down before letting go closes the sheet. */
const DRAG_CLOSES = 80;

export interface PhoneSheetProps {
	title: string;
	onClose(): void;
	children: ReactNode;
	/** Which of its steps a sheet of several shows. */
	step?: string;
	"data-testid"?: string;
}

/** A sheet over the foot of the page. Its grip is drawn down to close it, as the phone's own sheets are. */
export function PhoneSheet({
	title,
	onClose,
	children,
	step,
	...rest
}: PhoneSheetProps) {
	const id = useId();
	const panel = useRef<HTMLDivElement>(null);
	const body = useRef<HTMLDivElement>(null);
	useStartsOver(body, step);
	const from = useRef<number | undefined>(undefined);
	const shown = useContext(Shown);
	const keyboard = useVisibleArea(panel);
	useLayoutEffect(() => {
		// over the keyboard the sheet is lower: what is typed into stays in sight
		if (keyboard) document.activeElement?.scrollIntoView({ block: "nearest" });
	}, [keyboard]);
	const drag = (event: PointerEvent, done: boolean) => {
		const sheet = panel.current;
		if (from.current === undefined || !sheet) return;
		const down = Math.max(0, event.clientY - from.current);
		sheet.style.translate = done ? "" : `0 ${down}px`;
		if (!done) return;
		from.current = undefined;
		if (down > DRAG_CLOSES) onClose();
	};
	return (
		<Dialog
			labelledBy={id}
			onClose={onClose}
			className={s.sheetDialog ?? ""}
			data-testid={rest["data-testid"]}
		>
			{/* the sheet itself takes the first focus: Safari rings a button that gets it after a tap */}
			<div
				ref={panel}
				className={`${s.sheet} ${thickGlass}`}
				tabIndex={-1}
				data-autofocus
			>
				<div
					className={s.grip}
					aria-hidden="true"
					onPointerDown={(event) => {
						from.current = event.clientY;
						event.currentTarget.setPointerCapture(event.pointerId);
					}}
					onPointerMove={(event) => drag(event, false)}
					onPointerUp={(event) => drag(event, true)}
					onPointerCancel={(event) => drag(event, true)}
				/>
				<div className={s.sheetHead}>
					<h2 id={id}>{title}</h2>
					<PhoneIconButton label="닫기" onClick={onClose}>
						<CloseIcon size={20} />
					</PhoneIconButton>
				</div>
				<div
					ref={body}
					className={s.sheetBody}
					tabIndex={step === undefined ? undefined : -1}
				>
					{children}
				</div>
			</div>
			{shown && <PhoneNotice {...shown} inSheet />}
		</Dialog>
	);
}

/** The sidebar of a phone's page: over the page, from its start edge. */
export function PhoneDrawer({
	title,
	onClose,
	children,
}: {
	title: string;
	onClose(): void;
	children: ReactNode;
}) {
	const id = useId();
	return (
		<Dialog
			labelledBy={id}
			onClose={onClose}
			className={s.drawerDialog ?? ""}
			data-testid="phone-drawer"
		>
			<div className={`${s.drawer} ${thickGlass}`} tabIndex={-1} data-autofocus>
				<h2 id={id} className={s.hidden}>
					{title}
				</h2>
				{children}
				{/* the dimmed page closes it for a finger; this one is for a keyboard and a screen reader */}
				<button type="button" className={s.drawerClose} onClick={onClose}>
					{title} 닫기
				</button>
			</div>
		</Dialog>
	);
}

const rowClass = (className?: string) =>
	className ? `${s.row} ${className}` : s.row;

/** One line of a sheet or the drawer. */
export function PhoneRow({
	icon,
	end,
	children,
	className,
	...rest
}: {
	icon?: ReactNode;
	/** What stands at the line's end (a count, a value). */
	end?: ReactNode;
} & ComponentProps<"button">) {
	return (
		<button type="button" className={rowClass(className)} {...rest}>
			{icon}
			<span className={s.rowText}>{children}</span>
			{end !== undefined && <span className={s.rowEnd}>{end}</span>}
		</button>
	);
}

/** Between two groups of lines in a sheet. */
export const PhoneRule = () => <hr className={s.rule} />;

/** A line that opens the phone's own picker (its photos, its camera); `label` is the field's name. */
export function PhoneFileRow({
	icon,
	label,
	accept,
	capture,
	multiple,
	onFiles,
	children,
}: {
	icon: ReactNode;
	label: string;
	accept: string;
	/** Straight to the camera. */
	capture?: "environment";
	multiple?: boolean;
	onFiles(files: File[]): void;
	children: ReactNode;
}) {
	return (
		<label className={s.row}>
			{icon}
			<span className={s.rowText}>{children}</span>
			<input
				type="file"
				className={s.hidden}
				accept={accept}
				capture={capture}
				multiple={multiple}
				aria-label={label}
				onChange={(event) => {
					const files = Array.from(event.currentTarget.files ?? []);
					event.currentTarget.value = "";
					if (files.length > 0) onFiles(files);
				}}
			/>
		</label>
	);
}

/** A line whose end is a control of its own. */
export function PhoneFieldRow({
	icon,
	name,
	children,
}: {
	icon: ReactNode;
	name: string;
	children: ReactNode;
}) {
	return (
		<div className={s.row}>
			{icon}
			<span>{name}</span>
			<div className={s.rowField}>{children}</div>
		</div>
	);
}

/** A question or a state in the middle of a phone's page: what it is, what to do. */
export function PhoneNote({
	title,
	role,
	children,
	...rest
}: {
	title?: string;
	role?: "status" | "alert";
	children?: ReactNode;
	"data-testid"?: string;
}) {
	return (
		<div className={s.note} role={role} data-testid={rest["data-testid"]}>
			{title && <h2>{title}</h2>}
			{children}
		</div>
	);
}

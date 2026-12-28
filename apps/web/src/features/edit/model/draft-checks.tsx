// The controls' side of the draft verdicts (#1534): a control names the commands its handler would send, built by
// the same builder, and gets back whether the daemon refuses them for this draft project and why. A refused control
// stays on screen dimmed (aria-disabled, the reason as its tooltip, as CapCut dims without text); pressing it sends
// nothing and shows the same reason in the editor's warning band.
import {
	type ButtonHTMLAttributes,
	createContext,
	type InputHTMLAttributes,
	type ReactNode,
	type SelectHTMLAttributes,
	useContext,
	useEffect,
	useState,
} from "react";
import { Store, useStore } from "@/shared/lib";
import { Select } from "@/shared/ui/Select.tsx";
import {
	caseCommands,
	type DraftCase,
	type DraftRefusal,
	type DraftVerdicts,
	draftCaseKey,
} from "./draft-verdicts.ts";
import type { DocumentEditor } from "./editor.ts";

const Context = createContext<{
	verdicts: DraftVerdicts;
	editor: DocumentEditor;
} | null>(null);

export function DraftChecksProvider({
	verdicts,
	editor,
	children,
}: {
	verdicts: DraftVerdicts;
	editor: DocumentEditor;
	children: ReactNode;
}) {
	return (
		<Context.Provider value={{ verdicts, editor }}>{children}</Context.Provider>
	);
}

export interface DraftChecks {
	/** The refusal of the case under this name, or null (not refused, not known yet, not a draft project). */
	refusal(name: string): DraftRefusal | null;
	/**
	 * For a control's handler: true when its case is refused, after showing the reason in the warning band. The
	 * handler then sends nothing.
	 */
	blocked(name: string): boolean;
}

const OPEN: DraftChecks = { refusal: () => null, blocked: () => false };

/**
 * Asks the daemon about each named case while the calling control is on screen. A case is the commands the control's
 * handler sends when pressed (null or [] when it has nothing to send now). Outside an editor (no provider) nothing
 * is asked and nothing is refused.
 */
export function useDraftChecks(cases: {
	readonly [name: string]: DraftCase;
}): DraftChecks {
	const ctx = useContext(Context);
	const list = Object.values(cases)
		.map(caseCommands)
		.filter((c) => c.length > 0);
	const keys = list.map(draftCaseKey).sort().join("\n");
	const verdicts = ctx?.verdicts;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `keys` is the cases' identity; `list` is a new array every render
	useEffect(() => verdicts?.want(list), [verdicts, keys]);
	useStore(verdicts?.store ?? NO_STORE);
	return ctx ? draftChecks(ctx.verdicts, ctx.editor, cases) : OPEN;
}

/** The checks of named cases against the verdicts now (the hook's answer, without React). */
export function draftChecks(
	verdicts: DraftVerdicts,
	editor: Pick<DocumentEditor, "refuse">,
	cases: { readonly [name: string]: DraftCase },
): DraftChecks {
	const refusal = (name: string) => verdicts.refusal(cases[name]);
	return {
		refusal,
		blocked: (name) => {
			const r = refusal(name);
			if (r) editor.refuse(r);
			return r !== null;
		},
	};
}

/**
 * One control's check (#1534): `asked` is what the control sends for the value it is asked about (a select's next
 * choice, a switch's other side), built by the builder its handler uses. `dimmed` goes on the control; its handler
 * calls `blocked()` first and sends nothing when it answers true (the reason is in the warning band then).
 */
export function useDraftCheck(
	asked: DraftCase,
	title?: string,
): {
	refusal: DraftRefusal | null;
	dimmed: ReturnType<typeof dimmedProps>;
	blocked(): boolean;
} {
	const checks = useDraftChecks({ asked });
	const refusal = checks.refusal("asked");
	return {
		refusal,
		dimmed: dimmedProps(refusal, title),
		blocked: () => checks.blocked("asked"),
	};
}

/**
 * A select whose choice sends `commandsOf(choice)`. In a CapCut draft project every other choice is asked about (a
 * select is a short menu): a refused choice is a disabled option with its reason, the others stay as they are, and
 * the editor's `apply` holds back a refused batch that is sent anyway.
 */
export function DraftSelect<T extends string>({
	value,
	choices,
	labelOf,
	commandsOf,
	onPick,
	asking,
	...rest
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange"> & {
	value: T;
	choices: readonly T[];
	labelOf: (choice: T) => string;
	commandsOf: (choice: T) => DraftCase;
	onPick: (choice: T) => void;
	/** Asks from the start, not from the first hover or focus (`useAskWhenNear`). */
	asking?: boolean;
}) {
	const near = useAskWhenNear(asking);
	const checks = useDraftChecks(
		Object.fromEntries(
			choices.map((c) => [
				c,
				c === value || !near.asking ? null : commandsOf(c),
			]),
		),
	);
	return (
		<Select
			{...rest}
			className={rest.className}
			{...near.props}
			value={value}
			onPick={(next) => onPick(next as T)}
		>
			{choices.map((c) => {
				const refusal = checks.refusal(c);
				return (
					<option
						key={c}
						value={c}
						disabled={refusal !== null}
						{...(refusal ? { title: refusal.reason } : {})}
					>
						{labelOf(c)}
					</option>
				);
			})}
		</Select>
	);
}

/**
 * A control with many choices (a select, the font list) asks about them only from the first time the pointer comes
 * over it or it takes focus (#1534): every choice is a case, and asking all of them for every selection and revision
 * made the common selections cost more than the rest of the inspector together. Until then nothing is dimmed and the
 * editor's hold-back and the commit guard still judge a pick. It stays asking while it is on screen.
 */
export function useAskWhenNear(from = false): {
	asking: boolean;
	props: { onPointerEnter(): void; onFocus(): void };
} {
	const [asking, setAsking] = useState(from);
	const start = () => {
		if (!asking) setAsking(true);
	};
	return { asking, props: { onPointerEnter: start, onFocus: start } };
}

/**
 * A checkbox whose change sends `commandsOf(checked)`. In a CapCut draft project it is asked about the other side
 * and dimmed when that is refused; a change then shows the reason instead of calling `onCheck`.
 */
export function DraftCheckbox({
	checked,
	commandsOf,
	onCheck,
	title,
	...rest
}: Omit<
	InputHTMLAttributes<HTMLInputElement>,
	"type" | "checked" | "onChange" | "onToggle"
> & {
	checked: boolean;
	commandsOf: (on: boolean) => DraftCase;
	onCheck: (on: boolean) => void;
}) {
	const check = useDraftCheck(commandsOf(!checked), title);
	return (
		<input
			{...rest}
			{...(title !== undefined ? { title } : {})}
			type="checkbox"
			checked={checked}
			{...check.dimmed}
			onChange={(e) => {
				if (!check.blocked()) onCheck(e.currentTarget.checked);
			}}
		/>
	);
}

/**
 * A plain button whose press sends `commands` (through `onPress`). In a CapCut draft project it is asked about while
 * on screen and dimmed when refused; a press then shows the reason instead of calling `onPress`.
 */
export function DraftButton({
	commands,
	onPress,
	title,
	...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "type"> & {
	/**
	 * The very batch `onPress` sends, built by the same builder: `blocked()` gates the press on this case's answer,
	 * so any other batch here would hold back a press the daemon might write (a value the person picks freely is
	 * not a button: dim it with `dimmedProps` and let the editor's exact-batch hold-back judge what it sends).
	 */
	commands: DraftCase;
	onPress: () => void;
}) {
	const checks = useDraftChecks({ press: commands });
	return (
		<button
			type="button"
			{...rest}
			{...dimmedProps(checks.refusal("press"), title)}
			onClick={() => {
				if (!checks.blocked("press")) onPress();
			}}
		/>
	);
}

/** The attributes of a dimmed control: aria-disabled with the reason as its tooltip; none when not refused. */
export function dimmedProps(
	refusal: DraftRefusal | null,
	title?: string,
): {
	"aria-disabled"?: true;
	title?: string;
	"data-draft-refused"?: string;
} {
	if (!refusal) return title === undefined ? {} : { title };
	return {
		"aria-disabled": true,
		title: refusal.reason,
		"data-draft-refused": refusal.code,
	};
}

const NO_STORE = new Store<number>(0);

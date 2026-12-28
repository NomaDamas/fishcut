// One step of 만들기. Only the step the person can do now (or opened by hand) is open; every other step is one line:
// its number, its name and its state (what it made, "나레이션 뒤" when it waits for an earlier step, "아직 없음").
// A finished step opens again from its head, and so does one that waits. Which step is open is decided in
// ShortSteps (the first step that is not finished and not waiting, unless the person picked another).
// A folded step keeps its body mounted and hidden (`hidden`: out of the accessibility tree and the Tab order), so what
// the person typed, picked or opened inside it is still there when it opens again (#1736).
import {
	type ReactNode,
	startTransition,
	useEffect,
	useLayoutEffect,
	useRef,
} from "react";
import { CheckIcon } from "@/shared/ui";

/** What a step is in: finished, waiting for an earlier step, not finished and ready, or finished once but now off. */
export type StepStatus = "done" | "blocked" | "todo" | "stale";

export interface StepProps {
	n: number;
	id: string;
	title: string;
	status: StepStatus;
	/** What the folded head says: a finished step's summary (e.g. "6줄"), else what it waits for or lacks. */
	state: string;
	/** The step is open (the current one, or the one the person opened). */
	open: boolean;
	/** The person opened or worked in this step: it stays open until the current step changes (screen: until picked away). */
	picked: boolean;
	onActivate(id: string | null): void;
	children: ReactNode;
}

export function Step({
	n,
	id,
	title,
	status,
	state,
	open,
	picked,
	onActivate,
	children,
}: StepProps) {
	const done = status === "done";
	const ref = useRef<HTMLElement>(null);
	const head = useRef<HTMLButtonElement>(null);
	// a step that folds while focus is inside it (the save button of the step just finished) hands focus to its own
	// head instead of dropping it on the page
	useLayoutEffect(() => {
		const el = ref.current;
		if (
			!open &&
			el?.contains(document.activeElement) &&
			document.activeElement !== head.current
		)
			head.current?.focus({ preventScroll: true });
	}, [open]);
	// a step that opens scrolls just far enough to show all of it, never past its own top: in a low panel the finished
	// steps above it go out of view and its input is where the person looks (#1736)
	useEffect(() => {
		const el = ref.current;
		const body = el?.closest<HTMLElement>(".short-steps-body");
		if (!open || !el || !body) return;
		const at = el.getBoundingClientRect();
		const view = body.getBoundingClientRect();
		const delta = Math.min(at.top - view.top, at.bottom - view.bottom + 12);
		if (delta > 0) body.scrollTop += delta;
	}, [open]);
	return (
		<section
			ref={ref}
			className={`step is-${status}${open ? "" : " is-folded"}`}
			data-testid={`step-${id}`}
			data-done={done ? "1" : "0"}
			data-status={status}
			data-open={open ? "1" : "0"}
			// Activate on click, not on press: folding the step above on press would move the button away from
			// under the pointer before the click lands. Keyboard focus activates too.
			// The update waits (a transition) until the click is through: React draws an update from a capture handler
			// before the click's own handlers run, and that draw sets a checkbox back to its old value, so its first
			// click in a step that is not picked yet would change nothing.
			onClickCapture={(e) => {
				if (!picked && !(e.target as Element).closest(".step-head"))
					startTransition(() => onActivate(id));
			}}
			onFocusCapture={(e) => {
				const target = e.target as Element;
				if (
					!picked &&
					!target.closest(".step-head") &&
					target.matches(":focus-visible")
				)
					onActivate(id);
			}}
		>
			<h3>
				<button
					type="button"
					ref={head}
					className="step-head"
					aria-expanded={open}
					aria-controls={`step-${id}-body`}
					data-testid={`step-${id}-toggle`}
					onClick={() => onActivate(open ? null : id)}
				>
					<span className="step-n">{done ? <CheckIcon size={11} /> : n}</span>
					<span className="step-title">{title}</span>
					{open || !state ? null : (
						<span
							className="step-summary"
							data-testid={`step-${id}-summary`}
							data-status={status}
						>
							{state}
						</span>
					)}
				</button>
			</h3>
			<div className="step-body" id={`step-${id}-body`} hidden={!open}>
				{children}
			</div>
		</section>
	);
}

// A press may take its own button away (「검색 지우기」, the last 「더 보기」, 「이 말 빼기」), most after the daemon has
// answered, and a card leaves when it is taken out of 보관함 or a read no longer has it. The focus then goes somewhere
// instead of nowhere: from a card that left to the same control of the next card, else of the one before; else to the
// card `data-then` and `data-then-at` of the button name; else to `fallback`. A press or words picked anywhere else in
// the window lets go of the control: what a person does there is not taken from them.
import { type FocusEvent, useEffect, useRef } from "react";

/** The card a control is in, and the cards of its kind as they were while it was on screen. */
interface Spot {
	kind: string;
	id: string;
	ids: string[];
}

const cardsOf = (kind: string) =>
	new Map(
		[
			...document.querySelectorAll<HTMLElement>(
				`[data-testid="${kind}"][data-id]`,
			),
		].map((card) => [card.dataset.id ?? "", card]),
	);

function spotOf(control: HTMLElement): Spot | undefined {
	const card = control.closest<HTMLElement>("[data-id]");
	const kind = card?.dataset.testid;
	const id = card?.dataset.id;
	return kind && id ? { kind, id, ids: [...cardsOf(kind).keys()] } : undefined;
}

/** Where the focus goes when the card of `spot` left; undefined while it is there, null with no card left. */
function besideOf(spot: Spot, was: HTMLElement) {
	const cards = cardsOf(spot.kind);
	if (cards.has(spot.id)) return undefined;
	const at = spot.ids.indexOf(spot.id);
	const near = [
		...spot.ids.slice(at + 1),
		...spot.ids.slice(0, at).reverse(),
	].find((id) => cards.has(id));
	const card = near === undefined ? undefined : cards.get(near);
	const { testid } = was.dataset;
	return (
		(testid && card?.querySelector<HTMLElement>(`[data-testid="${testid}"]`)) ||
		card?.querySelector<HTMLElement>("a, button") ||
		null
	);
}

export function useKeptFocus(fallback: () => HTMLElement | null) {
	const last = useRef<HTMLElement | null>(null);
	const spot = useRef<Spot | undefined>(undefined);
	useEffect(() => {
		const was = last.current;
		if (!was) return;
		if (was.isConnected) {
			spot.current = spotOf(was);
			return;
		}
		last.current = null;
		const now = document.activeElement;
		if (now && now !== document.body) return;
		let to = spot.current && besideOf(spot.current, was);
		if (to === undefined) {
			const { then, thenAt } = was.dataset;
			to = then
				? document
						.querySelectorAll(then)
						[Number(thenAt)]?.querySelector<HTMLElement>("a, button")
				: undefined;
		}
		(to ?? fallback())?.focus({ preventScroll: true });
	});
	useEffect(() => {
		const press = (event: Event) => {
			if (!last.current?.contains(event.target as Node)) last.current = null;
		};
		const pick = () => {
			if (getSelection()?.isCollapsed === false) last.current = null;
		};
		document.addEventListener("pointerdown", press, true);
		document.addEventListener("selectionchange", pick);
		return () => {
			document.removeEventListener("pointerdown", press, true);
			document.removeEventListener("selectionchange", pick);
		};
	}, []);
	return {
		onFocus: (event: FocusEvent) => {
			last.current = event.target as HTMLElement;
			spot.current = spotOf(last.current);
		},
	};
}

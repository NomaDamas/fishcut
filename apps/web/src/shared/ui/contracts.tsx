import {
	forwardRef,
	type HTMLAttributes,
	type ReactNode,
	type Ref,
	useEffect,
	useRef,
} from "react";

interface LabelledProps extends HTMLAttributes<HTMLElement> {
	ariaLabel: string;
	children: ReactNode;
}

/** Shared toolbar semantics. Visual layout remains owned by the caller's CSS module or screen stylesheet. */
export function Toolbar({ ariaLabel, children, ...rest }: LabelledProps) {
	return (
		<div {...rest} role="toolbar" aria-label={ariaLabel}>
			{children}
		</div>
	);
}

/** A labelled editor surface such as the media, inspector or preview panel. `ref` gives the page the panel's element. */
export function ActionPanel({
	ariaLabel,
	children,
	...rest
}: LabelledProps & { ref?: Ref<HTMLElement> }) {
	return (
		<section {...rest} aria-label={ariaLabel}>
			{children}
		</section>
	);
}

export interface CollectionProps extends Omit<LabelledProps, "ariaLabel"> {
	ariaLabel: string;
	multiple?: boolean;
	as?: "div" | "ul";
}

/** Collection contract shared by media, search and future asset lists. */
export const Collection = forwardRef<HTMLDivElement, CollectionProps>(
	function Collection(
		{
			ariaLabel,
			multiple = false,
			children,
			as = "div",
			...rest
		}: CollectionProps,
		ref,
	) {
		const props = {
			...rest,
			role: "listbox" as const,
			tabIndex: 0,
			"aria-label": ariaLabel,
			...(multiple ? { "aria-multiselectable": true } : {}),
		};
		if (as === "ul") return <ul {...props}>{children}</ul>;
		return (
			<div ref={ref} {...props}>
				{children}
			</div>
		);
	},
);

export interface GridProps extends Omit<LabelledProps, "ariaLabel"> {
	ariaLabel: string;
}

/**
 * Positioned editor grid contract. Timeline coordinates stay in the timeline domain module. A div, since a section
 * cannot take the grid role; it holds only rows, the caller's toolbars and status lines sit beside it (#1700).
 */
export function Grid({ ariaLabel, children, ...rest }: GridProps) {
	const props = {
		...rest,
		role: "grid" as const,
		tabIndex: -1,
		"aria-label": ariaLabel,
	};
	return <div {...props}>{children}</div>;
}

export function LiveAnnouncer({
	message,
	...rest
}: Omit<HTMLAttributes<HTMLSpanElement>, "children"> & { message: string }) {
	return (
		<span {...rest} role="status" aria-live="polite">
			{message}
		</span>
	);
}

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface FocusScopeProps {
	children: ReactNode;
	/** Trap Tab within the scope. */
	contain?: boolean;
	/** Focus the first marked or focusable child on mount. */
	autoFocus?: boolean;
	className?: string;
}

/** Focus ownership for panels that open from an editor action and restore the opener on close. */
export function FocusScope({
	children,
	contain = true,
	autoFocus = true,
	className,
}: FocusScopeProps) {
	const ref = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const scope = ref.current;
		const opener =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		if (!scope) return;
		if (autoFocus) {
			(
				scope.querySelector<HTMLElement>("[data-autofocus]") ??
				scope.querySelector<HTMLElement>(FOCUSABLE)
			)?.focus();
		}
		return () => {
			if (opener?.isConnected) opener.focus({ preventScroll: true });
		};
	}, [autoFocus]);

	const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		if (!contain || event.key !== "Tab" || !ref.current) return;
		const items = [
			...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE),
		].filter((element) => element.getClientRects().length > 0);
		const first = items[0];
		const last = items.at(-1);
		if (!first || !last) return;
		const active = document.activeElement;
		if (
			event.shiftKey &&
			(active === first || !items.includes(active as HTMLElement))
		) {
			event.preventDefault();
			last.focus();
		} else if (
			!event.shiftKey &&
			(active === last || !items.includes(active as HTMLElement))
		) {
			event.preventDefault();
			first.focus();
		}
	};

	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset would add form semantics; this wrapper only owns keyboard focus.
		<div
			ref={ref}
			className={className}
			data-focus-scope
			role="group"
			tabIndex={-1}
			onKeyDown={onKeyDown}
		>
			{children}
		</div>
	);
}

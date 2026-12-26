/** The nearest shell a popup is drawn in. Native dialogs and the full-screen preview (`data-popup-layer`, #2283) occupy the
 * top layer: a popup outside them would be behind them. Without one the popup goes to the page's body. */
export function popupLayer(opener: Element | null): HTMLElement | undefined {
	return (
		opener?.closest<HTMLElement>(
			"dialog[open], [data-popup-layer], .settings-view, .mac-window, .studio-app",
		) ?? undefined
	);
}

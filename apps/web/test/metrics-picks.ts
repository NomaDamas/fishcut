// The presses of the 지표 screen that browser tests share: a channel button (its id, or "all") and a tone button.
import type { Page } from "playwright";

export const pickChannel = (page: Page, id: string): Promise<void> =>
	page.getByTestId(`metrics-channel-${id}`).click();

export const pickTone = (
	page: Page,
	tone: "low" | "middle" | "high",
): Promise<void> => page.getByTestId(`metrics-tone-${tone}`).click();

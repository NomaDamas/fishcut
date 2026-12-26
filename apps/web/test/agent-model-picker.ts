import type { Locator } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";

/**
 * Choose the exact provider/model through the same searchable picker as the user. The closed picker gives the focus back
 * to its button a frame later, or when the choice is saved if the button was off meanwhile, and a key sent to another
 * field before that would open the picker again: wait for it.
 */
export async function chooseAgentModel(trigger: Locator, modelId: string) {
	if ((await trigger.getAttribute("aria-expanded")) !== "true")
		await trigger.click();
	await trigger
		.page()
		.getByRole("listbox")
		.locator(`[role="option"][data-model-id=${JSON.stringify(modelId)}]`)
		.click();
	await until(
		() =>
			trigger.evaluate(
				(button) =>
					button === document.activeElement &&
					!(button as HTMLButtonElement).disabled,
			),
		"the focus back on the model picker",
	);
}

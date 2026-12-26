import { expect } from "bun:test";
import { join } from "node:path";
import type { Page, Request } from "playwright";

/** Exercise a real Pi journal served by the existing editor's isolated completion endpoint. */
export async function checkConversationHistory(
	first: Page,
	other: Page,
	dashboard: Page,
	projectId: string,
	prompt: string,
	reply: string,
	out: string,
	finishReply: () => void,
) {
	const panel = first.getByTestId("ai-dock");
	const field = panel.getByRole("textbox", { name: "프롬프트" });
	const list = panel.getByTestId("agent-conversation-history");
	const history = panel.getByRole("button", { name: "대화 기록", exact: true });
	const secondPrompt = `두 번째 제목: ${prompt}`;
	const thirdPrompt = `이전 대화에 이어서: ${prompt}`;
	const originalURL = first.url();
	await field.fill("원래 대화에 쓰던 초안");
	const [made] = await Promise.all([
		first.waitForResponse(
			(r) =>
				new URL(r.url()).pathname ===
					`/api/projects/${projectId}/agent/conversations` &&
				r.request().method() === "POST",
		),
		panel.getByRole("button", { name: "새 대화", exact: true }).click(),
	]);
	expect(made.ok()).toBe(true);
	const thread = (await made.json()).agent.conversation_id;
	expect(typeof thread).toBe("string");
	expect(thread).not.toBe("default");
	const current = panel.locator(
		`[data-testid="agent-conversation-nav"][data-conversation-id="${thread}"]`,
	);
	await current.waitFor();
	expect(await field.inputValue()).toBe("");
	await field.fill(secondPrompt);
	const [secondSent] = await Promise.all([
		first.waitForResponse((r) =>
			new URL(r.url()).pathname.endsWith("/agent/prompt"),
		),
		field.press("Enter"),
	]);
	expect(secondSent.ok()).toBe(true);
	expect(new URL(secondSent.url()).searchParams.get("conversation")).toBe(
		thread,
	);
	await panel.getByRole("log").getByText(reply, { exact: true }).waitFor();
	expect(
		await panel.getByRole("log").getByText(prompt, { exact: true }).count(),
	).toBe(0);
	await field.fill("두 번째 대화에 쓰던 초안");
	await first.getByTestId("ai-dock-toggle").click();
	await field.waitFor({ state: "hidden" });
	await first.getByTestId("ai-dock-toggle").click();
	await current.waitFor();
	expect(await field.inputValue()).toBe("두 번째 대화에 쓰던 초안");
	await history.click();
	const old = list.locator('[data-conversation-id="default"]');
	await old.getByText(prompt, { exact: true }).waitFor();
	expect(await old.locator("time").getAttribute("datetime")).toBeTruthy();
	expect(
		await list
			.locator(`[data-conversation-id="${thread}"]`)
			.getAttribute("aria-current"),
	).toBe("true");
	await old.click();
	await panel.getByRole("log").getByText(prompt, { exact: true }).waitFor();
	expect(await field.inputValue()).toBe("원래 대화에 쓰던 초안");
	await field.fill(thirdPrompt);
	const [thirdSent] = await Promise.all([
		first.waitForResponse((r) =>
			new URL(r.url()).pathname.endsWith("/agent/prompt"),
		),
		field.press("Enter"),
	]);
	expect(thirdSent.ok()).toBe(true);
	expect(
		new URL(thirdSent.url()).searchParams.get("conversation") ?? "default",
	).toBe("default");
	await panel
		.getByRole("log")
		.getByText(thirdPrompt, { exact: true })
		.waitFor();
	expect(
		await panel
			.getByRole("log")
			.getByText(secondPrompt, { exact: true })
			.count(),
	).toBe(0);
	await history.click();
	await list.locator(`[data-conversation-id="${thread}"]`).click();
	await current.waitFor();
	await panel
		.getByRole("log")
		.getByText(secondPrompt, { exact: true })
		.waitFor();
	expect(await field.inputValue()).toBe("두 번째 대화에 쓰던 초안");
	expect(
		await panel
			.getByRole("log")
			.getByText(thirdPrompt, { exact: true })
			.count(),
	).toBe(0);
	expect(first.url()).toBe(originalURL);
	const holdPrompt = `다른 대화에서 읽는 동안: ${prompt}`;
	await field.fill(holdPrompt);
	await field.press("Enter");
	await panel.getByRole("button", { name: "중지", exact: true }).waitFor();
	await history.click();
	await list.locator('[data-conversation-id="default"]').click();
	const otherRunning = panel.getByText("이 영상의 다른 대화에서 응답 중", {
		exact: true,
	});
	await otherRunning.waitFor();
	await field.fill("읽는 동안 작성할 수 있는 초안");
	expect(
		await panel.getByRole("button", { name: "전송", exact: true }).isDisabled(),
	).toBe(true);
	expect(
		await panel
			.getByRole("button", { name: "새 대화", exact: true })
			.isDisabled(),
	).toBe(true);
	expect(
		await panel.getByRole("button", { name: "중지", exact: true }).count(),
	).toBe(0);
	let attemptedSend = 0;
	const countSend = (r: Request) => {
		if (new URL(r.url()).pathname.endsWith("/agent/prompt")) attemptedSend++;
	};
	first.on("request", countSend);
	await field.press("Enter");
	finishReply();
	await otherRunning.waitFor({ state: "hidden" });
	first.off("request", countSend);
	expect(attemptedSend).toBe(0);
	expect(
		await panel.getByRole("button", { name: "전송", exact: true }).isEnabled(),
	).toBe(true);
	expect(await field.inputValue()).toBe("읽는 동안 작성할 수 있는 초안");
	const otherPanel = other.getByTestId("ai-dock");
	const otherPrompt = `다른 영상의 이야기: ${prompt}`;
	const otherField = otherPanel.getByRole("textbox", { name: "프롬프트" });
	await otherField.fill(otherPrompt);
	await otherField.press("Enter");
	await otherPanel.getByRole("log").getByText(reply, { exact: true }).waitFor();
	await history.click();
	await list.getByText(secondPrompt, { exact: true }).waitFor();
	expect(await list.getByText(otherPrompt, { exact: true }).count()).toBe(0);
	await panel.screenshot({
		path: join(out, "editor-conversation-history.png"),
	});
	await history.click();
	const home = dashboard.getByTestId("ai-dock");
	const [all] = await Promise.all([
		dashboard.waitForResponse(
			(r) => new URL(r.url()).pathname === "/api/agent/conversations",
		),
		home.getByRole("button", { name: "대화 기록", exact: true }).click(),
	]);
	expect(all.ok()).toBe(true);
	const selection = home
		.getByTestId("agent-conversation-history")
		.locator(`[data-conversation-id="${thread}"]`);
	await selection.getByText(secondPrompt, { exact: true }).waitFor();
	await home
		.getByTestId("agent-conversation-history")
		.getByText(otherPrompt, { exact: true })
		.waitFor();
	await home.screenshot({
		path: join(out, "dashboard-conversation-history.png"),
	});
	const homeURL = dashboard.url();
	await selection.click();
	await home
		.getByRole("log")
		.getByText(secondPrompt, { exact: true })
		.waitFor();
	expect(
		await home
			.getByRole("combobox", { name: "영상", exact: true })
			.inputValue(),
	).toBe(projectId);
	expect(dashboard.url()).toBe(homeURL);
}

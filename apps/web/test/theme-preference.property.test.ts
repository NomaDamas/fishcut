import { expect, test } from "bun:test";
import { initTheme, themeStore } from "../src/shared/lib/theme.ts";

// 80ba19407: a new profile follows the system; explicit appearance survives startup.
// V1 #804, df92a8492: boot must tell the desktop window its saved preference, even when it differs from macOS.
test("each combination of saved and system appearance reaches both the document and the native window on startup", () => {
	const names = ["window", "document", "localStorage", "matchMedia"] as const;
	const original = new Map(
		names.map((name) => [
			name,
			Object.getOwnPropertyDescriptor(globalThis, name),
		]),
	);
	const previous = themeStore.get();
	try {
		for (const scheme of ["light", "dark"])
			for (const saved of ["light", "dark", "system", null]) {
				const dataset: Record<string, string> = {};
				const native: string[] = [];
				Object.defineProperties(globalThis, {
					window: {
						configurable: true,
						value: {
							fishcutDesktop: {
								platform: "darwin",
								setTheme: (p: string) => native.push(p),
							},
						},
					},
					document: {
						configurable: true,
						value: { documentElement: { dataset } },
					},
					localStorage: {
						configurable: true,
						value: {
							getItem: (key: string) =>
								key === "fishcut-theme" ? saved : null,
						},
					},
					matchMedia: {
						configurable: true,
						value: () => ({
							matches: scheme === "dark",
							addEventListener() {},
						}),
					},
				});
				initTheme();
				const preference = saved ?? "system";
				expect(dataset.theme).toBe(
					preference === "system" ? scheme : preference,
				);
				expect(native).toEqual([preference]);
			}
	} finally {
		for (const name of names) {
			const descriptor = original.get(name);
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
		themeStore.set(previous);
	}
});

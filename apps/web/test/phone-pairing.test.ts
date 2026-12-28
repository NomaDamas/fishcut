import { describe, expect, test } from "bun:test";
import { newSegmentId } from "../src/features/edit/lib/commands.ts";
import { parsePhoneRoute } from "../src/pages/editor/ui/PhonePage.tsx";
import { workspaceUrl } from "../src/pages/settings/ui/PhoneSection.tsx";
import { daemon } from "../src/shared/api/daemon.ts";
import { canManagePhones } from "../src/shared/lib/settings-nav.ts";

describe("phone pairing", () => {
	test("workspace QR accepts only a configured HTTPS origin", () => {
		expect(workspaceUrl("https://workspace.example.ts.net:444")).toBe(
			"https://workspace.example.ts.net:444/",
		);
		for (const value of [
			null,
			"not-an-origin",
			"http://192.168.0.12",
			"https://host/launch?key=sample",
			"https://fishcut-fixture:test-only@workspace.invalid/",
			"https://host/#/pair/sample",
		])
			expect(workspaceUrl(value)).toBeNull();
	});
	test("only project-pinned tickets open a phone connection", () => {
		const key = "ab".repeat(32);
		expect(parsePhoneRoute(`#/pair/%ED%8E%B8%EC%A7%91%201/${key}`)).toEqual({
			projectId: "편집 1",
			ticket: key,
		});
		expect(parsePhoneRoute("#/p/%ED%8E%B8%EC%A7%91%201")?.projectId).toBe(
			"편집 1",
		);
		for (const hash of [
			`#/pair/${key}`,
			`#/pair/%C2/${key}`,
			"#/p/%",
			`#/pair/%2e%2e/${key}`,
			"#/pair/id/not-a-ticket",
		])
			expect(parsePhoneRoute(hash)).toBeNull();
	});
	test("phone filter requests keep the project and LUT path encoded separately", () => {
		const path = "Cache/따뜻한 색 & 밝기.cube";
		const url = new URL(
			daemon.projectLutUrl("project/1", path),
			"http://phone.test",
		);
		expect(url.pathname).toBe("/api/projects/project%2F1/luts/file");
		expect(url.searchParams.get("path")).toBe(path);
	});
	test("only a local workspace offers device management", () => {
		for (const hostname of ["127.0.0.1", "localhost", "[::1]"]) {
			expect(canManagePhones({ hostname, pathname: "/" })).toBe(true);
			expect(canManagePhones({ hostname, pathname: "/phone/" })).toBe(false);
		}
		for (const hostname of [
			"192.168.0.4",
			"fishcut.tail.example",
			"localhost.example",
		])
			expect(canManagePhones({ hostname, pathname: "/" })).toBe(false);
	});
	test("split IDs also work on HTTP origins without randomUUID", () => {
		const original = Object.getOwnPropertyDescriptor(crypto, "randomUUID");
		Object.defineProperty(crypto, "randomUUID", {
			configurable: true,
			value: undefined,
		});
		try {
			expect(newSegmentId()).toMatch(/^seg_[a-f0-9]{8}$/);
		} finally {
			if (original) Object.defineProperty(crypto, "randomUUID", original);
			else Reflect.deleteProperty(crypto, "randomUUID");
		}
	});
});

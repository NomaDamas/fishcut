import { describe, expect, test } from "bun:test";
import { compoundDocument } from "../test/fixtures/compound-document.ts";
import { assetUseCounts } from "./index.ts";

describe("timeline asset indexes", () => {
	test("counts direct and nested compound uses once", () => {
		const counts = assetUseCounts(compoundDocument());
		expect(counts.get("asset-compound")).toBe(1);
		expect(counts.get("asset-inner-a")).toBe(1);
		expect(counts.get("asset-inner-b")).toBe(1);
		expect(counts.get("asset-inner-sound")).toBe(1);
		expect(counts.get("asset-inner-text")).toBe(1);
	});
});

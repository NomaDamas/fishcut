import { expect, test } from "bun:test";
import { CORE_PACKAGE } from "../index.ts";

test("packages/core is wired into the current workspace and `bun test packages/core` finds it", () => {
	expect(CORE_PACKAGE).toBe("@fishcut/core");
});

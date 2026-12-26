// The 분석 작업면 remembers its 분석 모델 and 전사 per project (#2198) in this device's view settings: another project
// starts from the first choice, and a value that is not what was written reads as the first choice.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	FIRST_CHOICE,
	readAnalysisChoice,
	writeAnalysisChoice,
} from "../src/widgets/reference/lib/analysis-choice.ts";

const memory = new Map<string, string>();
const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
	memory.clear();
	Object.defineProperty(globalThis, "localStorage", {
		value: {
			getItem: (k: string) => memory.get(k) ?? null,
			setItem: (k: string, v: string) => void memory.set(k, v),
			removeItem: (k: string) => void memory.delete(k),
		},
		configurable: true,
	});
});
afterEach(() => {
	if (had) Object.defineProperty(globalThis, "localStorage", had);
	else Reflect.deleteProperty(globalThis, "localStorage");
});

test("a project keeps its own model and 전사; another project starts from 기본 with 전사 on (#2420)", () => {
	expect(readAnalysisChoice("p1")).toEqual({ model: "", transcript: true });
	expect(FIRST_CHOICE.transcript).toBe(true);
	writeAnalysisChoice("p1", {
		model: "fake-reference-model",
		transcript: true,
	});
	expect(readAnalysisChoice("p1")).toEqual({
		model: "fake-reference-model",
		transcript: true,
	});
	expect(readAnalysisChoice("p2")).toEqual(FIRST_CHOICE);
});

test("a person's off choice for 전사 is kept for that project only (#2420)", () => {
	writeAnalysisChoice("p1", { model: "", transcript: false });
	expect(readAnalysisChoice("p1")).toEqual({ model: "", transcript: false });
	expect(readAnalysisChoice("p2")).toEqual({ model: "", transcript: true });
});

test("a broken or partial value reads as the first choice for what it lacks", () => {
	memory.set("fishcut.reference-analysis.p1", "{not json");
	expect(readAnalysisChoice("p1")).toEqual(FIRST_CHOICE);
	memory.set(
		"fishcut.reference-analysis.p1",
		JSON.stringify({ transcript: "yes", model: 3 }),
	);
	expect(readAnalysisChoice("p1")).toEqual(FIRST_CHOICE);
	memory.set(
		"fishcut.reference-analysis.p1",
		JSON.stringify({ transcript: false }),
	);
	expect(readAnalysisChoice("p1")).toEqual({ model: "", transcript: false });
	memory.set("fishcut.reference-analysis.p1", JSON.stringify({ model: "m" }));
	expect(readAnalysisChoice("p1")).toEqual({ model: "m", transcript: true });
});

// WhatFontIs font recognition (capability font_recognition, 단어장 "폰트 식별"). POST {base}/api2/ as a form with the
// key in the body (API_KEY), the image as base64 (IMAGEBASE64=1, urlimagebase64), limit and mode; the answer is a JSON
// array of {title, url, type: "Free"|"Commercial", ...}. Shape from https://www.whatfontis.com/API-identify-fonts-from-image.html
// (API 2.2, read 2026-11-15). The service gives 200 identifications a day per key for free; more needs a paid plan,
// so the provider is paid and only a job that named its model (RunContext.allowPaid) may call it. The image leaves
// this machine; the job says so before the call. Not yet run against the live service (no key here).
import { readFileSync } from "node:fs";
import { ApiProvider } from "../api.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { answerJson } from "../external.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import {
	checkFontImage,
	FONT_CANDIDATE_LIMIT,
	type FontCandidate,
	type FontRecognition,
	type FontRecognitionRequest,
	type FontRecognitionResult,
} from "./types.ts";

export const WHATFONTIS_ID = "whatfontis";

/** WhatFontIs answers in a JSON array; anything else is bad_result (the call counted against the quota). */
export function readCandidates(raw: unknown): FontCandidate[] {
	if (!Array.isArray(raw))
		throw new ProviderError(
			"bad_result",
			"whatfontis answered with something that is not a list (the call counted, so it is not repeated)",
		);
	return raw.flatMap((v): FontCandidate[] => {
		const x = (typeof v === "object" && v !== null ? v : {}) as Record<
			string,
			unknown
		>;
		const name = typeof x.title === "string" ? x.title.trim() : "";
		if (!name) return [];
		return [
			{
				name,
				license:
					x.type === "Free"
						? "free"
						: x.type === "Commercial"
							? "commercial"
							: "unknown",
				url:
					typeof x.url === "string" && /^https?:\/\//.test(x.url)
						? x.url
						: null,
			},
		];
	});
}

export class WhatFontIsProvider extends ApiProvider implements FontRecognition {
	readonly id = WHATFONTIS_ID;
	readonly label = "WhatFontIs";
	readonly description =
		"WhatFontIs 서비스로 폰트 식별을 합니다. 하루 200건까지 무료입니다.";
	readonly capabilities = [CAPABILITIES.fontRecognition];
	readonly keyName = "WHATFONTIS_API_KEY";
	readonly paid = true;
	protected override readonly defaultBaseUrl = "https://www.whatfontis.com";

	async identify(
		req: FontRecognitionRequest,
		ctx: RunContext,
	): Promise<FontRecognitionResult> {
		checkFontImage(req.image);
		const image = readFileSync(req.image).toString("base64");
		const mode = req.model.params.mode === "pro" ? "pro" : "fast";
		const res = await this.send("/api2/", ctx, (key) => ({
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				API_KEY: key,
				IMAGEBASE64: "1",
				urlimagebase64: image,
				NOTTEXTBOXSDETECTION: "0",
				FREEFONTS: "0",
				limit: String(FONT_CANDIDATE_LIMIT),
				mode,
			}).toString(),
		}));
		const raw = await answerJson(res, "bad_result", {
			bad: "whatfontis answered with something that is not JSON (the call counted, so it is not repeated)",
			lost: "the connection to whatfontis ended before its whole answer arrived (the call counted, so it is not repeated)",
		});
		return { candidates: readCandidates(raw) };
	}
}

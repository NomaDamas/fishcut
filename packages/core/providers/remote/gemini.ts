// Gemini image generation, "Nano Banana" (capability image_generation), through the Gemini API (#2421).
// POST {base}/v1beta/interactions with `x-goog-api-key` (header only, never `?key=`) and `Api-Revision`; the answer is
// {status, steps: [{type: "model_output", content: [{type: "image", data}]}]} and the first image is written to the
// requested file. Request and answer shape from https://ai.google.dev/gemini-api/docs/image-generation and
// https://ai.google.dev/api/interactions-api (read 2026-12-21). Not yet run against the live service: the one real paid
// call waits for the person's request (docs/decisions.md 2026-12-21).
import { writeFileSync } from "node:fs";
import { ApiProvider } from "../api.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { safeExternalText } from "../error-text.ts";
import { answerJson } from "../external.ts";
import type {
	ImageGeneration,
	ImageRequest,
	ImageResult,
} from "../image/types.ts";
import { ProviderError, type RunContext } from "../provider.ts";

/** The API revision every REST example of the docs sends (the Interactions API is versioned by this header). */
export const GEMINI_API_REVISION = "2026-05-20";

/** Said after every failure that comes after the service took the request: the call may be billed, so nothing is repeated. */
const BILLED_NOTE =
	"the call may have been billed, so it is not repeated" as const;

interface Block {
	readonly type?: unknown;
	readonly data?: unknown;
	readonly text?: unknown;
}
interface Step {
	readonly type?: unknown;
	readonly content?: unknown;
}

/** Every content block of the answer's `model_output` steps, in order. */
function outputBlocks(answer: unknown): Block[] {
	const steps = (answer as { steps?: unknown } | null)?.steps;
	if (!Array.isArray(steps)) return [];
	const blocks: Block[] = [];
	for (const step of steps as Step[]) {
		if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;
		for (const block of step.content as Block[])
			if (block && typeof block === "object") blocks.push(block);
	}
	return blocks;
}

export class GeminiImageProvider
	extends ApiProvider
	implements ImageGeneration
{
	readonly id = "gemini";
	readonly label = "Gemini";
	readonly description =
		"Google Gemini API의 유료 서비스로 이미지(나노바나나)를 만듭니다.";
	readonly capabilities = [CAPABILITIES.imageGeneration];
	readonly keyName = "GEMINI_API_KEY";
	readonly paid = true;
	protected override readonly defaultBaseUrl =
		"https://generativelanguage.googleapis.com";

	async generate(req: ImageRequest, ctx: RunContext): Promise<ImageResult> {
		const model = this.apiModel(req);
		if (req.prompt.trim() === "")
			throw new ProviderError("bad_request", "the prompt is empty");
		ctx.progress?.(0.1, "gemini");
		let res: Response;
		try {
			res = await this.send("/v1beta/interactions", ctx, (key) => ({
				headers: {
					"content-type": "application/json",
					"x-goog-api-key": key,
					"api-revision": GEMINI_API_REVISION,
				},
				body: JSON.stringify({
					model,
					input: [{ type: "text", text: req.prompt }],
					// the API keeps the request and the answer for later retrieval unless this is false
					store: false,
					// the default level ("medium") bills thinking tokens on top of the image
					generation_config: { thinking_level: "minimal" },
					// 1K is the size the catalog's price is for; inline gives the bytes, not an address to fetch
					response_format: {
						type: "image",
						image_size: "1K",
						delivery: "inline",
					},
				}),
			}));
		} catch (error) {
			throw invalidKeyAs400(error, this.keyName);
		}
		const answer = await answerJson(res, "bad_result", {
			bad: `gemini answered with something that is not JSON (${BILLED_NOTE})`,
			lost: `the connection to gemini ended before its whole answer arrived (${BILLED_NOTE})`,
		});
		const status = (answer as { status?: unknown } | null)?.status;
		if (status !== undefined && status !== "completed")
			throw new ProviderError(
				"bad_result",
				`gemini did not finish the image (status ${safeExternalText(status, 40)}; ${BILLED_NOTE})`,
			);
		const blocks = outputBlocks(answer);
		const image = blocks.find((b) => b.type === "image");
		const b64 = image?.data;
		if (typeof b64 !== "string" || b64 === "") {
			// a refusal or a safety stop answers in words: say what the service said, if it said anything
			const said = blocks.find(
				(b) => b.type === "text" && typeof b.text === "string" && b.text !== "",
			)?.text as string | undefined;
			throw new ProviderError(
				"bad_result",
				said
					? `gemini answered without an image: ${safeExternalText(said, 160)} (${BILLED_NOTE})`
					: `gemini answered without an image (${BILLED_NOTE})`,
			);
		}
		const bytes = Buffer.from(b64, "base64");
		writeFileSync(req.out, bytes);
		ctx.progress?.(1);
		return { path: req.out, bytes: bytes.byteLength };
	}
}

/**
 * Google answers a key it does not know with 400 (`API_KEY_INVALID`, "API key not valid"), not 401, so the base class
 * calls it a bad request. It is a bad key: the person is told to check the key, and nothing is repeated.
 */
function invalidKeyAs400(error: unknown, keyName: string): unknown {
	if (
		error instanceof ProviderError &&
		error.code === "bad_request" &&
		/API[ _]KEY[ _](INVALID|not valid)/i.test(error.message)
	)
		return new ProviderError(
			"key_rejected",
			`${error.message} (the service did not accept ${keyName})`,
		);
	return error;
}

import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The tool that shows a picture of a 분석 묶음 again. */
export const PICTURE_TOOL = "reference_look";

// Pi writes every tool result into the conversation's JSONL as it is, pictures included, and reads the whole file
// back for each list and resume. So a picture lives only in memory for the turn that asked for it: the journal keeps
// this note in its place, and the picture goes back in right before each request of the same turn.
export const PICTURE_NOTE =
	"[The pictures of this result are not shown here any more. To see them again, call reference_look with their paths, or for pictures that are not of a reference's analysis repeat the call that showed them.]";

// One request carries at most this much. Past it the oldest results fall back to the note, down to the second number,
// so the start of the request (and the provider's prompt cache) does not change on every further look.
// Over 20 pictures the Claude API also holds each one to a smaller size (3,000 pixels a side is the safe one), which the
// storyboard of a long video exceeds.
const MAX_REQUEST_BYTES = 12 * 1024 * 1024; // base64 characters
const KEEP_REQUEST_BYTES = 6 * 1024 * 1024;
const MAX_REQUEST_PICTURES = 20;
const KEEP_REQUEST_PICTURES = 12; // three full calls, so that calls made in one message are all seen

const weight = (images: readonly ImageContent[]) =>
	images.reduce((sum, image) => sum + image.data.length, 0);

/** Drops the oldest results until the rest fits, once the whole no longer does. */
export function trimHeld(held: Map<string, ImageContent[]>): void {
	let pictures = 0;
	let bytes = 0;
	for (const images of held.values()) {
		pictures += images.length;
		bytes += weight(images);
	}
	if (pictures <= MAX_REQUEST_PICTURES && bytes <= MAX_REQUEST_BYTES) return;
	for (const [key, images] of held) {
		// The newest result always stays: it is what the agent just asked to see.
		if (held.size === 1) return;
		if (pictures <= KEEP_REQUEST_PICTURES && bytes <= KEEP_REQUEST_BYTES)
			return;
		held.delete(key);
		pictures -= images.length;
		bytes -= weight(images);
	}
}

/** Keeps the pictures tools return in one turn out of the journal and in front of the model. One call per turn. */
export function keepPicturesInTurn(extension: ExtensionAPI): void {
	const held = new Map<string, ImageContent[]>();
	// Call ids can repeat on another turn; the timestamp tells the results apart.
	const keyOf = (m: { toolCallId: string; timestamp: number }) =>
		`${m.timestamp}:${m.toolCallId}`;
	extension.on("message_end", ({ message }) => {
		if (message.role !== "toolResult") return;
		const images = message.content.filter((part) => part.type === "image");
		if (!images.length) return;
		held.set(keyOf(message), images);
		trimHeld(held);
		const note: TextContent = { type: "text", text: PICTURE_NOTE };
		return {
			message: {
				...message,
				content: [
					...message.content.filter((part) => part.type !== "image"),
					note,
				],
			},
		};
	});
	extension.on("context", ({ messages }) => {
		for (const [index, message] of messages.entries()) {
			if (message.role !== "toolResult") continue;
			const images = held.get(keyOf(message));
			if (!images) continue;
			messages[index] = {
				...message,
				content: [
					...message.content.filter(
						(part) => part.type !== "text" || part.text !== PICTURE_NOTE,
					),
					...images,
				],
			};
		}
		return { messages };
	});
}

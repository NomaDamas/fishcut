import {
	appendProductionFile,
	editProductionFile,
	listProductionFiles,
	ProductionFileError,
	readProductionFile,
	readProductionFileInput,
	readProductionFilePage,
	validateProductionFileName,
	writeProductionFile,
} from "@fishcut/core/project/production-files";
import { failure } from "./client.ts";

const usage = () =>
	failure(
		"usage",
		"use production-file list, read <name> [--offset CHARS], or write|append|edit <name> [--expected-sha SHA]",
		{ next: ["--help"] },
	);

export async function runProductionFile(
	root: string,
	args: readonly string[],
	options: { expectedSha?: string; offset?: string },
	input: () => Promise<string>,
	stream: (() => ReadableStream<Uint8Array>) | undefined,
) {
	const [action, name] = args;
	const { expectedSha, offset } = options;
	try {
		if (
			action === "list" &&
			args.length === 1 &&
			expectedSha === undefined &&
			offset === undefined
		) {
			const files = listProductionFiles(root);
			return {
				answer: { ok: true, files },
				text:
					files
						.map((file) => `${file.name}  ${file.sha256}  ${file.bytes} bytes`)
						.join("\n") || "No production notes",
			};
		}
		if (name && args.length === 2) {
			if (action === "read" && expectedSha === undefined) {
				if (offset !== undefined && !/^\d+$/.test(offset))
					throw new ProductionFileError(
						"production_file_offset",
						"--offset must be a non-negative integer",
					);
				const file =
					offset === undefined
						? readProductionFile(root, name)
						: readProductionFilePage(root, name, Number(offset));
				const footer =
					"next_offset" in file && file.next_offset !== null
						? `\nNext offset: ${file.next_offset}`
						: "";
				return {
					answer: { ok: true, file },
					text: `${file.name}  ${file.sha256}\n${file.text}${footer}`,
				};
			}
			if (
				(action === "write" || action === "append" || action === "edit") &&
				offset === undefined
			) {
				if (action !== "write" && expectedSha === undefined)
					throw new ProductionFileError(
						"production_file_sha",
						"--expected-sha is required for append and edit",
					);
				validateProductionFileName(name);
				const bytes = stream
					? await readProductionFileInput(stream())
					: new TextEncoder().encode(await input());
				const file =
					action === "write" || expectedSha === undefined
						? writeProductionFile(root, name, bytes, expectedSha)
						: action === "append"
							? appendProductionFile(root, name, bytes, expectedSha)
							: editProductionFile(root, name, bytes, expectedSha);
				return {
					answer: { ok: true, file },
					text: `Wrote ${file.name}  ${file.sha256}  ${file.bytes} bytes`,
				};
			}
		}
	} catch (error) {
		if (error instanceof ProductionFileError)
			throw failure(error.code, error.message, {
				retryable: error.code === "production_file_busy",
			});
		throw failure(
			"production_file_io",
			"the daemon's opened project note could not be read or written",
		);
	}
	throw usage();
}

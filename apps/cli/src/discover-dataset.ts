// `fishcut discover dataset ...` (glossary 레퍼런스 데이터셋, #2215): the same daemon routes the 레퍼런스 찾기 screen's
// 데이터셋 tab uses (list, search, show, save as a candidate) and the two that read or delete a folder of this computer
// (install, remove), which only the socket takes.
import {
	type Answer,
	CliFailure,
	type DaemonClient,
	failure,
} from "./client.ts";

/** The filters of `dataset search` that go in the query string (`--platform`, `--period`, `--limit` and `--params`). */
const FILTERS = [
	"q",
	"platform",
	"niche",
	"hook",
	"role",
	"device",
	"period",
	"sort",
	"offset",
	"limit",
] as const;

export async function runDiscoverDataset(
	args: readonly string[],
	params: Record<string, unknown>,
	client: DaemonClient,
): Promise<Answer> {
	const [verb, dataset, row] = args;
	const base = "/api/discover/datasets";
	let method = "GET";
	let path: string;
	let body: object | undefined;
	const id = dataset ? encodeURIComponent(dataset) : "";
	if (verb === "list" && args.length === 1) path = base;
	else if (
		verb === "install" &&
		args.length === 2 &&
		typeof params.path === "string"
	) {
		// `params.path` is the folder as an absolute path: the CLI turned the one it was given into it
		method = "POST";
		path = base;
		body = {
			path: params.path,
			...(params.replace !== undefined ? { replace: params.replace } : {}),
		};
	} else if (verb === "search" && id && args.length <= 3) {
		const query = new URLSearchParams();
		const filters: Record<string, unknown> = {
			...params,
			...(row ? { q: row } : {}),
		};
		for (const key of FILTERS) {
			const value = filters[key];
			if (value !== undefined && value !== null && value !== "")
				query.set(key, String(value));
		}
		path = `${base}/${id}/rows${query.size ? `?${query}` : ""}`;
	} else if (verb === "show" && id && row && args.length === 3)
		path = `${base}/${id}/rows/${encodeURIComponent(row)}`;
	else if (verb === "save" && id && row && args.length === 3) {
		method = "POST";
		path = `${base}/${id}/rows/${encodeURIComponent(row)}/candidate`;
		body = {};
	} else if (verb === "thumbnail" && id && args.length >= 3) {
		// 후보 썸네일 (glossary, #2229): the daemon fetches the picture of TikTok and Instagram rows that have none
		method = "POST";
		path = `${base}/${id}/pictures`;
		body = { rows: args.slice(2), wait: params.wait !== false };
	} else if (verb === "remove" && id && args.length === 2) {
		method = "POST";
		path = `${base}/${id}/remove`;
		body = {};
	} else
		throw failure(
			"usage",
			'discover dataset: list, install <folder> [--params \'{"replace":true}\'], search <dataset-id> [<text>] [--platform P] [--period all|week|month|year] [--limit N] [--params \'{"niche","hook","role","device","sort","offset"}\'], show <dataset-id> <row-id>, save <dataset-id> <row-id>, thumbnail <dataset-id> <row-id>..., remove <dataset-id>',
		);
	const answer = await client.request(method, path, body);
	if (!answer.ok) throw new CliFailure(answer.error);
	return answer;
}

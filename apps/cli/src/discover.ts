import {
	type Answer,
	CliFailure,
	type DaemonClient,
	failure,
} from "./client.ts";
import { runDiscoverDataset } from "./discover-dataset.ts";
export async function runDiscover(
	args: readonly string[],
	params: Record<string, unknown>,
	client: DaemonClient,
): Promise<Answer> {
	const [sub = "saved", target] = args;
	// reference datasets (glossary 레퍼런스 데이터셋, #2215)
	if (sub === "dataset")
		return runDiscoverDataset(args.slice(1), params, client);
	let method = "GET";
	let path: string;
	let body: object | undefined;
	const id = target ? encodeURIComponent(target) : "";
	// followed accounts (glossary 팔로우 계정, #1650)
	if (sub === "accounts") path = "/api/discover/accounts";
	else if (sub === "follow" && (target || params.url || params.account)) {
		method = "POST";
		path = "/api/discover/accounts";
		body = { ...params, ...(target ? { url: target } : {}) };
	} else if (sub === "feed" && id)
		path = `/api/discover/accounts/${id}/candidates`;
	else if (sub === "unfollow" && id) {
		method = "POST";
		path = `/api/discover/accounts/${id}/unfollow`;
		body = {};
	} else if (sub === "refresh") {
		method = "POST";
		path = id
			? `/api/discover/accounts/${id}/refresh`
			: "/api/discover/accounts/refresh";
		body = {};
	} else if (sub === "providers" || sub === "saved" || sub === "searches")
		path = `/api/discover/${sub}`;
	else if (sub === "results")
		path = `/api/discover/results${id ? `?search_id=${id}` : ""}`;
	else if (sub === "status" && id) path = `/api/discover/searches/${id}`;
	else if (sub === "cancel" && id) {
		method = "POST";
		path = `/api/discover/searches/${id}/cancel`;
		body = {};
	} else if (sub === "search" && target) {
		method = "POST";
		path = "/api/discover/search";
		body = { ...params, query: target };
	} else if (sub === "import" && (target || params.candidates)) {
		method = "POST";
		path = "/api/discover/import";
		body = { ...params, ...(target ? { url: target } : {}) };
	} else if ((sub === "save" || sub === "unsave" || sub === "attach") && id) {
		method = "POST";
		path = `/api/discover/candidates/${id}/${sub}`;
		body = params;
	} else if ((sub === "tag" || sub === "untag") && id) {
		// 스타일 붙임 (glossary): the style is --style, or "style" in --params
		if (typeof params.style !== "string" || params.style === "")
			throw failure(
				"usage",
				`discover ${sub} <candidate-id> needs --style <script style id> (templates list shows them)`,
				{ next: ["templates", "list"] },
			);
		method = "POST";
		path = `/api/discover/candidates/${id}/${sub}`;
		body = params;
	} else if (sub === "thumbnail" && args.length >= 2) {
		// 후보 썸네일 (glossary, #2229): the daemon fetches the picture of TikTok and Instagram candidates that have none
		// (yt-dlp names the address, one picture is kept as a file) and answers when each is done
		method = "POST";
		path = "/api/discover/thumbnails";
		body = { ids: args.slice(1), wait: params.wait !== false };
	} else if (sub === "link") {
		// 받은 자리 (glossary) of the references a project already has; the project is --project (default: this folder)
		method = "POST";
		path = "/api/discover/link";
		body = params;
	} else
		throw failure(
			"usage",
			"discover: browse, post <id>, words [add|remove <word>], shelf, search <query>, results [search-id], status/cancel <search-id>, import <url> or --file <json>, saved, save/unsave/attach <candidate-id>, tag/untag <candidate-id> --style S, thumbnail <candidate-id>..., link [--project <dir>], providers, searches, accounts, follow <profile-url>, feed/unfollow <account-id>, refresh [account-id], dataset list|install|search|show|save|thumbnail|remove",
		);
	const answer = await client.request(method, path, body);
	if (!answer.ok) throw new CliFailure(answer.error);
	return answer;
}

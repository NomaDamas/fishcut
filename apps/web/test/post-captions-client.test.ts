// The client's read of a posted video's captions (#2865): the post's address goes as one query value.
import { expect, spyOn, test } from "bun:test";
import { daemon } from "../src/shared/api/daemon.ts";

test("postCaptions asks for the one post, its address kept whole, and gives the daemon's answer", async () => {
	const asked: string[] = [];
	const answer = { ok: true, post: "instagram:v1", none: "length_differs" };
	const fetched = spyOn(globalThis, "fetch").mockImplementation((async (
		path: string,
	) => {
		asked.push(path);
		return Response.json(answer);
	}) as never);
	try {
		const post = "https://www.youtube.com/watch?v=v1&t=2";
		expect(await daemon.postCaptions(post)).toEqual(answer as never);
		const url = new URL(asked[0] ?? "", "http://127.0.0.1");
		expect(url.pathname).toBe("/api/publishing/captions");
		expect(url.searchParams.getAll("post")).toEqual([post]);
		expect([...url.searchParams.keys()]).toEqual(["post"]);
	} finally {
		fetched.mockRestore();
	}
});

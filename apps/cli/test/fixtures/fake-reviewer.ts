// The deterministic reviewer program for `review --reviewer` tests (#778): reads the round's input JSON on stdin,
// prints the answer of packages/core/test/fixtures/fake-reviewer.ts. No model, no network.
//   bun apps/cli/test/fixtures/fake-reviewer.ts [fix|reject-round-2|never-done|silent]
import {
	type FakeReviewerMode,
	fakeReview,
} from "../../../../packages/core/test/fixtures/fake-reviewer.ts";

const mode = (process.argv[2] ?? "fix") as FakeReviewerMode;
const input = JSON.parse(await Bun.stdin.text());
process.stdout.write(JSON.stringify(fakeReview(input, mode)));

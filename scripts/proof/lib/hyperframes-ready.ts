// Proof preflight for checks tagged `# proof: hyperframes` (scripts/proof.sh runs it before the heavy lock and
// the daemon): is the pinned HyperFrames installed? The check itself is the provider's (`hyperframesMissing`,
// packages/core/providers/visual/hyperframes.ts), read from its runtime.json: the addon in $FISHCUT_ADDONS_DIR, which
// scripts/proof.sh also hands to its daemon, then this checkout's own node_modules.
//   bun scripts/proof/lib/hyperframes-ready.ts
// FISHCUT_PROOF_HYPERFRAMES_RUNTIME names another runtime file (the runner's tests).
// Exit 0 and no output when installed; otherwise one line with the install command on stdout and exit 1.
import {
	HYPERFRAMES_RUNTIME,
	hyperframesMissing,
} from "../../../packages/core/providers/visual/hyperframes.ts";

const missing = hyperframesMissing(
	process.env.FISHCUT_PROOF_HYPERFRAMES_RUNTIME || HYPERFRAMES_RUNTIME,
);
if (missing) {
	console.log(missing);
	process.exit(1);
}

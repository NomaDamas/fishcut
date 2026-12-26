// Fixture check for runner.test.ts: a bun check sees the runner's environment.
const inRoot = process.cwd() === process.env.FISHCUT_PROOF_ROOT;
console.log(`ts check in root ${inRoot} AC ${process.env.FISHCUT_PROOF_AC} work ${Boolean(process.env.FISHCUT_PROOF_WORK)}`);

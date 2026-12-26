// Reference commands (glossary 레퍼런스, #904). `reference.set_stems` writes what a 소리 분리 made onto the reference
// asset: the project-relative paths of its 말소리 and 배경음 files and the model that made them. The three kind fields
// (ReferenceKind `vocals_path`, `background_path`, `separated_with`) are set together, so a reference either has a
// whole separation or none. The daemon job `reference.separate` sends it as a system edit; undo takes it back.
import { REFERENCE_KIND, type VideoDocument } from "../document/index.ts";
import { CommandHandler } from "./command.ts";
import { locateAsset, setAsset } from "./edit.ts";
import type { Params } from "./params.ts";
import { badParam, type CommandContext } from "./types.ts";

export class SetStemsCommand extends CommandHandler {
	readonly type = "reference.set_stems";
	readonly description =
		"Point a reference at the 말소리 and 배경음 files of its 소리 분리 and record the model that made them";
	readonly params = {
		reference_id: "The reference asset",
		vocals_path: "말소리 file, project-relative (media/stems/<run>/vocals.wav)",
		background_path:
			"배경음 file, project-relative (media/stems/<run>/background.wav)",
		separated_with: "Model and versions that made the two files",
	};

	run(doc: VideoDocument, p: Params, _ctx: CommandContext): VideoDocument {
		const id = p.string("reference_id");
		const vocals_path = p.string("vocals_path");
		const background_path = p.string("background_path");
		const separated_with = p.string("separated_with");
		p.done();
		const { index, asset } = locateAsset(doc, id, "params.reference_id");
		if (asset.kind !== REFERENCE_KIND)
			badParam(
				"reference_id",
				`asset "${id}" is a ${asset.kind}, not a ${REFERENCE_KIND}`,
			);
		if (vocals_path === background_path)
			badParam("background_path", "말소리 and 배경음 are two files");
		// the kind's field declarations check the paths and the length when the batch is validated
		return setAsset(doc, index, {
			...asset,
			props: { ...asset.props, vocals_path, background_path, separated_with },
		});
	}
}

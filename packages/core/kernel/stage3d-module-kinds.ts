// The five kinds of 3D kit module (glossary 키트 모듈). The document schema (`segment.stage3d_cut`), the 3D cut command
// and the kit reader each name them, so the list lives here, below all three; the kit's own folders (`kit/<kind folder>/`,
// registry.py) are where a module of each kind sits.

/** The kinds of 3D kit module a cut picks (glossary 키트 모듈): 배경 세트, 카메라, 모션, 재질, 소품. */
export const STAGE3D_MODULE_KINDS = [
	"stage",
	"camera",
	"motion",
	"look",
	"prop",
] as const;
export type Stage3dModuleKind = (typeof STAGE3D_MODULE_KINDS)[number];

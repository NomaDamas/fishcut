// Who wrote a note or resolved it, as the screens say it. One map for every widget (FSD: widgets cannot share
// code with each other, so it lives here). The system actor is always "시스템"; a screen that needs a more
// specific word adds it to the glossary first.
export const ACTOR_LABEL: { readonly [actor: string]: string } = {
	human: "사람",
	ai: "AI",
	system: "시스템",
};

"""A labelled card. What it looks like belongs to the look (BaseLook.card); which word it shows comes from the cut's params."""


def build(ctx, inst, p):
    if inst.hero:
        tex = ctx.tex("file-hero", badge=p["badge"], text=p["hero_label"])
    else:
        tex = ctx.tex("file", badge=p["badge"], text=p["labels"][inst.slot % len(p["labels"])])
    ctx.look.card(f"{inst.root.name}File", tex, (0, 0, inst.h / 2), inst.w, inst.w * 1.24, hero=inst.hero, i=inst.index, slot=16 if inst.hero else inst.slot,
                  parent=inst.body, back=inst.back, back_label=inst.role == "rider")

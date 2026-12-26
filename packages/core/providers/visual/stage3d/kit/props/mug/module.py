"""A mug with a C-shaped handle and rising steam."""

from blocks import drive, empty


def build(ctx, inst, p):
    look = ctx.look
    name = inst.root.name
    g = empty(f"{name}Mug", (0, 0, 0), inst.body)
    g.scale = (13, 13, 13)
    ctx.inner = 13
    white = "ffd84d" if inst.hero else "f6f4ef"
    look.cyl(f"{name}Cup", (0, 0, 0.05), 0.045, 0.1, white, parent=g)
    look.cyl(f"{name}Band", (0, 0, 0.065), 0.0462, 0.025, p["band"], parent=g)
    look.cyl(f"{name}Coffee", (0, 0, 0.0985), 0.04, 0.004, "5a3a22", parent=g)
    look.box(f"{name}HandleTop", (0.054, 0, 0.078), (0.028, 0.014, 0.012), white, parent=g)
    look.box(f"{name}HandleBot", (0.054, 0, 0.026), (0.028, 0.014, 0.012), white, parent=g)
    look.box(f"{name}HandleBar", (0.0635, 0, 0.052), (0.012, 0.014, 0.064), white, parent=g)
    if not p["steam"]:
        return
    for i in range(6):
        s = look.box(f"{name}Steam{i}", (0, 0, 0.12), (0.022, 0.022, 0.022), "ffffff", emit=0.4, alpha=0.55, parent=g)
        ph = i * 0.035
        drive(s, "location", 0, f"0.012 * sin(frame * 0.17 + {i * 1.3:.2f})")
        drive(s, "location", 1, f"0.008 * cos(frame * 0.13 + {i:.2f})")
        drive(s, "location", 2, f"0.11 + ((frame * 0.006 + {ph:.3f}) % 0.21)")
        for k in range(3):
            drive(s, "scale", k, f"max(0.05, 1 - ((frame * 0.006 + {ph:.3f}) % 0.21) * 4.5)")

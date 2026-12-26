"""A blocky airliner, tilted as if banking, on an optional stand."""

from blocks import empty


def build(ctx, inst, p):
    look = ctx.look
    n = inst.root.name
    if p["stand"]:
        look.box(f"{n}Post", (0, 0, 0.5), (0.1, 0.1, 1.0), "6b6e73", parent=inst.body)
    g = empty(f"{n}Jet", (0, 0, 1.15 if p["stand"] else 0.45), inst.body)
    g.rotation_euler = (0.1, -0.12, -0.45)
    g.scale = (0.5, 0.5, 0.5)
    ctx.inner = 0.5
    tail = "ffd84d" if inst.hero else p["tail"]
    w, glass = "f6f7f9", "24324a"
    look.box(f"{n}Fuselage", (0, 0, 0), (4.0, 0.62, 0.62), w, rough=0.35, parent=g)
    look.box(f"{n}Nose", (2.2, 0, -0.03), (0.45, 0.5, 0.48), w, rough=0.35, parent=g)
    look.box(f"{n}Cockpit", (2.3, 0, 0.12), (0.2, 0.52, 0.12), glass, parent=g)
    look.box(f"{n}Wing", (0.1, 0, -0.14), (1.1, 4.4, 0.07), w, rough=0.35, parent=g)
    look.box(f"{n}Stripe", (0, 0, -0.08), (4.02, 0.634, 0.07), tail, parent=g)
    look.box(f"{n}Fin", (-1.7, 0, 0.66), (0.75, 0.07, 0.8), tail, parent=g)
    look.box(f"{n}Stab", (-1.8, 0, 0.2), (0.5, 1.6, 0.06), w, rough=0.35, parent=g)
    for side in (-1, 1):
        look.box(f"{n}Engine{side}", (0.35, side * 1.05, -0.36), (0.6, 0.28, 0.28), "c9ced6", parent=g)
    for i in range(10):
        look.box(f"{n}Win{i}", (-1.3 + i * 0.3, 0, 0.12), (0.13, 0.636, 0.11), glass, parent=g)

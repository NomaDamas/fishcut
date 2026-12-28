"""Starter scene for manim-dark: a per-step rate, kept 100 times, in 3D. Replace it per video.

3D is the default; a flat graph is only the turn into it (#388). While the first value comes in (rate -> grow) the
camera faces one curve straight on, like a plain graph. On the next cue it tilts and the box opens: steps along x,
the rate kept per step along y (97% at the front, 100% at the back), what is left up z. The 99% curve is one slice
of the surface of every rate, and the result lands on it.

ManimGL (3Blue1Brown's Manim) draws the whole frame on black; the page adds the captions in y 1270~1450, so leave
that band empty. Fixed text is placed in page pixels through px(); times come from build/cues.json through
self.cue(). Real projects compute their numbers in calc.py and read them with data("numbers.json") from this folder.
"""

from kit import *

P = 0.99  # starter only: real projects read every number from manim/numbers.json
STEPS = 100
R0, R1 = 0.97, 1.0  # the rates across the depth
BOX_X, BOX_Y, BOX_Z = 3.4, 1.3, 2.2  # scene units: steps, rate, what is left (all of it is 2.2)
# Pango finds the fonts installed on the Mac, not the page's files: install library/fonts/Pretendard-*.otf
FONT = "Pretendard"


def box(n: float, r: float, v: float):
    return np.array([-BOX_X / 2 + BOX_X * n / STEPS, BOX_Y * ((r - R0) / (R1 - R0) - 0.5), BOX_Z * v])


def text(s, size, color=WHITE, weight="BOLD"):
    return Text(s, font=FONT, font_size=font_size(size), weight=weight, fill_color=color)


class Main(CueScene):
    def construct(self):
        now = self.now
        rate_at, grow_at, result_at = self.cue("hook", "rate"), self.cue("hook", "grow"), self.cue("hook", "result")

        # Flat until grow: facing the 99% slice straight on. Then the tilt, and a slow turn to the end
        cam = camera(self, [
            (0, 0, 90, (0, 0, 0.95), 8.0),
            (grow_at, 0, 90, (0, 0, 0.95), 8.0),
            (grow_at + 0.9, -30, 66, (0, 0, 0.9), 10.4),
            (self.tl.duration, -18, 62, (0, 0, 0.9), 10.4),
        ], sway=0)

        def n_now():  # the 99% curve runs its 100 steps from the rate to the result
            return STEPS * ease_in_out(prog(now(), rate_at, max(0.3, result_at - rate_at)))

        def world():
            tt, th = now(), cam(now())[0]
            g = Group()  # surfaces and glow dots are not VMobjects
            ax = fade(tt, rate_at, 0.3)
            n = n_now()

            # every rate from 97% to 100%, rising out of the floor once the camera turns
            k = ease_out(prog(tt, grow_at + 0.2, 0.9))
            if k > 0 and n > 1:
                def sf(u, v):
                    r = lerp(R0, R1, v)
                    return box(u * n, r, k * r ** (u * n))

                surf = ParametricSurface(sf, u_range=(0, 1), v_range=(0, 1), resolution=(48, 16))
                surf.set_color(BLUE_E).set_opacity(0.55 * k)
                g.add(surf, SurfaceMesh(surf, resolution=(11, 7)).set_stroke(WHITE, 0.6, opacity=0.2 * k))

            # floor and the "all of it" axis at step 0
            for r in (R0, P, R1):
                g.add(Line(box(0, r, 0), box(STEPS, r, 0)).set_stroke(GREY_D, 2, opacity=ax * (1 if r == P else k)))
            g.add(Line(box(0, P, 0), box(0, P, 1.05)).set_stroke(GREY_D, 4, opacity=ax))

            # the 99% slice, step by step
            if n > 0:
                pts = [box(i, P, P**i) for i in range(0, int(n) + 1)] + [box(n, P, P**n)]
                g.add(VMobject().set_points_as_corners(pts).set_stroke(YELLOW, 8), GlowDot(pts[-1], color=YELLOW, radius=0.16))

            # the rate of each edge where it ends, once the depth shows: 100% keeps all of it, 97% almost nothing
            for r, s in ((R0, "97%"), (R1, "100%")):
                g.add(face(text(s, 40, GREY_B, "MEDIUM"), th).move_to(box(STEPS, r, r**STEPS) + RIGHT * 0.42)
                      .set_opacity(fade(tt, grow_at + 0.9, 0.3)))

            # the result: a pulse on where 99% lands
            if tt >= result_at:
                pulse = 1 + 0.25 * np.sin(2 * PI * 1.2 * (tt - result_at))
                g.add(GlowDot(box(STEPS, P, P**STEPS), color=WHITE, radius=0.22 * pulse).set_opacity(fade(tt, result_at, 0.2)))

            # the big number, fixed to the screen: what is left after the steps so far
            hud = text(f"{P ** round(n):.0%}", 160, YELLOW).move_to(px(540, 520))
            g.add(hud.set_opacity(ax).fix_in_frame())
            return g

        self.add(redraw(world))  # before the first play: a part added after it shows only once that play ends

        # The rate on its word, fixed to the screen while the camera moves
        rate = text(f"{P:.0%} per step", 48, BLUE).move_to(px(540, 320)).fix_in_frame()
        self.play_at(rate_at, Write(rate), run_time=0.6)
        self.at(result_at)
        self.play(Indicate(rate, scale_factor=1.05, color=BLUE), run_time=0.5)
        self.finish()

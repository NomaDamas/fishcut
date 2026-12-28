"""Holds the stage's home view; distance moves it straight back or in along the view line."""

from runtime import camera_path


def path(ctx, s, p):
    pos = s.home_tgt + (s.home_pos - s.home_tgt) * p["distance"]
    camera_path(lambda t: (pos, s.home_tgt), lens=s.lens)

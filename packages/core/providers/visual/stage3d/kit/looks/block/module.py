"""The product default look (C01): BaseLook unchanged. A cut that omits look gets this one."""

from runtime import BaseLook


def make(ctx, params):
    return BaseLook(ctx, params)

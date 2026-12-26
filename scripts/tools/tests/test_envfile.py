"""envfile: one .env value read the way the file means it (quotes, export, trailing comments)."""

import json
import pathlib

import pytest
import envfile
from envfile import api_key_names, dotenv_value, find_key, read_key

SCRIPTS = pathlib.Path(__file__).resolve().parents[1]


@pytest.mark.parametrize(
    ("raw", "value"),
    [
        ("abc # memo", "abc"),
        ("abc\t# memo", "abc"),
        ('"a # b"', "a # b"),
        ("'x' # memo", "x"),
        ("abc#def", "abc#def"),
        (" # memo", ""),
        ("", ""),
        (' "abc" ', "abc"),
    ],
)
def test_dotenv_value(raw, value):
    assert dotenv_value(raw) == value


# e98cb3c63, 6a78903c4: comments are syntax only outside a quoted value.
@pytest.mark.parametrize("delimiter", ["", "'", '"'])
@pytest.mark.parametrize("gap", [" ", "  ", "\t", " \t"])
def test_appending_an_unquoted_comment_preserves_the_value(tmp_path, delimiter, gap):
    env = tmp_path / ".env"
    for value in ("", "sample", "sample#42", "테스트#42"):
        content = f"{value} # literal" if delimiter else value
        encoded = f"{delimiter}{content}{delimiter}"
        for note in ("memo", "#", "한 글", "'quoted'"):
            env.write_text(f"TEST_VALUE=previous\nexport TEST_VALUE={encoded}{gap}#{note}\n", encoding="utf-8")
            assert read_key("TEST_VALUE", env) == content, (encoded, gap, note)


def test_read_key_takes_the_last_line_and_skips_comment_lines(tmp_path):
    env = tmp_path / ".env"
    assert read_key("KEY", env) == ""
    env.write_text(
        "# KEY=commented out\nKEY=first\nOTHER=1\nexport KEY = 'second'  # note\n"
    )
    assert read_key("KEY", env) == "second"
    assert read_key("OTHER", env) == "1"
    assert read_key("MISSING", env) == ""


def test_find_key_order_environment_then_dotenv_then_keychain(tmp_path):
    root = tmp_path / "checkout"
    root.mkdir()
    saved: dict[str, str] = {}
    asked: list[str] = []

    def keychain(name, env):
        asked.append(env.get("FISHCUT_KEYCHAIN_SERVICE", ""))
        return saved.get(name, "")

    env = {"FISHCUT_KEYCHAIN_SERVICE": "fishcut-test"}
    assert find_key("GIPHY_API_KEY", root, env, keychain=keychain) == ("", "")
    assert asked == ["fishcut-test"]
    saved["GIPHY_API_KEY"] = "fake-keychain"
    assert find_key("GIPHY_API_KEY", root, env, keychain=keychain) == ("fake-keychain", "keychain")
    (root / ".env").write_text("GIPHY_API_KEY=fake-dotenv\n")
    assert find_key("GIPHY_API_KEY", root, env, keychain=keychain) == ("fake-dotenv", ".env")
    assert find_key("GIPHY_API_KEY", root, {**env, "GIPHY_API_KEY": "fake-env"},
                    keychain=keychain) == ("fake-env", "environment")
    # an empty environment value falls through, unless the caller lets it switch the key off
    assert find_key("GIPHY_API_KEY", root, {**env, "GIPHY_API_KEY": ""}, keychain=keychain) == ("fake-dotenv", ".env")
    assert find_key("GIPHY_API_KEY", root, {**env, "GIPHY_API_KEY": ""}, keychain=keychain,
                    empty_env_disables=True) == ("", "environment")


def test_an_old_prefix_is_not_read_for_a_new_name(tmp_path):
    env = tmp_path / ".env"
    env.write_text("SHORTS_X=old\n")
    assert read_key("FISHCUT_X", env) == ""


def test_the_keychain_reader_asks_only_for_a_key_name(monkeypatch):
    calls = []
    monkeypatch.setattr(envfile.sys, "platform", "darwin")
    monkeypatch.setattr(envfile.subprocess, "run", lambda *a, **k: calls.append(a) or None)
    assert envfile.keychain_value("not a name", {}) == ""
    assert calls == []


def test_a_keychain_that_gives_no_answer_is_not_a_missing_key(monkeypatch):
    # what macOS 27.2 prints with exit 44 (#2900): for an item that is not there, and in a process that outlived its login
    # session, for every item
    not_found = "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n"
    no_answer = ("security: SecKeychainSearchCreateFromAttributes: One or more parameters passed to a function were "
                 "not valid.\n" + not_found)
    said = {}
    monkeypatch.setattr(envfile.sys, "platform", "darwin")
    monkeypatch.setattr(envfile.subprocess, "run", lambda *a, **k: envfile.subprocess.CompletedProcess(
        a, 44, stdout="", stderr=said["stderr"]))
    for missing in (not_found, "security: SecKeychainSearchCopyNext: 지정한 항목을 키체인에서 찾을 수 없습니다.\n", ""):
        said["stderr"] = missing
        assert envfile.keychain_value("GIPHY_API_KEY", {}) == ""
    said["stderr"] = no_answer
    with pytest.raises(RuntimeError, match="GIPHY_API_KEY"):
        envfile.keychain_value("GIPHY_API_KEY", {})


def test_api_key_registry_names_every_key_the_scripts_read():
    assert {"GIPHY_API_KEY", "FAL_KEY"} <= set(api_key_names())
    for name, spec in json.loads((SCRIPTS.parents[1] / "packages/core/providers/api-keys.json").read_text()).items():
        # fal uses FAL_KEY as its official environment variable, and Openverse's client ID is stored next to its
        # client secret because the pair is one registration (#1229); other names retain the suffix contract.
        assert envfile.NAME.fullmatch(name)
        assert name in ("FAL_KEY", "OPENVERSE_CLIENT_ID") or name.endswith(("_API_KEY", "_CLIENT_SECRET", "_APP_SECRET"))
        assert spec["label"] and spec["use"]["ko"] and spec["use"]["en"] and spec["url"].startswith("https://")

#  Copyright (C) 2026 Comicarr contributors
#
#  This file is part of Comicarr.
#
#  Comicarr is free software: you can redistribute it and/or modify
#  it under the terms of the GNU General Public License as published by
#  the Free Software Foundation, either version 3 of the License, or
#  (at your option) any later version.

"""A person's choice in Interactive Search stands, although the grab searches again and seeders come and go."""

import pytest
from sqlalchemy import update

from comicarr.app.config.registry import REGISTRY
from comicarr.app.core import runtime
from comicarr.app.core.tables import comics, provider_searches
from comicarr.app.search import engine as search
from comicarr.app.search import interactive
from comicarr.app.search.provider_config import serialize_minimum_seeders
from tests.fakes.indexers import FakeIndexers

OWNER = {"actor": "alice", "browser_session": "browser-cookie"}
GOOD = "Example Series 001 (2024) (Digital) (Alpha)"


class World(FakeIndexers):
    """Torznab indexers whose number of seeders, and ``token`` in the GUID, can change between two answers."""

    token = 0

    def _feed(self, host, query):
        items = ""
        # main refuses to grab a pack that both the pack query and the issue query find.
        for title, seeders in [offer for offer in self.offers if "001-005" not in offer[0] or "001" not in query]:
            key = title.replace(" ", "-")
            guid = "http://%s/details/%s" % (host, key) + ("?token=%s" % self.token if self.token else "")
            attr = "" if seeders is None else "<torznab:attr name='seeders' value='%s'/>" % seeders
            items += (
                "<item><title>%s</title><guid>%s</guid><link>http://%s/get/%s</link>"
                "<pubDate>Tue, 02 Jan 2024 00:00:00 +0000</pubDate><size>41943040</size>"
                "<enclosure url='http://%s/get/%s' length='41943040' type='application/x-bittorrent'/>%s<torznab:attr name='peers' value='9'/></item>"
                % (title, guid, host, key, host, key, attr)
            )
        return (
            "<?xml version='1.0'?><rss version='2.0' xmlns:torznab='http://torznab.com/schemas/2015/feed'>"
            "<channel><title>x</title>%s</channel></rss>" % items
        )


@pytest.fixture
def world(monkeypatch, tmp_path):
    fake = World(monkeypatch, tmp_path, {"Alpha": "alpha.example"})
    config = fake.config
    for name, key in REGISTRY.items():
        if not hasattr(config, name):
            setattr(config, name, key.default)
    config.LOG_DIR = config.CACHE_DIR = str(tmp_path)
    config.PREFERRED_QUALITY = 0
    (tmp_path / "comicarr.log").touch()
    config.EXTRA_TORZNABS, config.EXTRA_NEWZNABS = config.EXTRA_NEWZNABS, []
    config.NEWZNAB, config.ENABLE_TORRENTS, config.ENABLE_TORRENT_SEARCH = False, True, True
    config.ENABLE_TORZNAB = True
    config.TORZNAB_MINIMUM_SEEDERS = serialize_minimum_seeders(config.EXTRA_TORZNABS, [3])
    monkeypatch.setattr(interactive, "start_background_thread", lambda target, *, kwargs, **_o: target(**kwargs))
    fake.sent = []
    with fake.engine.begin() as conn:
        conn.execute(update(provider_searches).values(type="torznab"))

    def verification(matches, info):
        if not matches or not isinstance(matches[0], dict):
            return info
        fake.sent.append((matches[0]["nzbtitle"], matches[0]["IssueID"]))
        info["foundc"] = {"status": True, "info": {"journal_release_key": "r", "journal_managed": True}}
        return info

    monkeypatch.setattr(search, "verification", verification)
    yield fake
    fake.engine.dispose()


def look(world, kind="issue", id_="i1"):
    started = interactive.start_search(world.ctx, entity_type=kind, entity_id=id_, **OWNER)
    assert started.get("success"), started
    return interactive.get_search(session_id=started["session_id"], **OWNER)


def grab(world, found, title, override=False):
    chosen = next(item for item in found["candidates"] if item["candidate"]["title"] == title)
    return interactive.grab_candidate(
        world.ctx, session_id=found["session_id"], candidate_id=chosen["candidate_id"], override=override, **OWNER
    )


def reasons(found):
    return {item["candidate"]["title"]: item["verdict"]["reason_code"] for item in found["candidates"]}


@pytest.mark.parametrize("token", [0, 1])
@pytest.mark.parametrize("before, after", [(5, 2), (5, 0), (5, None), (2, 9), (2, 1), (2, None), (0, 0)])
def test_grab_follows_the_choice(world, before, after, token):
    world.token = token
    world.offers = [(GOOD, before)]
    found = look(world)
    few = before < 3
    assert reasons(found) == {GOOD: "rejected.too_few_seeders" if few else "accepted.issue"}
    world.token = token and 2
    world.offers = [(GOOD, after)]
    result = grab(world, found, GOOD, override=few)
    assert result["status"] == "submitted", result
    assert world.sent == [(GOOD, "i1")]


def test_without_override_refused(world):
    world.offers = [(GOOD, 1)]
    assert grab(world, look(world), GOOD)["code"] == "override_required"


def test_other_reason_first_and_its_override(world):
    world.config.IGNORE_SEARCH_WORDS = ["Digital"]
    world.offers = [(GOOD, 1)]
    found = look(world)
    assert reasons(found) == {GOOD: "ignored.search_word"}
    assert grab(world, found, GOOD, override=True)["status"] == "submitted"


def test_series_review_names_the_right_issue(world):
    five = "Example Series 005 (2024) (Digital) (Alpha)"
    world.offers = [(GOOD, 1), (five, 1)]
    found = look(world, "series", "s1")
    assert found["state"] == "complete"
    assert reasons(found) == {GOOD: "rejected.too_few_seeders", five: "rejected.too_few_seeders"}
    assert grab(world, found, five, override=True)["status"] == "submitted"
    assert world.sent == [(five, "i5")]


@pytest.mark.parametrize("seeders, reason", [(1, "rejected.too_few_seeders"), (9, "accepted.pack")])
def test_pack_and_claims(world, seeders, reason):
    pack = "Example Series 001-005 (2024) (Digital) (Alpha)"
    with world.engine.begin() as conn:
        conn.execute(update(comics).values(AllowPacks=True))
    world.offers = [(pack, seeders)]
    found = look(world)
    assert reasons(found) == {pack: reason}
    assert bool(runtime.current().pack_issueids_dont_queue) is (seeders == 9)
    world.offers = [(pack, 10 - seeders)]
    assert grab(world, found, pack, override=seeders == 1)["status"] == "submitted"
    assert runtime.current().pack_issueids_dont_queue

#  Copyright (C) 2026 Comicarr contributors
#
#  This file is part of Comicarr.
#
#  Comicarr is free software: you can redistribute it and/or modify
#  it under the terms of the GNU General Public License as published by
#  the Free Software Foundation, either version 3 of the License, or
#  (at your option) any later version.

"""Where the minimum of seeders of each Torznab indexer is kept, and what keeps it."""

import configparser
from types import SimpleNamespace

import pytest

from comicarr.app.core import runtime
from comicarr.app.search import prowlarr
from comicarr.app.search.provider_config import (
    minimum_seeders_key,
    parse_provider_extras,
    providers_from_config,
    torznab_minimum_seeders,
)
from comicarr.app.system import service as system_service
from tests.unit.test_indexer_sync import call, client, config, prowlarr_indexer  # noqa: F401


@pytest.fixture(autouse=True)
def no_connection_checks(monkeypatch):
    monkeypatch.setattr(system_service, "recheck_connections", lambda _ctx: None)


def minimums(config):  # noqa: F811
    return {provider.name: provider.minimum_seeders for provider in providers_from_config(config, "torznab")}


def rows(config):  # noqa: F811
    return system_service._safe_provider_projection(config, "torznab")["providers"]


def save(config, providers):  # noqa: F811
    ctx = SimpleNamespace(config=config)
    return system_service.update_providers(ctx, {"type": "torznab", "providers": providers})


def new(name, **more):
    host = "http://%s.example/api" % name.lower()
    return dict(name=name, host=host, api_key="key", enabled=True, verify=True, categories="7030", **more)


def test_a_new_indexer_starts_at_one(config):  # noqa: F811
    assert save(config, [new("A", minimum_seeders=3), new("B", minimum_seeders=0), new("C")])["success"]

    assert minimums(config) == {"A": 3, "B": 0, "C": 1}
    assert [row["minimum_seeders"] for row in rows(config)] == [3, 0, 1]
    assert all(len(entry) == 7 for entry in config.EXTRA_TORZNABS)


def test_an_indexer_from_before_the_setting_has_no_minimum(config):  # noqa: F811
    assert save(config, [new("A")])["success"]
    config.TORZNAB_MINIMUM_SEEDERS = ""

    assert minimums(config) == {"A": 0}
    assert save(config, rows(config))["success"]
    assert minimums(config) == {"A": 0}


def test_a_save_without_the_number_keeps_it(config):  # noqa: F811
    assert save(config, [new("A", minimum_seeders=3)])["success"]
    (kept,) = rows(config)
    del kept["minimum_seeders"]

    assert save(config, [dict(kept, name="Renamed", enabled=False)])["success"]

    assert minimums(config) == {"Renamed": 3}


def test_a_new_indexer_does_not_inherit_the_number_of_a_removed_one(config, monkeypatch):  # noqa: F811
    assert save(config, [new("A", minimum_seeders=3), new("B", minimum_seeders=5)])["success"]
    first, removed = rows(config)
    assert save(config, [first])["success"]
    # As after a restart, which gives the highest id out again.
    monkeypatch.setattr(runtime.current(), "provider_start_id", 0)

    assert save(config, [*rows(config), new("C", minimum_seeders=0)])["success"]

    assert rows(config)[1]["id"] == removed["id"]
    assert minimums(config) == {"A": 3, "C": 0}


@pytest.mark.parametrize("wrong", [-1, "3", None, 2.5, True])
def test_a_number_that_is_none_is_refused(config, wrong):  # noqa: F811
    assert not save(config, [new("A", minimum_seeders=wrong)])["success"]
    assert rows(config) == []


def test_a_sync_from_prowlarr_keeps_the_number(client, config):  # noqa: F811
    call(client, "addProvider", **prowlarr_indexer(kind="torznab", name="First"))
    assert minimums(config) == {"First (Prowlarr)": 1}
    (row,) = rows(config)
    assert save(config, [dict(row, minimum_seeders=7)])["success"]

    renamed = prowlarr_indexer(kind="torznab", name="First", altername="Other (Prowlarr)", categories="7030,7020")
    assert call(client, "changeProvider", **renamed)["success"]
    call(client, "addProvider", **prowlarr_indexer(kind="torznab", name="Second", indexer_id=4))

    assert minimums(config) == {"Other (Prowlarr)": 7, "Second (Prowlarr)": 1}


def test_a_number_left_behind_never_goes_to_the_next_indexer_with_that_id(config):  # noqa: F811
    """As after going back a version, removing an indexer there, adding one and updating again."""
    assert save(config, [new("A", minimum_seeders=3), new("B", minimum_seeders=5)])["success"]
    first, removed = (tuple(entry) for entry in config.EXTRA_TORZNABS)

    config.EXTRA_TORZNABS = [first, ("C", "http://c.example/api", "1", "key", "7030", "1", removed[6])]

    assert minimums(config) == {"A": 3, "C": 0}
    assert prowlarr.minimum_seeders(config, config.EXTRA_TORZNABS[1]) == 0


def test_removing_the_last_indexer_leaves_no_number(config):  # noqa: F811
    assert save(config, [new("A", minimum_seeders=3)])["success"]

    assert save(config, [])["success"]

    assert config.TORZNAB_MINIMUM_SEEDERS == ""


def test_a_save_as_lists_keeps_the_numbers_and_starts_a_new_indexer_at_one(config):  # noqa: F811
    assert save(config, [new("A", minimum_seeders=3), new("B", minimum_seeders=0)])["success"]
    added = ["C", "http://c.example/api", "1", "key", "7030", "1"]

    assert save(config, [*(list(entry) for entry in config.EXTRA_TORZNABS), added])["success"]

    assert minimums(config) == {"A": 3, "B": 0, "C": 1}


def test_a_newznab_save_in_between_does_not_fail_the_save(config, monkeypatch):  # noqa: F811
    validate = config.validate_provider_extra_value

    def validate_then_another_save(key, value):
        result = validate(key, value)
        if key == "EXTRA_TORZNABS":
            usenet = dict(new("N"), rss_uid="1")
            ctx = SimpleNamespace(config=config)
            assert system_service.update_providers(ctx, {"type": "newznab", "providers": [usenet]})["success"]
        return result

    monkeypatch.setattr(config, "validate_provider_extra_value", validate_then_another_save)

    assert save(config, [new("A", minimum_seeders=3)])["success"]
    assert minimums(config) == {"A": 3}


def test_the_numbers_are_the_same_after_a_restart(config, monkeypatch):  # noqa: F811
    from comicarr.app.config import ini as config_module

    odd = dict(new(" Odd: one two "), host=" http://user:pass@odd.example/api?apikey=1 ", minimum_seeders=4)
    assert save(config, [new("A", minimum_seeders=3), odd])["success"]
    before = minimums(config)
    assert sorted(before.values()) == [3, 4]

    monkeypatch.setattr(config_module, "config", configparser.ConfigParser())
    again = config_module.Config(config._config_file)
    again.config_vals()

    stored = parse_provider_extras(again.EXTRA_TORZNABS, again.CONFIG_VERSION)
    assert len(stored) == 2
    assert {entry[0]: torznab_minimum_seeders(again, entry[0], entry[1]) for entry in stored} == before


@pytest.mark.parametrize(
    "entry", [None, (), ("A",), ("A", "http://a.example", "1", "k", "", "1", None), ["A", 5, 0, 0, 0, 0, "x"]]
)
def test_an_entry_without_a_usable_id_has_no_minimum_and_does_not_fail(config, entry):  # noqa: F811
    assert prowlarr.minimum_seeders(config, entry) == 0


def test_an_indexer_without_a_name_is_searched_with_the_minimum_that_settings_shows(config):  # noqa: F811
    assert save(config, [dict(new("A", minimum_seeders=4), name="")])["success"]
    (stored,) = config.EXTRA_TORZNABS
    # The search gives an unnamed indexer a name of its own (providers.runtime_provider_entry).
    searched = ("Torznab 1", *stored[1:])

    assert [row["minimum_seeders"] for row in rows(config)] == [4]
    assert prowlarr.minimum_seeders(config, searched) == 4


def test_the_key_of_an_indexer_leaves_out_its_secrets():
    key = minimum_seeders_key("A", "http://a.example:9117/api")

    assert minimum_seeders_key("A", " http://user:pass@a.example:9117/api?apikey=1 ") == key
    assert minimum_seeders_key("A", "http://a.example:9117/api2") != key
    assert minimum_seeders_key("B", "http://a.example:9117/api") != key
    assert minimum_seeders_key("A", "http://[bad/api") != key

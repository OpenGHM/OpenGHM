"""POST /repository/datasets/{id}/spool-check (ADR 0049): whether Anvil's spool cache holds a
draft's days. `slurm.run_remote` is replaced by a recorder, so no SSH runs and the toolkit prints
whatever a test says it printed (the contract of `openghm spool has`: JSON with `variant`, `years`,
`needed`, `missing` and `state`)."""

from __future__ import annotations

import asyncio
import json
import re
import shlex
from types import SimpleNamespace

import pytest
from slurmly.exceptions import SlurmlyError

from app.core.config import settings
from app.services import job_script, slurm, spool_check

from route_helpers import token_for
from test_job_checks import api, bucket, make_draft, owner, snapshots  # noqa: F401  (fixtures)

HOME = "/home/x-openghm/apps/openghm/abc1234"
HEADERS = token_for("owner")
ANSWER = {"variant": "192d4da7aa", "years": [2000, 2001], "needed": 730, "missing": 0, "state": "cached"}


@pytest.fixture(autouse=True)
def fresh():
    spool_check.reset()
    yield
    spool_check.reset()


class Remote:
    def __init__(self) -> None:
        self.calls: list[dict] = []
        self.answer: object = SimpleNamespace(exit_status=0, stdout=json.dumps(ANSWER), stderr="")

    def say(self, data) -> None:
        self.answer = SimpleNamespace(exit_status=0, stdout=json.dumps(data), stderr="")


@pytest.fixture
def remote(monkeypatch) -> Remote:
    fake = Remote()

    async def run_remote(command, **kw):
        fake.calls.append({"command": command, **kw})
        if isinstance(fake.answer, Exception):
            raise fake.answer
        return fake.answer

    monkeypatch.setattr(slurm, "run_remote", run_remote)
    monkeypatch.setattr(settings, "ANVIL_OPENGHM_HOME", HOME)
    return fake


def ask(api, db, snapshots, name="wyoming", headers=HEADERS, ids=None, **parameters):
    parameters = {**make_draft(db, snapshots, name)["parameters"], **parameters}
    body = {"parameters": parameters}
    if ids is not None:
        body["model_input_ids"] = ids
    return api.post(f"/api/v1/repository/datasets/{snapshots[name]}/spool-check", json=body, headers=headers)


@pytest.mark.parametrize("state", ["cached", "partial", "none", "unlisted", "unknown"])
def test_each_state_the_toolkit_gives_is_returned_with_when_it_was_checked(api, db, snapshots, remote, state):
    remote.say({**ANSWER, "state": state, "missing": 0 if state == "cached" else 12})
    response = ask(api, db, snapshots)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["state"] == state and body["variant"] == "192d4da7aa"
    assert body["needed"] == 730 and body["years"] == [2000, 2001]
    assert body["checked_at"].endswith(("Z", "+00:00"))


def test_a_state_this_gateway_does_not_know_is_unknown(api, db, snapshots, remote):
    remote.say({**ANSWER, "state": "weird"})
    assert ask(api, db, snapshots).json()["state"] == "unknown"


def test_the_command_has_the_snapshot_folder_and_no_changes_for_a_draft_at_its_defaults(api, db, snapshots, remote):
    ask(api, db, snapshots)
    (call,) = remote.calls
    words = shlex.split(call["command"])
    assert words[:3] == [HOME + "/bin/openghm", "spool", "has"]
    assert words[3] == f"{settings.ANVIL_CACHE_DIR}/snapshots/{snapshots['wyoming']}"
    assert words[-3:] == ["--config", HOME + "/gateway.toml", "--json"]
    assert "--changes" not in words and "--model-input" not in words and "mktemp" not in call["command"]
    assert call["timeout"] == 20 and call["operation"] == "spool_has" and call["retry_safe"] is True


def test_the_changes_file_is_the_one_a_submit_writes_and_is_removed_after(api, db, snapshots, remote):
    ask(api, db, snapshots, temporal_range_end="2000-01-31", custom_params={"Spinup.Start": "1999-01-01"})
    (call,) = remote.calls
    command = call["command"]
    heredoc = re.search(r"<<'OPENGHM_CHANGES'\n(.*?)\nOPENGHM_CHANGES\n", command, re.S).group(1)
    written = json.loads(heredoc)
    assert written["set"]["MT_Code_Name.Run_End"] == "2000-01-31"
    assert written["set"]["Spinup.Start"] == "1999-01-01"
    snapshot = db.datasets.docs[snapshots["wyoming"]]["document"]
    assert written["code_version"] == job_script.model_code_version(snapshot)
    # the text is render_changes_file's, byte for byte
    assert heredoc == job_script.render_changes_file(written["set"], written["code_version"])
    assert command.startswith("D=$(mktemp -d) || exit 1\ntrap 'rm -rf \"$D\"' EXIT\n")
    assert command.rstrip().endswith('--changes "$D/changes.json"')


def test_model_inputs_are_passed_only_when_the_list_differs_from_the_snapshots_own(api, db, snapshots, remote):
    snapshot = db.datasets.docs[snapshots["wyoming"]]["document"]
    own = [e["id"] for e in snapshot["uses"]["modelInputs"]]
    ask(api, db, snapshots, ids=own)
    assert "--model-input" not in shlex.split(remote.calls[-1]["command"])
    other = [*own[1:], own[0]] if len(own) > 1 else own
    if other != own:
        spool_check.reset()
        ask(api, db, snapshots, ids=other)
        words = shlex.split(remote.calls[-1]["command"])
        assert [words[i + 1] for i, w in enumerate(words) if w == "--model-input"] == other


def test_a_second_ask_of_the_same_draft_is_answered_from_memory(api, db, snapshots, remote):
    first = ask(api, db, snapshots).json()
    second = ask(api, db, snapshots).json()
    assert len(remote.calls) == 1 and second == first
    ask(api, db, snapshots, temporal_range_end="2000-01-31")  # another draft, another key
    assert len(remote.calls) == 2


def test_an_answer_is_kept_five_minutes_only(api, db, snapshots, remote, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(spool_check.time, "monotonic", lambda: clock[0])
    ask(api, db, snapshots)
    clock[0] += 299
    ask(api, db, snapshots)
    assert len(remote.calls) == 1
    clock[0] += 2
    ask(api, db, snapshots)
    assert len(remote.calls) == 2


@pytest.mark.parametrize(
    "failure",
    [
        SlurmlyError("down"),
        OSError("no route"),
        asyncio.TimeoutError(),
        SimpleNamespace(exit_status=1, stdout="", stderr="snapshot folder not found"),
        SimpleNamespace(exit_status=0, stdout="not json", stderr=""),
        SimpleNamespace(exit_status=0, stdout="[1]", stderr=""),
        SimpleNamespace(exit_status=0, stdout='{"nope": 1}', stderr=""),
    ],
)
def test_any_failure_is_unknown_with_200_and_is_not_kept(api, db, snapshots, remote, failure, caplog):
    remote.answer = failure
    response = ask(api, db, snapshots)
    assert response.status_code == 200
    body = response.json()
    assert body["state"] == "unknown" and body["variant"] is None and body["checked_at"]
    assert any(r.levelname == "WARNING" for r in caplog.records)
    remote.say(ANSWER)
    assert ask(api, db, snapshots).json()["state"] == "cached"  # asked again, the failure was not kept


def test_anvil_not_configured_is_unknown_and_runs_nothing(api, db, snapshots, remote, monkeypatch):
    monkeypatch.setattr(settings, "ANVIL_OPENGHM_HOME", "")
    assert ask(api, db, snapshots).json()["state"] == "unknown"
    assert remote.calls == []


def test_a_draft_that_cannot_be_rendered_is_unknown_and_runs_nothing(api, db, snapshots, remote):
    response = ask(api, db, snapshots, temporal_range_start="2001-01-01", temporal_range_end="2000-01-01")
    assert response.status_code == 200 and response.json()["state"] == "unknown"
    assert remote.calls == []


def test_the_seventh_ask_in_a_minute_is_429_and_another_person_is_not_limited(api, db, snapshots, remote):
    from app.core.roles import Role
    from route_helpers import make_user

    for day in range(1, 7):
        assert ask(api, db, snapshots, temporal_range_end=f"2000-01-{day:02d}").status_code == 200
    limited = ask(api, db, snapshots, temporal_range_end="2000-01-07")
    assert limited.status_code == 429 and limited.json()["detail"]["code"] == "rate_limited"
    db.users.docs["someone-else"] = make_user("someone-else")
    assert ask(api, db, snapshots, headers=token_for("someone-else")).status_code == 200


def test_the_limit_opens_again_after_a_minute(api, db, snapshots, remote, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(spool_check.time, "monotonic", lambda: clock[0])
    for _ in range(6):
        ask(api, db, snapshots)
    assert ask(api, db, snapshots).status_code == 429
    clock[0] += 61
    assert ask(api, db, snapshots).status_code == 200


def test_a_token_is_required(api, db, snapshots, remote):
    assert ask(api, db, snapshots, headers={}).status_code in (401, 403)
    assert remote.calls == []


def test_an_unknown_snapshot_is_a_404_and_a_bad_body_a_422(api, db, snapshots, remote):
    parameters = make_draft(db, snapshots, "wyoming")["parameters"]
    url = "/api/v1/repository/datasets/{}/spool-check"
    assert api.post(url.format("nope"), json={"parameters": parameters}, headers=HEADERS).status_code == 404
    assert api.post(url.format(snapshots["wyoming"]), json={"parameters": {}}, headers=HEADERS).status_code == 422
    assert remote.calls == []


def test_a_fresh_check_skips_the_kept_answer_and_keeps_the_new_one(api, db, snapshots, remote):
    ask(api, db, snapshots)
    ask(api, db, snapshots)
    assert len(remote.calls) == 1  # the second was answered from the kept one
    remote.say({**ANSWER, "state": "none"})
    answer = asyncio.run(spool_check.check(snapshots["wyoming"], None, None, fresh=True))
    assert answer.state == "none" and len(remote.calls) == 2
    assert asyncio.run(spool_check.check(snapshots["wyoming"], None, None)).state == "none"
    assert len(remote.calls) == 2

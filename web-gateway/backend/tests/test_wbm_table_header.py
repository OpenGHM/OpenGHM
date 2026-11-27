"""The columns of a model-input table, read the way WBM reads its header (`app.wbm_init.table_header`, `RIMS.pm`
`read_table`): the first line, a tab or a comma, quoted names, an ASCII-only file, no repeated name. The real Masks
table (`state.txt`, recorded under `tests/fixtures/model_input/16260387`) is the first case.
"""

from __future__ import annotations

import asyncio

import pytest

from app.services import tree_browse
from app.wbm_init import model_input, table_header
from app.wbm_init.model_input import Location
from app.wbm_init.table_header import TableHeader, parse
from s3_fake import MODEL_INPUTS, FakeBucket

MASKS = MODEL_INPUTS["16260387"]


@pytest.fixture
def bucket(monkeypatch) -> FakeBucket:
    model_input.reset()
    tree_browse.reset()
    fake = FakeBucket().install(monkeypatch)
    yield fake
    model_input.reset()
    tree_browse.reset()


def run(coro):
    return asyncio.run(coro)


def names(text: str) -> tuple[str, ...]:
    found = parse(text.encode("ascii"))
    assert found.error == "", found.error
    return found.columns


def test_a_tab_separated_header_is_read_as_it_is():
    assert names("Min\tMax\tred\tgreen\tblue\tname\n1\t2\t148\t166\t208\tAlabama (1)\n") == (
        "Min", "Max", "red", "green", "blue", "name",
    )


def test_a_comma_separated_header_with_quoted_names_and_blanks_around_them():
    assert names('ID,"Name of the state","a,b", x \r\n1,"Alabama",2,3\r\n') == ("ID", "Name of the state", "a,b", "x")


def test_a_quote_counts_only_right_after_the_separator_as_wbm_reads_it():
    # `(?:^|,)(?:"([^"]*)"|([^,]*))`: after a blank the quote is part of the text, which keeps it
    assert names('ID, "Name" ,x\n') == ("ID", '"Name"', "x")


def test_a_tab_in_the_first_line_decides_the_separator_so_a_comma_is_part_of_a_name():
    assert names("a,b\tc\n1\t2\n") == ("a,b", "c")


def test_blanks_at_the_left_of_the_line_and_white_space_at_its_end_are_trimmed():
    assert names("   ID\tNAME  \t \n1\tx\n") == ("ID", "NAME")


def test_a_table_of_columns_separated_by_blanks_is_one_column_for_wbm():
    # WBM is not told another separator for these tables: it does not split on blanks
    assert names("Min Max name\n1 2 Alabama\n") == ("Min Max name",)


def test_an_empty_name_is_not_a_column_that_can_be_chosen():
    assert names("a,b,\n1,2,3\n") == ("a", "b")


def test_a_header_with_no_data_rows_is_read():
    assert names("id,name\n") == ("id", "name")
    assert names("id,name") == ("id", "name")


def test_a_utf8_byte_order_mark_or_any_non_ascii_byte_is_refused_as_wbm_refuses_it():
    found = parse(b"\xef\xbb\xbfid,name\n1,x\n")
    assert found.columns == () and "not ASCII" in found.error
    assert "not ASCII" in parse("id,nom\n1,Zoë\n".encode()).error
    # a byte after the header line is as fatal to WBM; the head read here holds it when it is within it
    assert "not ASCII" in parse(b"id,name\n1,Zo\xc3\xab\n").error


def test_a_repeated_name_stops_wbm_and_is_said():
    assert "names \"id\" twice" in parse(b"id,name,id\n1,2,3\n").error
    assert "empty name twice" in parse(b"id,,name,\n1,2,3,4\n").error


def test_an_empty_table_and_a_line_with_no_name_are_said():
    assert parse(b"").error == "it is empty"
    assert parse(b"\n\n  \n").error == "it is empty"
    assert parse(b"\n1,2\n").error == "its first line names no column"


def test_a_first_line_longer_than_the_head_is_said():
    assert "longer than 64 KiB" in parse(b"a" * 100, complete=False).error
    assert parse(b"a,b\n" + b"1,2\n" * 10, complete=False).columns == ("a", "b")


# ---- reading it from the bucket -----------------------------------------------------------------


def test_the_real_state_table_of_the_masks_input_has_six_columns(bucket):
    bucket.add_model_input("16260387")
    found = run(table_header.header(Location("model-inputs", MASKS, "masks/state.txt")))
    assert found == TableHeader(("Min", "Max", "red", "green", "blue", "name"))


def test_a_header_is_read_once_and_the_head_only(bucket, monkeypatch):
    bucket.put(f"model-inputs/{MASKS}/t.csv", "id,name\n" + "1,x\n" * 200_000)  # about 800 KB
    asked = []
    real = tree_browse.read_range

    async def spy(kind, artifact_id, path, start, length):
        asked.append((start, length))
        return await real(kind, artifact_id, path, start, length)

    monkeypatch.setattr(tree_browse, "read_range", spy)
    where = Location("model-inputs", MASKS, "t.csv")
    first = run(table_header.header(where))
    assert first == TableHeader(("id", "name")) and run(table_header.header(where)) == first
    assert asked == [(0, table_header.HEAD_BYTES)]  # one ranged read of the head, and the second answer is kept


def test_a_table_that_is_not_there_or_cannot_be_read_has_an_error_and_never_raises(bucket):
    assert run(table_header.header(Location("model-inputs", MASKS, "nothing.csv"))).error == "it is not published"
    bucket.put(f"model-inputs/{MASKS}/t.csv", "a,b\n")
    bucket.fail = RuntimeError("the bucket is down")
    found = run(table_header.header(Location("model-inputs", MASKS, "t.csv")))
    assert found.columns == () and "could not be read right now" in found.error


# ---- the Group column of a crop parameter table (read_land_param) -----------------------------------------


def test_the_groups_of_a_tab_separated_crop_table_count_their_rows():
    data = b"Land_ID\tGroup\tPriority\nA\tIrrigated_av\t1\nB\tIrrigated_av\t2\nC\tRainfed_av\t3\nD\tFallow\t4\n\n"
    found = table_header.parse_groups(data)
    assert found.groups == {"Irrigated_av": 2, "Rainfed_av": 1, "Fallow": 1} and found.error == ""


def test_a_comma_table_and_quoted_cells_and_a_row_without_a_group():
    data = b'Land_ID,Comment,Group\r\n1,"a, b",Irrigated\r\n2,x,\r\n3,y, Rainfed \r\n'
    assert table_header.parse_groups(data).groups == {"Irrigated": 1, "Rainfed": 1}


def test_a_table_without_a_group_column_or_not_ascii_has_no_groups():
    assert "no Group column" in table_header.parse_groups(b"Land_ID\tName\nA\tB\n").error
    assert "not ASCII" in table_header.parse_groups("Land_ID\tGroup\nA\tIrrigatedé\n".encode()).error
    assert table_header.parse_groups(b"").error


def test_a_table_cut_off_in_the_middle_of_a_row_leaves_that_row_out():
    found = table_header.parse_groups(b"Land_ID\tGroup\nA\tIrrigated_av\nB\tRainf", complete=False)
    assert found.groups == {"Irrigated_av": 1} and found.complete is False

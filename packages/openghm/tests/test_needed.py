"""Which files of its model inputs a run needs (ADR 0062)."""

from __future__ import annotations

from datetime import date, timedelta

import pytest

from openghm import needed

PRECIP = """{ Code_Name => 'p', Time_Series => 'daily', Start_Date => '1980-01-01', End_Date => '2024-12-31',
  File_Path => '/wbm/data/climate/_YEAR_/P._YEAR_-_MONTH_-_DAY_.nc;' }"""
CLIM = """{ Code_Name => 'ev', Time_Series => 'daily_clim', Start_Date => '0000-01-01', End_Date => '0000-12-31',
  File_Path => '/wbm/data/climate/ev.nc;' }"""
MONTHLY = """{ Code_Name => 'g', Time_Series => 'monthly', Start_Date => '1980-01-00', End_Date => '2012-12-00',
  File_Path => '/wbm/data/glaciers/g__YEAR__m.nc;' }"""


def run(start="2010-03-10", end="2010-04-20", extra=""):
    return f"{{ MT_Code_Name => {{ Run_Start => '{start}', Run_End => '{end}' }}, {extra} }}"


def day(d: date) -> str:
    return f"climate/{d.year}/P.{d.isoformat()}.nc"


def days(n: needed.Needed, first=date(1980, 1, 1), last=date(2024, 12, 31)):
    out, d = [], first
    while d <= last:
        if n.needs(day(d)):
            out.append(d)
        d += timedelta(days=1)
    return out


def span(first, last):
    return {first + timedelta(days=i) for i in range((last - first).days + 1)}


Y2001 = span(date(2001, 1, 1), date(2001, 12, 31))
FIRST = {date(1980, 1, 1)}


def test_the_days_are_the_run_its_margin_the_first_file_and_2001():
    n = needed.select(run(), [PRECIP, CLIM, MONTHLY])
    assert n.unclear is None
    assert set(days(n)) == span(date(2010, 2, 1), date(2010, 5, 31)) | FIRST | Y2001


def test_the_spin_up_is_a_period_of_its_own():
    n = needed.select(run(extra="Spinup => { Start => '1990-01-01', End => '1990-12-31', Loops => 5 }"), [PRECIP])
    assert set(days(n)) == (span(date(1989, 12, 1), date(1991, 1, 31)) | span(date(2010, 2, 1), date(2010, 5, 31))
                            | FIRST | Y2001)


def test_a_run_with_no_start_begins_at_its_spin_up():
    # the published wbm_test.init of the v2 snapshot
    n = needed.select("{ MT_Code_Name => { Run_End => '2001-12-31' }, "
                      "Spinup => { Loops => 1, Start => '2000-01-01', End => '2000-12-31' } }", [PRECIP])
    assert set(days(n)) == span(date(1999, 12, 1), date(2002, 1, 31)) | FIRST


def test_month_and_year_dates_cover_the_whole_month_and_year():
    assert set(days(needed.select(run("2010-03-00", "2010-04-00"), [PRECIP]))) == (
        span(date(2010, 2, 1), date(2010, 5, 31)) | FIRST | Y2001)
    assert set(days(needed.select(run("2010-00-00", "2011-00-00"), [PRECIP]))) == (
        span(date(2009, 12, 1), date(2012, 1, 31)) | FIRST | Y2001)


def test_another_date_of_the_init_brings_its_month():
    n = needed.select(run(extra="Glaciers => { glVolScaleDate => '1995-07-15' }"), [PRECIP])
    assert n.needs(day(date(1995, 7, 1))) and not n.needs(day(date(1996, 7, 1)))


def test_what_no_dated_daily_dataset_describes_is_always_needed():
    n = needed.select(run(), [PRECIP, CLIM, MONTHLY])
    for rel in ("climate/ev.nc", "glaciers/g_1980_m.nc", "network/x.asc", "climate/1995/readme.txt",
                "climate/1995/P.1995-13-01.nc", "data_init/p.init"):
        assert n.needs(rel) and not n.is_dated(rel)


def test_a_file_that_two_kinds_of_dataset_describe_is_needed():
    same = MONTHLY.replace("glaciers/g__YEAR__m.nc", "climate/_YEAR_/P._YEAR_-_MONTH_-_DAY_.nc")
    assert needed.select(run(), [PRECIP, same]).needs(day(date(1995, 7, 1)))
    one = CLIM.replace("climate/ev.nc", "climate/1995/P.1995-07-01.nc")
    n = needed.select(run(), [PRECIP, one])
    assert n.needs(day(date(1995, 7, 1))) and not n.needs(day(date(1995, 7, 2)))


def test_a_copy_that_starts_later_keeps_its_own_first_day():
    copy = PRECIP.replace("1980-01-01", "1995-07-01")
    n = needed.select(run(), [PRECIP, copy])
    assert n.needs(day(date(1995, 7, 1))) and n.needs(day(date(1980, 1, 1)))
    assert not n.needs(day(date(1995, 7, 2)))


def test_part_days_and_a_valid_range_are_read():
    hourly = PRECIP.replace("'daily'", "'daily{8}'").replace("'/wbm", "'(1e20,1e5):/wbm").replace("_DAY_", "_DAY_T_HOUR_")
    n = needed.select(run(), [hourly])
    assert n.needs("climate/2010/P.2010-03-10T03.nc") and not n.needs("climate/1995/P.1995-03-10T03.nc")


def test_a_file_a_year_is_needed_when_any_of_its_days_is():
    yearly = PRECIP.replace("P._YEAR_-_MONTH_-_DAY_.nc", "P._YEAR_.nc")
    n = needed.select(run(), [yearly])
    assert [y for y in range(1980, 2025) if n.needs(f"climate/{y}/P.{y}.nc")] == [1980, 2001, 2010]


@pytest.mark.parametrize("init", [
    "{ MT_Code_Name => { Run_Start => '2010-03-10' } }",                       # no end: to the end of the forcing
    "{ MT_Code_Name => { Run_End => '2010-03-10' } }",
    "{ MT_Code_Name => { Run_Start => '2011-01-01', Run_End => '2010-01-01' } }",
    "{ MT_Code_Name => '/wbm/wbm_init/mt.init' }",
    "{ Spinup => { End => '1990-01-01' }, MT_Code_Name => { Run_Start => '2010-01-01', Run_End => '2010-12-31' } }",
    "{ Spinup => 'spin.init', MT_Code_Name => { Run_Start => '2010-01-01', Run_End => '2010-12-31' } }",
    "{ ID => 'x' }",
    "not an init",
])
def test_dates_that_are_not_clear_need_every_file(init):
    n = needed.select(init, [PRECIP])
    assert n.spans is None and n.unclear
    assert n.needs(day(date(1995, 7, 1)))


def test_a_dataset_that_cannot_be_read_needs_every_file():
    n = needed.select(run(), [PRECIP, "{ broken"])
    assert n.spans is None and n.needs(day(date(1995, 7, 1)))


@pytest.mark.parametrize("series", ["daily_clim", "", "daily:/wbm/data/dates.csv", "8day", "monthly"])
def test_only_plain_daily_series_are_trimmed(series):
    n = needed.select(run(), [PRECIP.replace("'daily'", f"'{series}'")])
    assert n.needs(day(date(1995, 7, 1)))


def test_a_dataset_written_inside_the_run_init_counts():
    n = needed.select(run(extra=f"MT_airT => {{ Primary => {PRECIP} }}"), [])
    assert n.needs(day(date(2010, 3, 1))) and n.needs(day(date(1980, 1, 1))) and not n.needs(day(date(1995, 7, 1)))

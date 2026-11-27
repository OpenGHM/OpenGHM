"""The ``DataID_DB.csv`` that a WBM 26.10.0 run needs at ``/wbm/data`` (ADR 0051).

``RIMS::WBM::make_dataCube`` (``lib_dir/RIMS/WBM.pm`` line 1056) always adds ``country_6min`` and
``riverbasinmask_207`` to the Polygon_Aggregation IDs ("Required for Web-RIMS TS graph to work") and
line 1146 reads each one's attributes from the Magic Table ``MT_file`` of ``WBM.conf``,
``/wbm/data/DataID_DB.csv``. No model input has that file, so every such run died with ``Couldn't open
/wbm/data/DataID_DB.csv`` before it simulated (SLURM 22437058). Only these two metadata rows are
read; the mask files they name are never opened in a normal run. With this file the same run
completed (SLURM 22437190). The text is the header and the two rows, verbatim, of ``data/DataID_DB.csv``
of upstream OpenGHM/WBM commit 9fa6d0a. Any other Magic Table ID still fails.
"""

from __future__ import annotations

import posixpath
from typing import Optional

from .types import GeneratedFile

FILENAME = "DataID_DB.csv"

_HEADER = (
    "Code_Name\tData_Cube\tProject\tTime_Series\tStart_Date\tEnd_Date\tLegend_File\tLegend_Img\tName\t"
    "Param_Name\tVar_Name\tUnits\tVar_Scale\tVar_Offset\tOrig_Units\tBands\tShade_factor\tShade_Default\t"
    "Processing\tProjection\tRound\tMetadataLink\tFile_Path\tData_Attrib\tPoint_Data\t"
    "Polygon_Aggregation\tDownloadLink\tCreator\tVersion\tCitation\tDate\tLicense\tAssociatedCode\t"
    "DOI\tWMS\tNotes"
)
_COUNTRY = (
    "country_6min\t\t\t\t\t\t\tempty.png\tCountry ID\tID\t\t\t\t\t\t\t100\thide:0:0\tnoScale\tepsg:4326\t%d\t"
    "no_metadata.htm\t(1e20,1e6):/wbm/data/masks/country_6min.ascii;\t"
    "ID:CountryName:/wbm/data/masks/CountryAttributes.csv\t\t\t\t\t\t\t\t\t\t\t\t"
)
_BASIN = (
    "riverbasinmask_207\t\t\t\t\t\trandom.txt:/wbm/data/masks/basin_6min_207_4c.ascii\tempty.png\t"
    "Watershed ID, STN-6, v.2.7\tID\t\t\t\t\t\t\t\thide:0:0\tnoScale:noOffsite:scale=0,15\tepsg:4326\t%d\t"
    "http://www.wsag.unh.edu/arctic/RIMS-Old/group/Data/STN/STN.html\t"
    "(1e20,1e6):/wbm/data/masks/basin_6min_207.ascii;\t"
    "ID:Name:/wbm/data/masks/basin_6min_207.txt\t\t\t\t\t\t\t\t\t\t\t\t"
)
CONTENT = "\n".join((_HEADER, _COUNTRY, _BASIN)) + "\n"


def generated_file(view_root: str, *, has_lib_dir: bool, provided: Optional[bool]) -> Optional[GeneratedFile]:
    """The file for the run's view ``view_root``: only for a code tree with ``lib_dir/``, and not when a
    model input has its own (``provided``; ``None`` when the inputs are not cached here to ask)."""
    if not has_lib_dir or provided:
        return None
    return GeneratedFile(posixpath.join(view_root, FILENAME), CONTENT)

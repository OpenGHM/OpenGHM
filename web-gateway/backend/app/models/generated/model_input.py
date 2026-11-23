# GENERATED -- do not edit by hand. Run 'just codegen' to regenerate.
# Source: schemas/model-input-spec/metadata/1.0.0.json

from __future__ import annotations

from datetime import date
from enum import Enum

from pydantic import (
    AnyUrl,
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    PositiveFloat,
    RootModel,
    confloat,
    conint,
    constr,
)


class TemporalCoverage(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    start: date
    end: date


class Unit(Enum):
    arc_minute = 'arc-minute'
    arc_second = 'arc-second'
    degree = 'degree'


class Resolution(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    value: PositiveFloat
    unit: Unit


class TemporalCoverage1(BaseModel):
    """
    Omitted for a climatological record: the staged data marks 'no real date' with a 0000 placeholder year, which is not a valid date and is not carried here rather than being transcribed.
    """

    model_config = ConfigDict(
        extra='forbid',
    )
    start: date
    end: date


class Dataset(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    code: constr(min_length=1) = Field(
        ...,
        description="The record's own Code_Name field. Not assumed from its filename, and not unique: two datasets may declare the same one.",
    )
    init: constr(pattern=r'^[^/].*\.init$') = Field(
        ...,
        description="Path relative to this input's root, e.g. climate/precip/merra2_prectotcorr_d.init. Identifies the dataset.",
    )
    category: constr(min_length=1) = Field(
        ...,
        description="The record's category field: a top-level label of categories/1.0.0.json, equal to the input's own.",
    )
    subcategory: constr(min_length=1) | None = Field(
        None,
        description="The record's subcategory field, when it has one: a label under the dataset's category, at any depth.",
    )
    name: constr(min_length=1) | None = Field(
        None,
        description="The record's Name field. Optional: present on ordinary MT records, but not guaranteed on every shape this array may need to describe in future.",
    )
    unit: constr(min_length=1) | None = Field(
        None,
        description="The record's Units field, same rule as a snapshot's inputVariables[].unit — not Orig_Units. Optional and, deliberately, never an empty string: several staged records (crop coefficients, added-water fractions) declare Units as the empty string because the quantity is dimensionless, and an absent field says that more plainly than a quoted nothing.",
    )
    timeSeries: constr(min_length=1) | None = Field(
        None,
        description="The record's Time_Series field, e.g. daily, monthly, yearly, daily_clim, yearly_clim — a _clim suffix marks a climatology (a repeating annual cycle, not a dated series). Free text, not an enum: the staged data already uses more values than the snapshot spec's forcing-role table anticipated, and this array describes ancillary data in general, not only forcing.",
    )
    temporalCoverage: TemporalCoverage1 | None = Field(
        None,
        description="Omitted for a climatological record: the staged data marks 'no real date' with a 0000 placeholder year, which is not a valid date and is not carried here rather than being transcribed.",
    )
    project: constr(min_length=1) | None = Field(
        None,
        description="The record's Project field. Present on the climate forcing records (e.g. MERRA2); most other ancillary records in the staged data do not carry one.",
    )
    metadataLink: AnyUrl | None = Field(
        None, description="The record's MetadataLink field, when it has one."
    )
    citation: constr(min_length=1) = Field(
        ...,
        description="The record's citation, kept as the free string it already is rather than parsed. Required: the record's citation field, or, when it has none, its Comment when that holds a DOI.",
    )


class Tag(Enum):
    publication = 'publication'
    tutorial = 'tutorial'
    test = 'test'
    ancillary_data = 'ancillary-data'
    climate_forcing = 'climate-forcing'
    river_network = 'river-network'


class CreatorItem(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    name: constr(min_length=1)
    email: EmailStr | None = None
    orcid: constr(pattern=r'^[0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{3}[0-9X]$') | None = None


class Keyword(RootModel[constr(min_length=1)]):
    root: constr(min_length=1)


class RelatedLinkItem(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    relation: constr(min_length=1)
    roleName: str | None = None
    url: AnyUrl
    doi: constr(pattern=r'^10\.\d{4,9}/\S+$') | None = None
    description: str | None = None


class Kind(Enum):
    snapshot = 'snapshot'
    modelInput = 'modelInput'


class IsBasedOnItem(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    kind: Kind
    id: constr(pattern=r'^[0-9a-f]{64}$') = Field(
        ...,
        description='The minted id of that artifact: 256 bits as lowercase hex (ADR 0014).',
    )


class OpenGHMCitationBlock(BaseModel):
    """
    The 'who published this, and how to cite it' block, shared by every OpenGHM artifact spec (snapshot, model input) rather than defined once per spec (ADR 0018). Field names are schema.org/Dataset property names on purpose, so a JSON-LD island can be generated for Google Dataset Search at render time (see metadata-format.md#notes) — that projection is generated, never stored.
    """

    model_config = ConfigDict(
        extra='forbid',
    )
    name: constr(min_length=1)
    description: constr(min_length=1)
    datePublished: date
    tags: list[Tag] = Field(
        ...,
        description="What this artifact is for or contains, picked from a closed list so the catalogue's Tags filter stays usable. One or more. Adding a value to the list is an additive MINOR change — see metadata-format.md#abouttags.",
        min_length=1,
    )
    creator: list[CreatorItem] = Field(..., min_length=1)
    license: str = Field(
        ..., description='A bare SPDX identifier, e.g. GPL-3.0-only. Not a URL.'
    )
    keywords: list[Keyword] = Field(..., min_length=1)
    url: AnyUrl = Field(
        ...,
        description="The canonical gateway URL, built from the artifact's minted id — never from its slug, which can be renamed later (see metadata-format.md).",
    )
    relatedLink: list[RelatedLinkItem] | None = None
    isBasedOn: list[IsBasedOnItem] | None = Field(
        None,
        description="The published artifacts this one was derived from, by minted id: a snapshot published from a run of another snapshot names that snapshot (kind 'snapshot'). Optional, and absent for an artifact that was not derived from another published one. It is provenance for a reader, not something a run resolves — what a snapshot depends on stays in 'uses'. See metadata-format.md#aboutisbasedon.",
        min_length=1,
    )


class Units(Enum):
    """
    The unit the four limits are expressed in. One value today, because WBM refuses to run a network that is not geographic — same reasoning as runtime.execution.cluster. A second unit is an additive MINOR bump.
    """

    Decimal_degrees = 'Decimal degrees'


class Projection(Enum):
    """
    The coordinate reference system of the grid this coverage describes. One value, because WBM dies on any other — see metadata-format.md#spatialcoverage. A source projection may be an EPSG code, a Proj4 string or WKT, so the generator recognises the CRS and emits this form, rather than transcribing the source's spelling. A second value is an additive MINOR bump, and would come with a native-CRS block rather than alone.
    """

    EPSG_4326 = 'EPSG:4326'


class OpenGHMSpatialCoverage(BaseModel):
    """
    A bounding box in DCMI Box element names, shared by every OpenGHM artifact spec (ADR 0018) — see metadata-format.md#spatialcoverage for why. The DCMI `box`, `name`, `uplimit`, `downlimit` and `zunits` elements are deliberately absent: `box` restates the four limits, and the rest describe a vertical extent WBM does not model.
    """

    model_config = ConfigDict(
        extra='forbid',
    )
    northlimit: confloat(ge=-90.0, le=90.0)
    southlimit: confloat(ge=-90.0, le=90.0)
    eastlimit: confloat(ge=-180.0, le=180.0)
    westlimit: confloat(ge=-180.0, le=180.0)
    units: Units = Field(
        ...,
        description='The unit the four limits are expressed in. One value today, because WBM refuses to run a network that is not geographic — same reasoning as runtime.execution.cluster. A second unit is an additive MINOR bump.',
    )
    projection: Projection = Field(
        ...,
        description="The coordinate reference system of the grid this coverage describes. One value, because WBM dies on any other — see metadata-format.md#spatialcoverage. A source projection may be an EPSG code, a Proj4 string or WKT, so the generator recognises the CRS and emits this form, rather than transcribing the source's spelling. A second value is an additive MINOR bump, and would come with a native-CRS block rather than alone.",
    )


class Coverage(BaseModel):
    """
    The extent of the input as a whole — the union of what its networks and datasets cover. temporalCoverage is optional because a model input can be a static/climatological reference (soil properties, crop coefficients) with no real calendar period at all; when every dataset the input carries is climatological, there is nothing true to put here.
    """

    model_config = ConfigDict(
        extra='forbid',
    )
    spatialCoverage: OpenGHMSpatialCoverage
    temporalCoverage: TemporalCoverage | None = None


class Network(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    file: constr(min_length=1) = Field(
        ...,
        description="Path relative to this input's root, e.g. network/hyd_5m_CONUS_mississippi_patched.asc.",
    )
    cells: conint(ge=1) | None = Field(
        None,
        description='The number of cells WBM simulates on this network, as WBM logs it ("WBM Network cells").',
    )
    spatialCoverage: OpenGHMSpatialCoverage | None = None
    resolution: Resolution | None = None


class OpenGHMModelInputMetadata(BaseModel):
    """
    metadata.json for one published model input (ADR 0015, ADR 0045) — the data of one top-level category (climate, soil, crops, ...) that a WBM run reads. Grouped the same way the snapshot spec is: about (a person, at publish), category (the input's, from categories/1.0.0.json), coverage and datasets (derived from the input's own .init files), networks (the river-network files it carries). See docs/reference/metadata-format.md.
    """

    model_config = ConfigDict(
        extra='forbid',
    )
    field_schema: AnyUrl = Field(
        ...,
        alias='$schema',
        description="This document's own schema version URL, e.g. https://schemas.openghm.org/model-input-spec/metadata/1.0.0.json.",
    )
    id: constr(pattern=r'^[0-9a-f]{64}$') = Field(
        ...,
        description="Minted at publish, same rule as a snapshot's id (ADR 0014): 256 random bits as lowercase hex, not derived from content. Every snapshot whose run reads this input lists it in uses.modelInputs.",
    )
    slug: constr(pattern=r'^[a-z0-9][a-z0-9_.-]*$') = Field(
        ...,
        description="The human name at publish time. Not part of the S3 key; a catalog maps slug to id for browsing, same rule as a snapshot's slug.",
    )
    category: constr(min_length=1) = Field(
        ...,
        description="A top-level label of categories/1.0.0.json (the file next to this spec's metadata/ and layout/). Every dataset of the input has it.",
    )
    about: OpenGHMCitationBlock
    coverage: Coverage = Field(
        ...,
        description='The extent of the input as a whole — the union of what its networks and datasets cover. temporalCoverage is optional because a model input can be a static/climatological reference (soil properties, crop coefficients) with no real calendar period at all; when every dataset the input carries is climatological, there is nothing true to put here.',
    )
    networks: list[Network] | None = Field(
        None,
        description="River-network / grid-definition files this input carries under network/ — what a snapshot's simulation.spatialCoverage and resolution are actually computed from when its Network key points into a linked model input rather than a bundled copy.",
    )
    datasets: list[Dataset] = Field(
        ...,
        description="One entry per .init file anywhere in the input's tree (ADR 0045), not only under data_init/ — the data a WBM run reads, each described by its own .init. A dataset is identified by its `init` path, unique within the array; JSON Schema cannot express that, so the generator and the validator enforce it, the same limitation as inputVariables[].role in the snapshot spec. `code` is read from the file and need not be unique.",
        min_length=1,
    )

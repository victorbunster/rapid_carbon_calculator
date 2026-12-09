"""Interface of the climate-data module (not implemented yet).

A later version will read a self-hosted ERA5-Land dataset (hourly 2 m air temperature and
other variables on a 0.1° grid) and derive heating and cooling degree days (HDD, CDD) and other
climate parameters for a site. This file fixes the contract between that module and the rest
of the app so the location picker, the HTTP API (tools/serve.py, GET /api/climate) and the
browser client (src/climate/climate.js) can already be wired up:

    from climate import ClimateQuery, get_provider, ClimateNotAvailable
    q = ClimateQuery.from_location(location)       # a Location dict from tools/locations.py
    try:
        summary = get_provider().summary(q)        # a ClimateSummary dict, see below
    except ClimateNotAvailable as e:
        ...                                        # no data installed / not implemented yet

Input: only coordinates (WGS84 decimal degrees) and, when known, the site elevation in metres.
The provider snaps them to the nearest ERA5-Land grid cell itself, and may use the difference
between site and grid-cell elevation for a lapse-rate correction.

ClimateSummary (JSON-serialisable dict; every temperature in °C, degree days in K·day):

    {
      "source":  "ERA5-Land",
      "query":   {"latitude", "longitude", "elevation"},
      "grid":    {"latitude", "longitude", "elevation", "distanceKm"},   # the cell used
      "period":  {"start": 1991, "end": 2020},                         # whole years
      "hdd":     {"base": 18.0, "annual": float, "monthly": [12 floats]},
      "cdd":     {"base": 18.0, "annual": float, "monthly": [12 floats]},
      "temperature": {"annualMean", "monthlyMean": [12], "designHeating", "designCooling"},
      "notes":   [str]
    }
"""

from __future__ import annotations

import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Protocol

sys.path.insert(0, str(Path(__file__).resolve().parent))
import locations  # noqa: E402

DATA = Path(__file__).resolve().parent.parent / "data" / "climate" / "era5-land"

DEFAULT_PERIOD = (1991, 2020)
DEFAULT_BASE_C = 18.0


class ClimateNotAvailable(RuntimeError):
    """The climate data for this request cannot be provided (not installed, out of coverage, or not implemented)."""


@dataclass(frozen=True)
class ClimateQuery:
    latitude: float
    longitude: float
    elevation: float | None = None
    period: tuple[int, int] = DEFAULT_PERIOD
    heating_base: float = DEFAULT_BASE_C
    cooling_base: float = DEFAULT_BASE_C
    variables: tuple[str, ...] = field(default=("hdd", "cdd"))

    def __post_init__(self):
        lat, lon = locations.validate_coordinates(self.latitude, self.longitude)
        object.__setattr__(self, "latitude", lat)
        object.__setattr__(self, "longitude", lon)
        if self.elevation is not None:
            object.__setattr__(self, "elevation", float(self.elevation))
        start, end = self.period
        if not 1950 <= start <= end:
            raise ValueError(f"period {self.period} is not a range of years from 1950 (ERA5-Land starts in 1950)")

    @classmethod
    def from_location(cls, loc: dict, **options) -> "ClimateQuery":
        """From a Location dict (search result, map pin or a project's site)."""
        return cls(latitude=loc["latitude"], longitude=loc["longitude"], elevation=loc.get("elevation"), **options)

    def to_dict(self) -> dict:
        d = asdict(self)
        d["period"] = list(self.period)
        d["variables"] = list(self.variables)
        return d


class ClimateProvider(Protocol):
    name: str

    def summary(self, query: ClimateQuery) -> dict:
        """A ClimateSummary for the query; raises ClimateNotAvailable when it cannot."""
        ...


class Era5LandProvider:
    """Placeholder for the ERA5-Land reader. It validates the query and reports that no data is installed."""

    name = "ERA5-Land"

    def __init__(self, data_dir: Path = DATA):
        self.data_dir = Path(data_dir)

    def available(self) -> bool:
        return False

    def summary(self, query: ClimateQuery) -> dict:
        raise ClimateNotAvailable(
            "Climate data is not available yet: the ERA5-Land module has not been implemented "
            f"(expected data in {self.data_dir.relative_to(Path(__file__).resolve().parent.parent).as_posix()})."
        )


def get_provider() -> ClimateProvider:
    return Era5LandProvider()

import json
import sys
from pathlib import Path

import pytest

UPDATER = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(UPDATER))


@pytest.fixture
def baseline():
    return json.loads((UPDATER / "baseline.json").read_text())

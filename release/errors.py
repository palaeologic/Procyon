"""The one exception whose message is safe to log."""

from collections import Counter


class ReleaseError(Exception):
    """Names a file or graph, a check and a count. Never a value, label or IRI from the data."""


class Problems:
    """Counts refused statements by file and check, so one run reports all of them."""

    def __init__(self) -> None:
        self._counts: Counter[tuple[str, str]] = Counter()

    def add(self, where: str, check: str, count: int = 1) -> None:
        if count:
            self._counts[where, check] += count

    def stop_if_any(self) -> None:
        if self._counts:
            raise ReleaseError("\n".join(
                f"{where}: {check} ({count} statement{'' if count == 1 else 's'})"
                for (where, check), count in sorted(self._counts.items())))

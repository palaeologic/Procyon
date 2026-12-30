"""Publish a large synthetic release and report time and peak memory for each step.

    python bench/release.py [--records 500000] [--links 1000000] [--keep DIR]

The records are shaped like the demo's and use its ontology, shapes and policy.
"""

from argparse import ArgumentParser
from collections.abc import Callable, Iterator
from contextlib import contextmanager
import json
import os
from pathlib import Path
from random import Random
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import perf_counter

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from release import build, publish, records, reasoner, shapes, store, verify  # noqa: E402

DEMO = ROOT / "demo"
PREFIXES = """@prefix : <https://example.org/procyon/demo/terms#> .
@prefix id: <https://example.org/procyon/demo/id/> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
"""
# Class, name of its records, and share of all records.
KINDS = (("Collection", "collection", 0.002), ("Allele", "allele", 0.01),
         ("AntigenOrf", "orf", 0.03), ("Target", "target", 0.05),
         ("Peptide", "peptide", 0.258), ("Receptor", "receptor", 0.65))


def generate(path: Path, total: int, links: int) -> None:
    random = Random(1)
    counts = {name: max(8, int(total * share)) for _, name, share in KINDS}
    counts["receptor"] += total - sum(counts.values())
    left = links

    def some(predicate: str, name: str, count: int = 1) -> str:
        nonlocal left
        chosen = random.sample(range(counts[name]), count)
        left -= count
        return f" ; :{predicate} " + " , ".join(f"id:{name}{i}" for i in chosen)

    with path.open("w") as file:
        file.write(PREFIXES)
        for kind, name, _ in reversed(KINDS):
            for i in range(counts[name]):
                line = (f'id:{name}{i} a :{kind} ; rdfs:label "{name.title()} {i}"'
                        f' ; skos:notation "{name[0].upper()}-{i}"')
                if name == "collection":
                    if i % 6 < 5 and i + 1 < counts[name]:
                        line += f" ; :partOf id:collection{i + 1}"
                        left -= 1
                    file.write(line + " .\n")
                    continue
                line += (f' ; :status "Recorded" ; :batch {i % 12 + 1}'
                         f' ; :recordedOn "2026-{i % 12 + 1:02}-{i % 28 + 1:02}"^^xsd:date')
                if name in ("target", "receptor") and i % 3:
                    line += some("cataloguedIn", "collection")
                if name == "peptide":
                    line += some("derivedFrom", "orf")
                if name == "target":
                    line += some("includesPeptide", "peptide", 1 + i % 3)
                    if i % 24:
                        line += some("includesAllele", "allele")
                file.write(line + " .\n")
        # Links to receptors make up the rest, from a few for some targets to many for others.
        while left > 0:
            for i in range(counts["target"]):
                if left <= 0:
                    break
                count = min(left, 1 + (i * 7) % 40)
                file.write(f"id:target{i}{some('recordedReceptor', 'receptor', count)[2:]} .\n")


def configure(folder: Path) -> Path:
    config = json.loads((DEMO / "release-1.json").read_text())
    graphs = config["graphs"][:2]
    graphs[0]["files"] = [{"path": str(DEMO / "ontology.ttl")}]
    graphs[1]["files"] = [{"path": "records.ttl"}]
    config.update(graphs=graphs, policy=str(DEMO / "policy.json"),
                  shapes=str(DEMO / "shapes.ttl"))
    path = folder / "release.json"
    path.write_text(json.dumps(config))
    return path


class Meter:
    """Adds up the time in each step and samples memory while it runs."""

    def __init__(self) -> None:
        self.seconds: dict[str, float] = {}
        self.peaks: dict[str, int] = {}
        self._steps = ["other work"]
        self._since = perf_counter()

    @contextmanager
    def sampling(self) -> Iterator[None]:
        done = Event()

        def sample() -> None:
            while not done.wait(0.25):
                # Unlike getrusage, ps gives memory now instead of the highest ever.
                kilobytes = int(subprocess.check_output(
                    ["ps", "-o", "rss=", "-p", str(os.getpid())]))
                step = self._steps[-1]
                self.peaks[step] = max(self.peaks.get(step, 0), kilobytes)

        thread = Thread(target=sample, daemon=True)
        thread.start()
        yield
        done.set()
        thread.join()
        self._credit()

    def _credit(self) -> None:
        now = perf_counter()
        step = self._steps[-1]
        self.seconds[step] = self.seconds.get(step, 0) + now - self._since
        self._since = now

    def watch(self, owner: object, name: str, step: str) -> None:
        """Charge everything inside one function to `step`."""
        original: Callable = getattr(owner, name)

        def timed(*args: object, **kwargs: object) -> object:
            self._credit()
            self._steps.append(step)
            try:
                return original(*args, **kwargs)
            finally:
                self._credit()
                self._steps.pop()

        setattr(owner, name, timed)

    def report(self, title: str) -> None:
        print(f"{title:<34}{'seconds':>9}{'peak GB':>9}")
        for step, seconds in self.seconds.items():
            print(f"  {step:<32}{seconds:>9.1f}{self.peaks.get(step, 0) / 1024 ** 2:>9.2f}")
        print(f"  {'total':<32}{sum(self.seconds.values()):>9.1f}"
              f"{max(self.peaks.values(), default=0) / 1024 ** 2:>9.2f}", flush=True)


def measured(title: str, steps: list[tuple[object, str, str]], run: Callable[[], object]) -> None:
    meter = Meter()
    for step in steps:
        meter.watch(*step)
    with meter.sampling():
        run()
    meter.report(title)


def main() -> None:
    parser = ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--records", type=int, default=500_000)
    parser.add_argument("--links", type=int, default=1_000_000)
    parser.add_argument("--keep", metavar="DIR", type=Path, help="write here and leave the files")
    options = parser.parse_args()
    with TemporaryDirectory() as temporary:
        folder = options.keep or Path(temporary)
        folder.mkdir(parents=True, exist_ok=True)
        generate(folder / "records.ttl", options.records, options.links)
        config = configure(folder)
        target = store.Store(folder / "releases")
        # Publish and verify in processes of their own, so neither inherits the other's memory.
        for name in ("publish", "verify"):
            if os.fork() == 0:
                if name == "publish":
                    measured("Publish", [
                        (records.RecordReader, "read", "read, screen and classify"),
                        (records.RecordReader, "finish", "check the graph as a whole"),
                        (shapes.Shapes, "missing", "validate with SHACL"),
                        (reasoner, "infer", "calculate conclusions"),
                        (build, "conclude", "calculate conclusions"),
                        (store.Store, "put", "write files"),
                    ], lambda: publish.publish(config, target))
                else:
                    measured("Verify", [], lambda: verify.verify(target))
                os._exit(0)
            if os.wait()[1]:
                sys.exit(f"{name} failed")
        for folder_name in ("graphs", "rdf"):
            size = sum(path.stat().st_size for path in (target.root / folder_name).iterdir())
            print(f"{folder_name}: {size / 1024 ** 2:.0f} MB")


if __name__ == "__main__":
    main()

"""Publish, inspect and withdraw releases. Messages never contain anything from the data."""

from argparse import ArgumentParser, Namespace
from pathlib import Path
import sys

from .errors import ReleaseError
from .publish import Report, check, forget, mark_late, publish, quarantine, rollback
from .store import Store
from .verify import verify

COUNTED = ("items", "facts", "values", "notes")


def arguments() -> Namespace:
    parser = ArgumentParser(prog="python -m release", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    def command(name: str, text: str) -> ArgumentParser:
        found = commands.add_parser(name, help=text, description=text)
        found.add_argument("--to", metavar="DIR", type=Path, default=Path(".local/releases"),
                           help="release directory (default: %(default)s)")
        return found

    for name, text in (("publish", "Build, validate and activate a release"),
                       ("check", "Do everything except activate, and print a summary")):
        build = command(name, text)
        build.add_argument("config", metavar="CONFIG", type=Path)
        build.add_argument("--at", metavar="TIME",
                           help="release time in UTC, such as 2026-12-30T09:00:00Z")
    command("status", "Show the live release, earlier ones, and late or quarantined graphs")
    command("rollback", "Return to the previous release at once")
    late = command("late", "Mark a graph, and everything built from it, as overdue")
    late.add_argument("graph", metavar="GRAPH")
    late.add_argument("--clear", action="store_true", help="remove the marks")
    stop = command("quarantine", "Stop anyone reading a graph and everything built from it")
    stop.add_argument("graph", metavar="GRAPH")
    stop.add_argument("--lift", action="store_true", help="end the quarantine")
    command("forget", "Delete every earlier version and keep only what is live")
    command("verify", "Rebuild every graph from the released RDF and compare every byte")
    return parser.parse_args()


def run(options: Namespace) -> None:
    store = Store(options.to)
    if options.command == "publish":
        report = publish(options.config, store, options.at)
        summarise(report)
        print("Nothing changed." if report.is_live_already else "This release is now live.")
    elif options.command == "check":
        summarise(check(options.config, store, options.at))
        print("Nothing was activated.")
    elif options.command == "verify":
        print(f"Verified. {verify(store)} graph versions were rebuilt from their RDF.")
    else:
        if options.command == "rollback":
            rollback(store)
        elif options.command == "forget":
            forget(store)
        elif options.command == "late":
            mark_late(store, options.graph, options.clear)
        elif options.command == "quarantine":
            quarantine(store, options.graph, options.lift)
        status(store)


def summarise(report: Report) -> None:
    live = {entry["id"]: entry for entry in report.live["graphs"]} if report.live else {}
    print(f"Release {report.manifest['release']}, manifest {report.name}")
    for entry in report.manifest["graphs"]:
        key, counts = entry["id"], entry["counts"]
        known = key in live and live[key]["version"] == entry["version"]
        print(f"  {key} version {entry['version']} ({'unchanged' if known else 'new version'}): "
              + ", ".join(f"{counts[name]} {name}" for name in COUNTED))
        if report.left_out.get(key):
            print(f"    left out {report.left_out[key]} statements that Explorer can't show")


def status(store: Store) -> None:
    active = store.live()
    manifest = store.manifest(active.current)
    print(f"Live: {manifest['release']}, manifest {active.current}")
    for entry in manifest["graphs"]:
        print(f"  {entry['id']} version {entry['version']}, released {entry['releasedAt']}, "
              f"stale from {entry['staleAt']}")
    for name in active.previous:
        print(f"Earlier: {store.manifest(name)['release']}, manifest {name}")
    print(f"Late: {', '.join(active.late) or 'none'}")
    print(f"Quarantined: {', '.join(active.quarantined) or 'none'}")


def main() -> int:
    options = arguments()
    try:
        run(options)
    except ReleaseError as error:
        print(f"Refused. {error}", file=sys.stderr)
        return 1
    except Exception:
        print("Failed for an unexpected reason. The details are hidden because they could "
              "quote the data. Run status to see what is live.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

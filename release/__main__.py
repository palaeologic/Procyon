"""Publish, inspect and withdraw releases. Messages never contain anything from the data."""

from argparse import ArgumentParser, Namespace
import json
from pathlib import Path
import sys

try:
    from .draft import draft
    from .errors import ReleaseError
    from .publish import Report, check, forget, mark_late, publish, quarantine, rollback
    from .store import Store
    from .verify import verify
except ModuleNotFoundError as error:
    sys.exit(f"Python can't find the module {error.name}. Set up the release step first: "
             "CONTRIBUTING.md says how.")

COUNTED = ("items", "facts", "values", "notes")


def arguments() -> Namespace:
    parser = ArgumentParser(prog="python -m release", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    def command(name: str, text: str) -> ArgumentParser:
        found = commands.add_parser(name, help=text, description=text)
        found.add_argument("--to", metavar="DIR", type=Path, default=Path(".local/releases"),
                           help="release directory (default: %(default)s)")
        return found

    text = "Turn RDF files of any kind into the sources of a release, and say what doesn't fit"
    new = commands.add_parser("draft", help=text, description=text)
    new.add_argument("files", metavar="FILE", type=Path, nargs="+")
    new.add_argument("--into", metavar="DIR", type=Path, required=True,
                     help="new folder for the ontology, records, shapes, policy and configuration")
    new.add_argument("--show", choices=("classes", "instances"),
                     help="what becomes a record (default: instances, unless there are few)")
    new.add_argument("--policy", metavar="FILE", type=Path,
                     help="what must be left out (default: text that could be a sequence)")
    new.add_argument("--to", metavar="DIR", type=Path,
                     help="also publish what has changed to this directory")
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
    if options.command == "draft":
        return write_draft(options)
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


def write_draft(options: Namespace) -> None:
    about, lines = draft(options.files, options.into, options.show, options.policy)
    (options.into / "open.json").write_text(json.dumps(about, ensure_ascii=False), encoding="utf-8")
    print("\n".join(lines), flush=True)
    if options.to:
        report = publish(options.into / "release.json", Store(options.to), renew=True)
        def total(role: str, name: str) -> int:
            return sum(entry["counts"][name] for entry in report.manifest["graphs"]
                       if entry["role"] == role)

        print(f"Ready: {about['records']:,} records with {total('records', 'facts'):,} links and "
              f"classes, {total('records', 'values'):,} attributes and "
              f"{total('conclusions', 'facts'):,} calculated facts.")
        if count := report.left_out["definitions"]:
            print(f"Procyon doesn't use {count:,} further statements about classes and links.")
            print_unused(report, "definitions")
        if report.is_live_already:
            print("Nothing changed, so the live release stays as it is.")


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
        print_unused(report, key)


def print_unused(report: Report, key: str) -> None:
    """What the ontology says that no rule can use, the most frequent first."""
    found = report.unused.get(key, {})
    for kind in sorted(found, key=lambda kind: (-found[kind], kind)):
        print(f"    no rule can use: {kind} ({found[kind]:,})")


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
    except KeyboardInterrupt:
        return 130
    except Exception:
        print("Failed for an unexpected reason. The details are hidden because they could "
              "quote the data. Run status to see what is live.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

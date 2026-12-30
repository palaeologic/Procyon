"""Publish approved local data only. Errors never echo input values or paths."""

from argparse import ArgumentParser

from .publish import publish


def main():
    parser = ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--previous-demo", action="store_true", help="Publish the older example")
    mode.add_argument("--rollback", action="store_true", help="Restore the previous verified release")
    mode.add_argument("--mark-failed", metavar="GRAPH", help="Mark a late graph and its dependents stale")
    args = parser.parse_args()
    try:
        publish(previous=args.previous_demo, rollback=args.rollback, failed=args.mark_failed)
    except Exception:
        parser.exit(1, "Release operation failed. Verify publisher inputs and policy.\n")
    print("Release operation completed.")


if __name__ == "__main__":
    main()

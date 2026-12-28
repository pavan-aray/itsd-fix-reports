"""Run an intake scan from the command line."""

import argparse
import json
import os
import sys
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .core import ScanError, window
from .evidence import Redactor
from .jira import Jira
from .runner import run
from .sheets import Sheets, check_legacy_title, default_title, refresh


def previous_week(zone, now=None):
    today = (now.astimezone(zone) if now else datetime.now(zone)).date()
    start_of_week = today - timedelta(days=today.weekday())
    return start_of_week - timedelta(days=7), start_of_week - timedelta(days=1)


def args_of(argv=None):
    p = argparse.ArgumentParser(description="Generate the ITSD evidence-complete intake report.")
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument("--start", type=date.fromisoformat)
    mode.add_argument("--previous-week", action="store_true")
    p.add_argument("--end", type=date.fromisoformat)
    p.add_argument("--timezone", required=True, help="IANA time zone")
    p.add_argument("--spreadsheet", default=os.getenv("ITSD_REPORT_SHEET_ID"))
    p.add_argument("--tab", default=os.getenv("ITSD_REPORT_TAB"))
    p.add_argument("--dry-run", action="store_true", help="Return aggregate counts without writing Sheets")
    p.add_argument("--slice-days", type=int, default=7)
    args = p.parse_args(argv)
    if args.previous_week == (args.end is not None):
        p.error("Use --start with --end, or --previous-week alone.")
    if not args.dry_run and not args.spreadsheet:
        p.error("Set ITSD_REPORT_SHEET_ID or pass --spreadsheet, or use --dry-run.")
    return args


def main(argv=None):
    args = args_of(argv)
    details = None
    try:
        if args.tab:
            check_legacy_title(args.tab)
        try:
            zone = ZoneInfo(args.timezone)
        except ZoneInfoNotFoundError:
            raise ScanError("Use an IANA timezone name and install tzdata.") from None
        start, end = previous_week(zone) if args.previous_week else (args.start, args.end)
        details = {"window": window(start, end, args.timezone), "complete": False, "exported": 0}
        jira = Jira(os.environ.get("JIRA_SITE", ""), os.environ.get("JIRA_CLOUD_ID"))
        slack_field = jira.slack_field(os.environ.get("ITSD_SLACK_LINK_FIELD"))
        redactor = Redactor.local()
        rows, details = run(
            jira, os.environ.get("JIRA_PROJECT", "ITSD"), details["window"],
            os.environ.get("ITSD_SOURCE_FIELD", "customfield_13608"), slack_field, redactor,
            analyst_ids=[x.strip() for x in os.environ.get("ITSD_ANALYST_ACCOUNT_IDS", "").split(",") if x.strip()],
            slice_days=args.slice_days,
        )
        if not details["complete"]:
            details["published"] = False
            print(json.dumps(details, indent=2))
            return 2
        if args.dry_run:
            details["published"] = False
        else:
            details["sheet_url"] = refresh(
                Sheets(), args.spreadsheet, args.tab or default_title(details["window"]),
                [r.cells() for r in rows], source_id=os.environ.get("ITSD_REVIEW_QUEUE_ID", ""),
            )
            details["published"] = True
            details["exported"] = len(rows)
        print(json.dumps(details, indent=2))
        return 0
    except ScanError as exc:
        result = details or {}
        result.update(complete=False, published=False, error=str(exc))
        print(json.dumps(result, indent=2), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

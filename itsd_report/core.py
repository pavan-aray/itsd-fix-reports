import re
from datetime import datetime, time, timedelta, timezone
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


UTC = timezone.utc
KEY = re.compile(r"[A-Z][A-Z0-9_]*-[1-9][0-9]*\Z")


class ScanError(Exception):
    """Actionable error that can be shown without printing credentials or Jira bodies."""


def timestamp(value):
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if result.utcoffset() is None:
        raise ValueError("missing timezone offset")
    return result.astimezone(UTC)


def day_start(day, zone):
    local = datetime.combine(day, time())
    def wall(instant):
        return instant.astimezone(zone).replace(tzinfo=None)

    candidates = [local.replace(tzinfo=zone, fold=fold).astimezone(UTC) for fold in (0, 1)]
    valid = [instant for instant in candidates if wall(instant) == local]
    if valid:
        return min(valid)

    # A skipped midnight lies between the two offset interpretations. Find
    # the first valid instant after the gap, including zones that skipped a day.
    low, high = sorted(candidates)
    if not wall(low) < local < wall(high):
        raise ScanError(f"Could not determine the start of {day} in {zone.key}.")
    tick = timedelta(microseconds=1)
    while high - low > tick:
        midpoint = low + (high - low) // 2
        if wall(midpoint) < local:
            low = midpoint
        else:
            high = midpoint
    return high


def window(start, end, zone_name):
    if end < start:
        raise ScanError("The inclusive end date must be on or after the start date.")
    try:
        zone = ZoneInfo(zone_name)
    except ZoneInfoNotFoundError as exc:
        raise ScanError(f"Unknown or unavailable timezone {zone_name!r}. Use an IANA name and install tzdata.") from exc
    lower = day_start(start, zone)
    upper = day_start(end + timedelta(days=1), zone)
    return dict(start=start.isoformat(), end=end.isoformat(), timezone=zone_name,
                lower_utc=lower.isoformat(), upper_utc=upper.isoformat())


def search_slices(project, bounds, days):
    if not re.fullmatch(r"[A-Z][A-Z0-9_]*", project):
        raise ScanError("Use an uppercase Jira project key, such as ITSD.")
    if not 1 <= days <= 31:
        raise ScanError("Slice length must be between 1 and 31 days.")
    # Jira date literals use the calling account's timezone. The UTC dates
    # padded by two days cover even the largest difference in IANA offsets.
    lower = timestamp(bounds["lower_utc"]).date() - timedelta(days=2)
    upper = timestamp(bounds["upper_utc"]).date() + timedelta(days=2)
    while lower < upper:
        end = min(lower + timedelta(days=days), upper)
        yield (f'project = "{project}" AND resolutiondate >= "{lower} 00:00" '
               f'AND resolutiondate < "{end} 00:00" ORDER BY resolutiondate ASC, key ASC')
        lower = end


def jira_site(value):
    parsed = urlsplit(value)
    if (parsed.scheme != "https" or not parsed.hostname
            or not re.fullmatch(r"[a-z0-9-]+\.atlassian\.net", parsed.hostname)
            or parsed.netloc != parsed.hostname or parsed.path not in ("", "/")
            or parsed.query or parsed.fragment):
        raise ScanError("Use a Jira Cloud origin such as https://example.atlassian.net.")
    return f"https://{parsed.hostname}"


def issue_key(value):
    key = value.strip().upper()
    if not KEY.fullmatch(key):
        raise ScanError(f"Invalid Jira key {value!r}.")
    return key


def evidence_url(site, key, comment_id):
    if not str(comment_id).isascii() or not str(comment_id).isdigit():
        raise ScanError(f"{key}: use a numeric Jira comment ID.")
    return f"{site}/browse/{key}?focusedCommentId={comment_id}#comment-{comment_id}"

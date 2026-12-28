"""Jira Cloud reads with complete pagination and no on-disk ticket storage."""

import base64
import json
import os
import re
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime
from email.utils import parsedate_to_datetime
from urllib.parse import urlencode

from .core import UTC, ScanError, issue_key, jira_site, search_slices, timestamp

CHANNEL = "request.channel.type"
FIELD_ID = re.compile(r"customfield_[0-9]+\Z")


class RequestFailed(ScanError):
    def __init__(self, path, status):
        self.status = status
        super().__init__(f"Jira {path}: {status}")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def retry_delay(error, attempt):
    value = error.headers.get("Retry-After")
    if value:
        try:
            return max(0, float(value))
        except ValueError:
            try:
                return max(0, (parsedate_to_datetime(value) - datetime.now(UTC)).total_seconds())
            except (ValueError, TypeError, OverflowError):
                pass
    return 2 ** attempt


class Jira:
    def __init__(self, site, cloud_id=None):
        self.site = jira_site(site)
        email, token = os.environ.get("JIRA_EMAIL"), os.environ.get("JIRA_API_TOKEN")
        if not email or not token:
            raise ScanError("Set JIRA_EMAIL and JIRA_API_TOKEN for your own Jira account.")
        self.base = self.site
        if cloud_id:
            try:
                self.base = f"https://api.atlassian.com/ex/jira/{uuid.UUID(cloud_id)}"
            except ValueError as exc:
                raise ScanError("JIRA_CLOUD_ID must be a Jira Cloud UUID.") from exc
        self.authorization = "Basic " + base64.b64encode(f"{email}:{token}".encode()).decode("ascii")
        self.opener = urllib.request.build_opener(NoRedirect())

    def get(self, path, **params):
        url = self.base + path
        if params:
            url += "?" + urlencode(params, doseq=True)
        request = urllib.request.Request(url, headers={
            "Accept": "application/json", "Authorization": self.authorization,
        })
        for attempt in range(5):
            try:
                with self.opener.open(request, timeout=45) as response:
                    return json.load(response)
            except urllib.error.HTTPError as exc:
                status = exc.code
                delay = retry_delay(exc, attempt)
                exc.close()
                if status not in (408, 429, 500, 502, 503, 504) or attempt == 4 or delay > 120:
                    raise RequestFailed(path, status) from None
                time.sleep(delay)
            except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
                if attempt == 4:
                    raise RequestFailed(path, "connection or invalid response") from None
                time.sleep(2 ** attempt)

    def slack_field(self, configured):
        if configured:
            if not FIELD_ID.fullmatch(configured):
                raise ScanError("ITSD_SLACK_LINK_FIELD must be a Jira customfield_ID.")
            return configured
        fields = self.get("/rest/api/3/field")
        if not isinstance(fields, list):
            raise ScanError("Jira field metadata is unreadable.")
        found = {f.get("id", "") for f in fields
                 if str(f.get("name", "")).strip().casefold() == "slack link"}
        if len(found) != 1 or not FIELD_ID.fullmatch(next(iter(found), "")):
            raise ScanError("Cannot identify a unique Slack Link field. Set ITSD_SLACK_LINK_FIELD.")
        return found.pop()

    def verify_comment(self, key, expected):
        path = f"/rest/api/3/issue/{key}/comment/{expected['id']}"
        try:
            result = self.get(path)
        except RequestFailed as exc:
            if exc.status in (403, 404):
                return False
            raise
        return (result.get("jsdPublic") is not False and not result.get("visibility") and
                (result.get("updateAuthor") is None or
                 result["updateAuthor"].get("accountId") == expected.get("author", {}).get("accountId")) and
                str(result.get("id")) == str(expected["id"]) and
                result.get("author", {}).get("accountId") == expected.get("author", {}).get("accountId") and
                result.get("created") == expected.get("created") and
                result.get("updated") == expected.get("updated") and
                result.get("body") == expected.get("body"))


def search(jira, project, bounds, source_field, slack_field, slice_days=7):
    if source_field and not FIELD_ID.fullmatch(source_field):
        raise ScanError("ITSD_SOURCE_FIELD must be a Jira customfield_ID or empty.")
    lower, upper = map(timestamp, (bounds["lower_utc"], bounds["upper_utc"]))
    fields = ",".join(dict.fromkeys(x for x in (
        "summary", "description", "created", "updated", "resolutiondate", "status",
        "reporter", "assignee", source_field, slack_field,
    ) if x))
    issues, gaps = {}, []
    for query in search_slices(project, bounds, slice_days):
        params = dict(jql=query, maxResults=100, fields=fields, properties=CHANNEL)
        tokens = set()
        try:
            while True:
                page = jira.get("/rest/api/3/search/jql", **params)
                if not isinstance(page.get("issues"), list):
                    raise ScanError("Jira search returned a page without issues.")
                for issue in page["issues"]:
                    try:
                        key = issue_key(issue["key"])
                        resolved = timestamp(issue["fields"]["resolutiondate"])
                    except (KeyError, ValueError, TypeError, AttributeError, ScanError):
                        gaps.append("One search result had an invalid key or resolution timestamp.")
                        continue
                    if not lower <= resolved < upper:
                        continue
                    old = issues.setdefault(key, issue)
                    if any(old.get(k) != issue.get(k) for k in ("fields", "properties")):
                        gaps.append(f"{key}: different issue versions across search pages.")
                token = page.get("nextPageToken")
                if page.get("isLast") is True or (not token and page.get("isLast") is not False):
                    break
                if not isinstance(token, str) or not token or token in tokens:
                    raise ScanError("Jira returned a missing or repeated search page token.")
                tokens.add(token)
                params["nextPageToken"] = token
        except ScanError as exc:
            if isinstance(exc, RequestFailed) and exc.status in (401, 403):
                raise
            gaps.append(f"Search slice incomplete: {exc}")
    return issues, gaps


def offset_pages(jira, path, field, *, order=None):
    seen, records, offset, expected_total = set(), [], 0, None
    while True:
        params = dict(startAt=offset, maxResults=100)
        if order:
            params["orderBy"] = order
        data = jira.get(path, **params)
        rows, total = data.get(field), data.get("total")
        if (not isinstance(rows, list) or not isinstance(total, int) or total < 0
                or data.get("startAt", offset) != offset):
            raise ScanError(f"{path}: invalid pagination metadata.")
        if expected_total is not None and total != expected_total:
            raise ScanError(f"{path}: page total changed during the read.")
        expected_total = total
        for row in rows:
            ident = str(row.get("id", ""))
            if not ident or ident in seen:
                raise ScanError(f"{path}: missing or repeated record ID.")
            seen.add(ident)
            records.append(row)
        offset += len(rows)
        if offset > total or (data.get("isLast") is True and offset != total):
            raise ScanError(f"{path}: page totals do not reconcile.")
        if offset == total:
            return records
        if not rows:
            raise ScanError(f"{path}: empty page before the end.")


def request_channel(jira, key, issue):
    prop = (issue.get("properties") or {}).get(CHANNEL)
    if prop is not None:
        return prop
    try:
        return jira.get(f"/rest/api/3/issue/{key}/properties/{CHANNEL}").get("value")
    except RequestFailed as exc:
        if exc.status != 404:
            raise
        return None


def conversation(jira, key):
    base = f"/rest/api/3/issue/{key}"
    return (offset_pages(jira, f"{base}/comment", "comments", order="created"),
            offset_pages(jira, f"{base}/changelog", "values"))

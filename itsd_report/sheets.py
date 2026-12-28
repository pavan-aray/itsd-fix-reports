"""Personal Google OAuth and an atomic refresh of a generator-owned worksheet."""

import hashlib
import os
from pathlib import Path
import re
from urllib.parse import quote

from .core import ScanError
from .runner import HEADERS

SCOPE = ["https://www.googleapis.com/auth/spreadsheets"]
BASE = "https://sheets.googleapis.com/v4/spreadsheets"
MARKER = "itsd_fix_reports_v1"
WEEKLY_MARKER = "itsd_weekly_v2"


def credential_path(name):
    value = os.environ.get(name)
    if not value:
        raise ScanError(f"Set {name} to a credentials file outside the repository.")
    path = Path(value).expanduser().resolve()
    if path.is_relative_to(Path(__file__).resolve().parent.parent):
        raise ScanError(f"{name} must be outside the repository.")
    return path


class Sheets:
    def __init__(self):
        try:
            from google.auth.transport.requests import AuthorizedSession, Request
            from google.oauth2.credentials import Credentials
            from google_auth_oauthlib.flow import InstalledAppFlow
        except ImportError:
            raise ScanError("Install the Google OAuth dependencies in requirements.txt.") from None

        token = credential_path("ITSD_GOOGLE_TOKEN")
        try:
            creds = Credentials.from_authorized_user_file(str(token), SCOPE) if token.is_file() else None
            if creds and creds.expired and creds.refresh_token:
                creds.refresh(Request())
            if not creds or not creds.valid:
                client = credential_path("ITSD_GOOGLE_CLIENT")
                if not client.is_file():
                    raise ScanError("ITSD_GOOGLE_CLIENT file does not exist.")
                creds = InstalledAppFlow.from_client_secrets_file(str(client), SCOPE).run_local_server(port=0)
            token.parent.mkdir(parents=True, exist_ok=True)
            # Keep the OAuth cache out of the checkout. The caller owns its directory.
            temporary = token.with_name(token.name + ".tmp")
            if temporary.exists():
                raise ScanError("OAuth cache temporary file exists. Close other runs and inspect the cache.")
            with temporary.open("x", encoding="utf-8", opener=_private_open) as out:
                out.write(creds.to_json())
            temporary.replace(token)
            self.session = AuthorizedSession(creds)
        except ScanError:
            raise
        except Exception:
            raise ScanError("Google OAuth failed. Verify your approved Desktop OAuth client and token cache.") from None

    def request(self, method, ident, suffix="", **kwargs):
        if not re.fullmatch(r"[A-Za-z0-9_-]+", ident):
            raise ScanError("Use the spreadsheet ID from its URL.")
        try:
            response = self.session.request(method, f"{BASE}/{ident}{suffix}", timeout=50,
                                            allow_redirects=False, **kwargs)
        except Exception:
            raise ScanError("Google Sheets request did not return. Check connectivity and rerun; writes are idempotent.") from None
        if not response.ok:
            raise ScanError(f"Google Sheets returned HTTP {response.status_code}. Check edit access and the destination.")
        try:
            return response.json()
        except ValueError:
            raise ScanError("Google Sheets returned unreadable data.") from None

    def metadata(self, ident):
        return self.request("GET", ident, params={"fields": (
            "sheets(properties(sheetId,title,gridProperties),developerMetadata(metadataKey,metadataValue))"
        )})

    def values(self, ident, range_name):
        return self.request("GET", ident, "/values/" + quote(range_name, safe=""),
                            params={"valueRenderOption": "UNFORMATTED_VALUE"}).get("values", [])

    def reference_grid(self, ident, range_name):
        return self.request("GET", ident, params={"ranges": range_name, "includeGridData": "true",
            "fields": "sheets(data(startRow,startColumn,rowData(values(formattedValue,hyperlink,userEnteredValue))))"})


def _private_open(path, flags):
    return os.open(path, flags, 0o600)


def default_title(bounds):
    zone = bounds["timezone"].replace("/", "_")
    return f"ITSD {bounds['start']} to {bounds['end']} {zone}"


def _cell(text, hyperlink=False):
    cell = {"userEnteredValue": {"stringValue": text}}
    if hyperlink:
        cell["userEnteredFormat"] = {"textFormat": {"link": {"uri": text}}}
    return cell


def check_legacy_title(title):
    if " ".join(title.casefold().split()) == "weekly intake":
        raise ScanError("Weekly intake requires the approved weekly publication workflow.")
    if not title.strip() or len(title) > 100 or re.search(r"[\[\]:*?/\\]", title):
        raise ScanError("Use a valid Google Sheets tab name of at most 100 characters.")


def refresh(sheets, ident, title, rows, *, source_id=""):
    check_legacy_title(title)
    if source_id and ident == source_id:
        raise ScanError("Choose a separate intake spreadsheet. Review decisions belong in the existing queue.")
    if any(len(row) != len(HEADERS) for row in rows) or len({row[0] for row in rows}) != len(rows):
        raise ScanError("The output contains duplicate keys or the wrong number of fields.")

    tabs = sheets.metadata(ident).get("sheets", [])
    existing = next((t for t in tabs if t["properties"]["title"] == title), None)
    needed = len(rows) + 1
    requests = []
    if existing:
        if any(m.get("metadataKey") == WEEKLY_MARKER for m in existing.get("developerMetadata", [])):
            raise ScanError("This tab belongs to the weekly publication workflow.")
        if not any(m.get("metadataKey") == MARKER and m.get("metadataValue") == "intake"
                   for m in existing.get("developerMetadata", [])):
            raise ScanError("That tab is not generator-owned. Choose a new intake tab.")
        p = existing["properties"]
        tab_id = p["sheetId"]
        grid = p["gridProperties"]
        height = max(needed, grid["rowCount"])
        if needed > grid["rowCount"] or grid["columnCount"] < 8:
            requests.append({"updateSheetProperties": {"properties": {"sheetId": tab_id,
                "gridProperties": {"rowCount": height, "columnCount": max(grid["columnCount"], 8)}},
                "fields": "gridProperties(rowCount,columnCount)"}})
    else:
        used = {t["properties"]["sheetId"] for t in tabs}
        tab_id = int.from_bytes(hashlib.sha256(title.encode()).digest()[:4], "big") & 0x7fffffff
        while not tab_id or tab_id in used:
            tab_id = (tab_id + 1) & 0x7fffffff
        height = max(needed, 100)
        requests.extend([
            {"addSheet": {"properties": {"sheetId": tab_id, "title": title, "gridProperties": {
                "rowCount": height, "columnCount": 8, "frozenRowCount": 1}}}},
            {"createDeveloperMetadata": {"developerMetadata": {"metadataKey": MARKER, "metadataValue": "intake",
                "visibility": "DOCUMENT", "location": {"sheetId": tab_id}}}},
        ])
    data = [{"values": [_cell(s, i in (5, 6) and n > 0) for i, s in enumerate(row)]}
            for n, row in enumerate([HEADERS, *rows])]
    requests.append({"updateCells": {"range": {"sheetId": tab_id, "startRowIndex": 0, "endRowIndex": height,
        "startColumnIndex": 0, "endColumnIndex": 8}, "rows": data,
        "fields": "userEnteredValue,userEnteredFormat.textFormat.link"}})
    sheets.request("POST", ident, ":batchUpdate", json={"requests": requests})
    return f"https://docs.google.com/spreadsheets/d/{ident}/edit#gid={tab_id}"

"""Deterministic A9-78 workbook engine. All inputs and outputs are byte snapshots."""

from collections import defaultdict
from decimal import Decimal, InvalidOperation, localcontext
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import tempfile
from unicodedata import normalize
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile

import openpyxl
import xlrd


ROLES = ("A", "B", "C")
MAX_ROWS = 5000
MAX_COLS = 64
MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_XML_BYTES = 16 * 1024 * 1024
MAX_TEXT = 1024
XML_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
AMOUNT = re.compile(r"[+-]?(?:[0-9]{1,32}|[0-9]{1,3}(?:,[0-9]{3}){1,10})(?:\.[0-9]{1,18})?(?:[Ee][+-]?[0-9]{1,2})?")
COORDINATE = re.compile(r"([A-Z]{1,2})([1-9][0-9]{0,5})")


class WorkbookError(ValueError):
    pass


def cleaned(value):
    if value is None:
        return ""
    return normalize("NFKC", str(value)).strip()


def amount(raw, quantum):
    text = cleaned(raw)
    if not AMOUNT.fullmatch(text):
        raise WorkbookError("A9_EXCEL_AMOUNT_INVALID")
    try:
        value = Decimal(text.replace(",", ""))
        if value.adjusted() > 31 or value.as_tuple().exponent < -18:
            raise WorkbookError("A9_EXCEL_AMOUNT_INVALID")
        fixed = value.quantize(quantum)
        if fixed != value:
            raise WorkbookError("A9_EXCEL_ROUNDING_REQUIRED")
        return fixed
    except InvalidOperation as error:
        raise WorkbookError("A9_EXCEL_AMOUNT_INVALID") from error


def xlsx_numeric_cells(content):
    """Validate the archive and retain exact numeric lexemes before openpyxl decodes them."""
    forbidden = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)", re.I)
    tags = {}
    with ZipFile(BytesIO(content)) as zip_file:
        members = zip_file.infolist()
        if len(members) > 256 or sum(member.file_size for member in members) > MAX_XML_BYTES:
            raise WorkbookError("A9_EXCEL_ZIP_LIMIT")
        names = set()
        for member in members:
            name = member.filename
            lower = name.lower()
            if lower in names or "\\" in name or name.startswith("/") or ".." in name.split("/") or member.flag_bits & 1:
                raise WorkbookError("A9_EXCEL_ZIP_INVALID")
            names.add(lower)
            if any(marker in lower for marker in ("vbaproject", "externallinks/", "embeddings/", "activex/")):
                raise WorkbookError("A9_EXCEL_ACTIVE_CONTENT")
            if not lower.endswith((".xml", ".rels")):
                continue
            text = zip_file.read(member).decode("utf-8-sig")
            if "\0" in text or forbidden.search(text):
                raise WorkbookError("A9_EXCEL_XML_UNSAFE")
            if lower.endswith(".rels"):
                for relation in ElementTree.fromstring(text):
                    if relation.get("TargetMode", "").lower() == "external":
                        raise WorkbookError("A9_EXCEL_ACTIVE_CONTENT")
            if not lower.startswith("xl/worksheets/") or not lower.endswith(".xml"):
                continue
            cells = {}
            document = ElementTree.fromstring(text)
            for row in document.iter(XML_NS + "row"):
                if not row.get("r", "0").isdigit() or not 1 <= int(row.get("r", "0")) <= MAX_ROWS + 1:
                    raise WorkbookError("A9_EXCEL_WORKSHEET_LIMIT")
            for cell in document.iter(XML_NS + "c"):
                reference = cell.get("r", "")
                match = COORDINATE.fullmatch(reference)
                if not match:
                    raise WorkbookError("A9_EXCEL_WORKSHEET_LIMIT")
                column = 0
                for letter in match.group(1):
                    column = 26 * column + ord(letter) - ord("A") + 1
                if column > MAX_COLS or int(match.group(2)) > MAX_ROWS + 1:
                    raise WorkbookError("A9_EXCEL_WORKSHEET_LIMIT")
                if cell.find(XML_NS + "f") is not None:
                    raise WorkbookError("A9_EXCEL_FORMULA_UNSUPPORTED")
                value = cell.findtext(XML_NS + "v")
                if cell.get("t", "n") == "n" and value is not None:
                    cells[reference] = value
            tags[name] = cells
    return tags


def xlsx_rows(content, sheet_names):
    numeric = xlsx_numeric_cells(content)
    workbook = openpyxl.load_workbook(BytesIO(content), read_only=True, data_only=True, keep_links=False)
    try:
        for name in sheet_names:
            if name not in workbook.sheetnames:
                raise WorkbookError("A9_EXCEL_SHEET_UNKNOWN")
            sheet = workbook[name]
            lexemes = numeric.get(sheet._worksheet_path)
            if lexemes is None:
                raise WorkbookError("A9_EXCEL_SHEET_UNKNOWN")
            sheet.reset_dimensions()
            yield name, (
                [lexemes.get(getattr(cell, "coordinate", None), cell.value) if cell.data_type == "n" else cell.value for cell in row]
                for row in sheet.iter_rows()
            )
    finally:
        workbook.close()


def xls_rows(content, sheet_names=None):
    def value(cell):
        if cell.ctype == xlrd.XL_CELL_ERROR:
            raise WorkbookError("A9_EXCEL_CELL_ERROR")
        if cell.ctype == xlrd.XL_CELL_DATE:
            return xlrd.xldate_as_datetime(cell.value, workbook.datemode).isoformat()
        if cell.ctype == xlrd.XL_CELL_BOOLEAN:
            return bool(cell.value)
        return cell.value

    with open(os.devnull, "w", encoding="utf-8") as log:
        workbook = xlrd.open_workbook(file_contents=content, on_demand=True, logfile=log)
        try:
            available = workbook.sheet_names()
            for name in available if sheet_names is None else sheet_names:
                if name not in available:
                    raise WorkbookError("A9_EXCEL_SHEET_UNKNOWN")
                sheet = workbook.sheet_by_name(name)
                if sheet.nrows > MAX_ROWS + 1 or sheet.ncols > MAX_COLS:
                    raise WorkbookError("A9_EXCEL_WORKSHEET_LIMIT")
                yield name, ([value(cell) for cell in sheet.row(index)] for index in range(sheet.nrows))
        finally:
            workbook.release_resources()


def source_rows(source, quantum):
    reader = xlsx_rows if source["format"] == "xlsx" else xls_rows
    filters = {cleaned(key): cleaned(value) for key, value in source.get("filters", {}).items()}
    key_header = cleaned(source["keyColumn"])
    amount_header = cleaned(source["amountColumn"])
    for sheet, rows in reader(source["content"], source["sheets"]):
        headers = [cleaned(value) for value in next(rows, [])]
        required = set(filters) | {key_header, amount_header}
        if any(not name or headers.count(name) != 1 for name in required):
            raise WorkbookError("A9_EXCEL_HEADER_INVALID")
        columns = {name: headers.index(name) for name in required}
        for row_number, values in enumerate(rows, start=2):
            def cell(name):
                index = columns[name]
                return values[index] if index < len(values) else None

            if not any(value not in (None, "") for value in values):
                continue
            if any(cleaned(cell(name)) != expected for name, expected in filters.items()):
                continue
            key = cleaned(cell(key_header))
            if not key or len(key) > MAX_TEXT or re.search(r"[\x00-\x1f\x7f]", key):
                raise WorkbookError("A9_EXCEL_KEY_INVALID")
            yield {"role": source["role"], "source": source["label"], "sheet": sheet, "row": row_number,
                   "key": key, "amount": format(amount(cell(amount_header), quantum), "f")}


def hash_plan(plan):
    encoded = json.dumps(plan, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return sha256(encoded).hexdigest()


def prepare(sources, scale=2):
    """Return the preview. The host binds this hash, sources and destination to approval."""
    if type(scale) is not int or not 0 <= scale <= 8:
        raise WorkbookError("A9_EXCEL_SCALE_INVALID")
    if not 3 <= len(sources) <= 40 or {source.get("role") for source in sources} != set(ROLES):
        raise WorkbookError("A9_EXCEL_ROLES_INVALID")
    for source in sources:
        if (set(source) - {"format", "content", "role", "label", "sheets", "keyColumn", "amountColumn", "filters"}
                or source.get("format") not in ("xlsx", "xls") or not isinstance(source.get("content"), bytes)
                or not 0 < len(source["content"]) <= MAX_FILE_BYTES
                or not isinstance(source.get("label"), str) or not source["label"] or len(source["label"]) > 240
                or re.search(r"[\x00-\x1f\x7f]", source["label"])
                or not isinstance(source.get("sheets"), list) or not 1 <= len(source["sheets"]) <= 8
                or any(not isinstance(sheet, str) or not sheet or len(sheet) > 31 for sheet in source["sheets"])
                or len(set(source["sheets"])) != len(source["sheets"])
                or not isinstance(source.get("keyColumn"), str) or not isinstance(source.get("amountColumn"), str)
                or not isinstance(source.get("filters", {}), dict)
                or len(source.get("filters", {})) > 8
                or any(not isinstance(key, str) or not isinstance(value, str) or len(key) > MAX_TEXT or len(value) > MAX_TEXT
                       for key, value in source.get("filters", {}).items())):
            raise WorkbookError("A9_EXCEL_SOURCE_INVALID")
    if sum(len(source["content"]) for source in sources) > 24 * 1024 * 1024:
        raise WorkbookError("A9_EXCEL_INPUT_LIMIT")
    prepared = {"schemaVersion": 1, "scale": scale, "sources": [], "rows": [], "reconciliation": []}
    groups = defaultdict(dict)
    with localcontext() as context:
        context.prec = 64
        quantum = Decimal(1).scaleb(-scale)
        for source in sources:
            selection = {key: value for key, value in source.items() if key != "content"}
            prepared["sources"].append({**selection, "sha256": sha256(source["content"]).hexdigest()})
            try:
                for row in source_rows(source, quantum):
                    prepared["rows"].append(row)
                    if len(prepared["rows"]) > MAX_ROWS:
                        raise WorkbookError("A9_EXCEL_MERGED_ROW_LIMIT")
                    totals = groups[row["key"]]
                    totals[row["role"]] = totals.get(row["role"], Decimal(0)) + Decimal(row["amount"])
            except (BadZipFile, UnicodeError, ElementTree.ParseError, xlrd.XLRDError, openpyxl.utils.exceptions.InvalidFileException) as error:
                raise WorkbookError("A9_EXCEL_SOURCE_INVALID") from error
        for key, group in sorted(groups.items()):
            values = [group.get(role) for role in ROLES]
            state = "missing" if None in values else "matched" if len(set(values)) == 1 else "different"
            prepared["reconciliation"].append({"key": key, "status": state,
                "totals": {role: format(value, "f") if value is not None else None for role, value in zip(ROLES, values)},
                "differenceAB": format(values[0] - values[1], "f") if None not in values[:2] else None,
                "differenceAC": format(values[0] - values[2], "f") if values[0] is not None and values[2] is not None else None})
    return {**prepared, "planSha256": hash_plan(prepared)}


def render(preview, expected_sha256):
    """Render the approved preview to bytes. Publication and undo belong to the host."""
    payload = {key: value for key, value in preview.items() if key != "planSha256"}
    if payload.get("schemaVersion") != 1 or preview.get("planSha256") != expected_sha256 or hash_plan(payload) != expected_sha256:
        raise WorkbookError("A9_EXCEL_PREVIEW_CHANGED")
    workbook = openpyxl.Workbook(write_only=True)
    detail = workbook.create_sheet("合并明细")
    review = workbook.create_sheet("三方对账")
    provenance = workbook.create_sheet("来源")

    def append_text(sheet, values):
        cells = []
        for value in values:
            cell = openpyxl.cell.WriteOnlyCell(sheet, value="" if value is None else str(value))
            cell.data_type = "s"
            cell.number_format = "@"
            cells.append(cell)
        sheet.append(cells)

    append_text(detail, ("数据方", "来源", "表名", "行号", "标识", "金额"))
    append_text(review, ("标识", "状态", *ROLES, "A-B", "A-C"))
    append_text(provenance, ("数据方", "来源", "SHA-256"))
    for row in payload["rows"]:
        append_text(detail, (row[key] for key in ("role", "source", "sheet", "row", "key", "amount")))
    for item in payload["reconciliation"]:
        append_text(review, (item["key"], item["status"], *(item["totals"][role] for role in ROLES),
                             item["differenceAB"], item["differenceAC"]))
    for source in payload["sources"]:
        append_text(provenance, (source["role"], source["label"], source["sha256"]))
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def run_job(directory):
    """Only read numbered snapshots in the private job directory."""
    tempfile.tempdir = str(directory)
    request = json.loads((directory / "request.json").read_text(encoding="utf-8"))
    specs = request["sources"]
    extract = request["action"] == "extract_xls"
    if not isinstance(specs, list) or not (len(specs) == 1 if extract else 3 <= len(specs) <= 40):
        raise WorkbookError("A9_EXCEL_SOURCE_INVALID")
    sources = []
    total_bytes = 0
    for index, spec in enumerate(specs):
        with (directory / (str(index) + ".workbook")).open("rb") as source:
            content = source.read(MAX_FILE_BYTES + 1)
        total_bytes += len(content)
        if not 0 < len(content) <= MAX_FILE_BYTES or total_bytes > 24 * 1024 * 1024:
            raise WorkbookError("A9_EXCEL_INPUT_LIMIT")
        sources.append({**spec, "content": content})
    if extract:
        content = sources[0]["content"]
        try:
            fragments = []
            budget = 0
            for sheet, rows in xls_rows(content):
                for row, values in enumerate(rows, start=1):
                    cells = [{"column": index, "value": str(value)} for index, value in enumerate(values, start=1) if value not in (None, "")]
                    if not cells:
                        continue
                    text = "\t".join(cell["value"] for cell in cells)
                    budget += len(text.encode("utf-8")) + len(cells) * 40 + len(sheet.encode("utf-8")) + 120
                    if len(text) > 8192 or len(fragments) >= 10000 or budget > 600000:
                        raise WorkbookError("A9_EXCEL_EXTRACT_LIMIT")
                    fragments.append({"location": {"kind": "sheet_row", "sheet": sheet, "row": row},
                                      "cleanText": text, "tables": [cells]})
            result = {"fileSha256": sha256(content).hexdigest(), "fragments": fragments}
        except (xlrd.XLRDError, UnicodeError) as error:
            raise WorkbookError("A9_EXCEL_SOURCE_INVALID") from error
    else:
        result = run_reconciliation(request, sources, directory)
    with (directory / "result.json").open("x", encoding="utf-8", newline="\n") as result_file:
        json.dump({"schemaVersion": 1, **result}, result_file, ensure_ascii=False)


def run_reconciliation(request, sources, directory):
    preview = prepare(sources, request.get("scale", 2))
    if request["action"] == "preview":
        reconciliation = preview["reconciliation"]
        counts = {state: sum(row["status"] == state for row in reconciliation) for state in ("matched", "missing", "different")}
        result = {"planSha256": preview["planSha256"], "sources": preview["sources"],
                  "rows": len(preview["rows"]), "counts": counts,
                  "sample": [row for row in reconciliation if row["status"] != "matched"][:8]}
    elif request["action"] == "render":
        output = render(preview, request["planSha256"])
        with (directory / "result.xlsx").open("xb") as result_file:
            result_file.write(output)
        result = {"planSha256": preview["planSha256"], "outputSha256": sha256(output).hexdigest()}
    else:
        raise WorkbookError("A9_EXCEL_JOB_INVALID")
    return result


if __name__ == "__main__":
    try:
        run_job(Path(__file__).resolve().parent)
    except WorkbookError as error:
        print(str(error))
        raise SystemExit(2)

import copy
from io import BytesIO
import struct
import unittest
from zipfile import ZipFile

import openpyxl

from a9_excel_reconcile import WorkbookError, prepare, render


def make_xlsx(sheets):
    workbook = openpyxl.Workbook()
    workbook.remove(workbook.active)
    for name, rows in sheets.items():
        sheet = workbook.create_sheet(name)
        for row in rows:
            sheet.append(row)
    stream = BytesIO()
    workbook.save(stream)
    return stream.getvalue()


def make_biff2():
    def record(opcode, data=b""):
        return struct.pack("<HH", opcode, len(data)) + data

    def label(row, column, value):
        value = value.encode("ascii")
        return record(0x0004, struct.pack("<HH3xB", row, column, len(value)) + value)

    def number(row, column, value):
        return record(0x0003, struct.pack("<HH3xd", row, column, value))

    return (record(0x0009, struct.pack("<HH", 0x0002, 0x0010))
            + label(0, 0, "KEY") + label(0, 1, "AMOUNT") + label(1, 0, "A01") + number(1, 1, 0.3)
            + record(0x000a))


def source(role, content, sheets, kind="xlsx", filters=None):
    return {"role": role, "label": role + "." + kind, "content": content, "format": kind,
            "sheets": sheets, "keyColumn": "KEY", "amountColumn": "AMOUNT", **({"filters": filters} if filters else {})}


class WorkbookEngineTests(unittest.TestCase):
    def test_multiple_sheets_clean_filter_and_exact_three_way_merge_with_xls(self):
        a = make_xlsx({
            "第一期": [("KEY", "AMOUNT", "KEEP"), ("Ａ01 ", "0.1", "是"), ("A01", "1000", "否")],
            "第二期": [("KEY", "AMOUNT", "KEEP"), ("A01", "0.2", "是")],
        })
        b = make_xlsx({"结算": [("KEY", "AMOUNT"), ("A01", 0.3), ("B02", "1,000.01")]})
        plan = prepare([source("A", a, ["第一期", "第二期"], filters={"KEEP": "是"}),
                        source("B", b, ["结算"]), source("C", make_biff2(), ["Sheet 1"], "xls")])
        self.assertEqual(len(plan["rows"]), 5)
        self.assertEqual([row["sheet"] for row in plan["rows"][:2]], ["第一期", "第二期"])
        self.assertEqual(plan["reconciliation"][0], {
            "key": "A01", "status": "matched", "totals": {"A": "0.30", "B": "0.30", "C": "0.30"},
            "differenceAB": "0.00", "differenceAC": "0.00",
        })
        self.assertEqual(plan["reconciliation"][1]["status"], "missing")
        self.assertEqual(plan["reconciliation"][1]["totals"]["B"], "1000.01")
        workbook = openpyxl.load_workbook(BytesIO(render(plan, plan["planSha256"])), read_only=True)
        try:
            self.assertEqual(workbook["三方对账"]["C2"].value, "0.30")
            self.assertEqual(workbook["三方对账"]["C2"].data_type, "s")
        finally:
            workbook.close()

    def test_retains_ooxml_numeric_lexeme_and_rejects_plan_drift(self):
        ordinary = make_xlsx({"一": [("KEY", "AMOUNT"), ("A01", 42)]})
        out = BytesIO()
        with ZipFile(BytesIO(ordinary)) as src, ZipFile(out, "w") as dst:
            for item in src.infolist():
                data = src.read(item)
                if item.filename == "xl/worksheets/sheet1.xml":
                    data = data.replace(b"<v>42</v>", b"<v>9007199254740993.01</v>")
                dst.writestr(item, data)
        plans = [source(role, out.getvalue(), ["一"]) for role in ("A", "B", "C")]
        preview = prepare(plans)
        self.assertEqual(preview["reconciliation"][0]["totals"]["A"], "9007199254740993.01")
        changed = copy.deepcopy(preview)
        changed["rows"][0]["amount"] = "1.00"
        with self.assertRaisesRegex(WorkbookError, "A9_EXCEL_PREVIEW_CHANGED"):
            render(changed, preview["planSha256"])

    def test_reports_non_exact_scale_or_formula_and_does_not_render_injected_formula(self):
        old = make_xlsx({"清单": [("KEY", "AMOUNT"), ("X1", "0.125")]})
        with self.assertRaisesRegex(WorkbookError, "A9_EXCEL_ROUNDING_REQUIRED"):
            prepare([source(role, old, ["清单"]) for role in ("A", "B", "C")])
        formula = make_xlsx({"清单": [("KEY", "AMOUNT"), ("X1", "=1+1")]})
        with self.assertRaisesRegex(WorkbookError, "A9_EXCEL_FORMULA_UNSUPPORTED"):
            prepare([source(role, formula, ["清单"]) for role in ("A", "B", "C")])
        fullwidth_key = make_xlsx({"清单": [("KEY", "AMOUNT"), ("＝1+1", "2.00")]})
        plan = prepare([source(role, fullwidth_key, ["清单"]) for role in ("A", "B", "C")])
        workbook = openpyxl.load_workbook(BytesIO(render(plan, plan["planSha256"])), read_only=True)
        try:
            self.assertEqual(workbook["三方对账"]["A2"].value, "=1+1")
            self.assertEqual(workbook["三方对账"]["A2"].data_type, "s")
        finally:
            workbook.close()


if __name__ == "__main__":
    unittest.main()

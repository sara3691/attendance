import csv
import io

import openpyxl
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from apps.imports.services import sanitize_excel_cell


def export_report_csv(report: dict) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    cols = report["columns"]
    writer.writerow(cols)
    for row in report["rows"]:
        writer.writerow([sanitize_excel_cell(row.get(c, "")) for c in cols])
    return buf.getvalue().encode("utf-8-sig")


def export_report_xlsx(report: dict) -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Report"
    cols = report["columns"]
    ws.append([sanitize_excel_cell(c.replace("_", " ").title()) for c in cols])
    for row in report["rows"]:
        ws.append([sanitize_excel_cell(row.get(c, "")) for c in cols])
    buf = io.BytesIO()
    wb.save(buf)
    wb.close()
    return buf.getvalue()


def export_report_pdf(report: dict) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=24, rightMargin=24, topMargin=24, bottomMargin=24)
    styles = getSampleStyleSheet()
    elements = [
        Paragraph(report["title"], styles["Heading2"]),
        Spacer(1, 10),
    ]
    cols = report["columns"]
    table_data = [[c.replace("_", " ").title() for c in cols]]
    for row in report["rows"]:
        table_data.append([str(row.get(c, "")) for c in cols])

    table = Table(table_data, repeatRows=1)
    table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e3a8a")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("FONTSIZE", (0, 0), (-1, -1), 8),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.grey),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
            ]
        )
    )
    elements.append(table)
    doc.build(elements)
    return buf.getvalue()

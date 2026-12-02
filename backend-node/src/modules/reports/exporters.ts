import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { sanitizeExcelCell } from "../imports/imports.service.js";
import type { GeneratedReport } from "./reports.service.js";

function escapeCsvField(val: string): string {
  if (val.includes('"') || val.includes(",") || val.includes("\n") || val.includes("\r")) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

export function exportReportCsv(report: GeneratedReport): Buffer {
  const lines: string[] = [];
  lines.push(report.columns.map((c) => escapeCsvField(sanitizeExcelCell(c))).join(","));
  for (const row of report.rows) {
    lines.push(
      report.columns.map((c) => escapeCsvField(sanitizeExcelCell(row[c] ?? ""))).join(",")
    );
  }
  const csvStr = "\uFEFF" + lines.join("\r\n") + "\r\n";
  return Buffer.from(csvStr, "utf8");
}

export async function exportReportXlsx(report: GeneratedReport): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Report");
  ws.addRow(report.columns.map((c) => sanitizeExcelCell(c.replace(/_/g, " ").toUpperCase())));
  for (const row of report.rows) {
    ws.addRow(report.columns.map((c) => sanitizeExcelCell(row[c] ?? "")));
  }
  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

export async function exportReportPdf(report: GeneratedReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ layout: "landscape", size: "A4", margin: 24 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.fontSize(14).fillColor("#1e3a8a").text(report.title, { align: "left" });
    doc.moveDown(0.5);

    const cols = report.columns;
    if (cols.length) {
      const pageWidth = doc.page.width - 48;
      const colWidth = pageWidth / cols.length;
      const startX = 24;
      let y = doc.y;

      const drawRow = (cells: string[], isHeader: boolean, rowIndex: number) => {
        if (y > doc.page.height - 40) {
          doc.addPage({ layout: "landscape", size: "A4", margin: 24 });
          y = 24;
        }
        const rowH = 18;
        if (isHeader) {
          doc.rect(startX, y, pageWidth, rowH).fill("#1e3a8a");
          doc.fillColor("#ffffff").fontSize(7.5);
        } else {
          if (rowIndex % 2 === 1) {
            doc.rect(startX, y, pageWidth, rowH).fill("#f8fafc");
          }
          doc.fillColor("#0f172a").fontSize(7.5);
        }
        cells.forEach((cell, idx) => {
          doc.text(cell.slice(0, 32), startX + idx * colWidth + 3, y + 5, {
            width: colWidth - 6,
            height: rowH - 4,
            ellipsis: true,
          });
        });
        y += rowH;
      };

      drawRow(
        cols.map((c) => c.replace(/_/g, " ").toUpperCase()),
        true,
        0
      );
      report.rows.forEach((row, idx) => {
        drawRow(
          cols.map((c) => String(row[c] ?? "")),
          false,
          idx
        );
      });
    }

    doc.end();
  });
}

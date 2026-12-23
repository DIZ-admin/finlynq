import ExcelJS from "exceljs";
import { expect, it } from "vitest";
import { extractExcelRows, parseExcelSheets } from "../src/lib/excel-parser";

it("previews and imports a synthetic EUR statement without flipping the sign", async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("EUR");
  const headers = ["Date", "Amount", "Currency", "Payee"];
  sheet.addRows([headers, ["2026-01-09", -12.75, "EUR", "Δοκιμή"]]);
  const data = Buffer.from(await book.xlsx.writeBuffer());
  expect(await parseExcelSheets(data)).toMatchObject([{ name: "EUR", headers }]);
  const result = await extractExcelRows(data, "EUR", {
    date: "Date", amount: "Amount", currency: "Currency", payee: "Payee",
  });
  expect(result.errors).toEqual([]);
  expect(result.rows).toMatchObject([
    { date: "2026-01-09", amount: -12.75, currency: "EUR", payee: "Δοκιμή" },
  ]);
});

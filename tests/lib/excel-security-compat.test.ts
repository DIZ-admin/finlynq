import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { extractExcelRows, parseExcelSheets } from "../../src/lib/excel-parser";

const require = createRequire(import.meta.url);

async function workbookFixture() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Synthetic statement");
  sheet.addRow(["Date", "Amount", "Payee", "Note"]);
  sheet.addRow([new Date("2026-01-02T00:00:00Z"), -12.5,
    { richText: [{ text: "Synthetic " }, { text: "payee" }] },
    { text: "Example", hyperlink: "https://example.invalid/" }]);
  sheet.addRow(["2026-01-03", { formula: "1+2", result: 3 }, "Fixture", ""]);
  workbook.addWorksheet("Empty");
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe("Excel dependency security compatibility", () => {
  it("resolves patched Glob for both archiver-utils consumers", () => {
    const archiverRequire = createRequire(require.resolve("archiver"));
    const zipRequire = createRequire(archiverRequire.resolve("zip-stream"));
    for (const consumer of [archiverRequire, zipRequire]) {
      const utilsRequire = createRequire(consumer.resolve("archiver-utils"));
      expect(utilsRequire("glob/package.json").version).toBe("14.0.6");
      const utils = consumer("archiver-utils");
      // Exercise the exact legacy API; changing to a modern async-only Glob
      // could otherwise produce a green audit but break archive consumers.
      expect(utils.file.expand({ cwd: process.cwd() }, ["package.json"]))
        .toEqual(["package.json"]);
    }
  });

  it("keeps absolute ignore rules effective for brace-containing roots", () => {
    const base = mkdtempSync(join(tmpdir(), "finlynq-glob-security-"));
    try {
      const archiverRequire = createRequire(require.resolve("archiver"));
      const zipRequire = createRequire(archiverRequire.resolve("zip-stream"));
      for (const name of ["plain", "root{7,8}"]) {
        const cwd = join(base, name);
        mkdirSync(cwd);
        writeFileSync(join(cwd, "keep.txt"), "synthetic public marker");
        writeFileSync(join(cwd, "skip.log"), "synthetic excluded marker");
        for (const consumer of [archiverRequire, zipRequire]) {
          const utilsRequire = createRequire(consumer.resolve("archiver-utils"));
          const glob = utilsRequire("glob");
          expect(glob.sync("*", { cwd, root: cwd, ignore: ["/skip.log"] }))
            .toEqual(["keep.txt"]);
        }
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  // Both baseline and candidate ExcelJS fail to stream the document-writer
  // fixture above (missing workbook model). Use its real streaming writer to
  // check the supported streaming pair; document parsing is tested separately.
  it("preserves ExcelJS streaming reader compatibility with the new Unzipper", async () => {
    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useSharedStrings: true, useStyles: true });
    const sheet = writer.addWorksheet("Synthetic statement");
    sheet.addRow(["Date", "Amount", "Payee", "Note"]).commit();
    sheet.addRow([new Date("2026-01-02T00:00:00Z"), -12.5, "Synthetic payee", ""]).commit();
    sheet.addRow(["2026-01-03", 3, "Fixture", ""]).commit();
    await writer.commit();
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(
      Readable.from([Buffer.concat(chunks)]),
      { worksheets: "emit", sharedStrings: "cache", styles: "cache" },
    );
    const sheets: unknown[][][] = [];
    for await (const sheet of reader) {
      const rows: unknown[][] = [];
      sheets.push(rows);
      for await (const row of sheet) {
        rows.push((row.values as unknown[]).slice(1));
      }
    }
    expect(sheets[0]).toHaveLength(3);
    expect(sheets[0][0]).toEqual(["Date", "Amount", "Payee", "Note"]);
    expect(sheets[0][1][0]).toEqual(new Date("2026-01-02T00:00:00Z"));
    expect(sheets[0][1][1]).toBe(-12.5);
  });

  it("replaces the legacy unzipper/fstream/rimraf dependency branch", () => {
    const excelRequire = createRequire(require.resolve("exceljs"));
    const pkg = excelRequire("unzipper/package.json");
    expect(pkg.version).toBe("0.12.5");
    expect(pkg.dependencies).not.toHaveProperty("fstream");
  });

  it("preserves multi-sheet previews and structured-cell normalization", async () => {
    const sheets = await parseExcelSheets(await workbookFixture());
    expect(sheets).toEqual([
      {
        name: "Synthetic statement", headers: ["Date", "Amount", "Payee", "Note"],
        sampleRows: [
          ["2026-01-02", "-12.5", "Synthetic payee", "Example"],
          ["2026-01-03", "3", "Fixture", ""],
        ], totalRows: 2,
      },
      { name: "Empty", headers: [], sampleRows: [], totalRows: 0 },
    ]);
  });

  it("preserves actual import mapping and optional sign flip", async () => {
    const result = await extractExcelRows(await workbookFixture(), "Synthetic statement", {
      date: "Date", amount: "Amount", payee: "Payee", note: "Note", flipSign: true,
    });
    expect(result.errors).toEqual([]);
    expect(result.totalRows).toBe(2);
    expect(result.rows.map(({ date, amount, payee }) => ({ date, amount, payee })))
      .toEqual([
        { date: "2026-01-02", amount: 12.5, payee: "Synthetic payee" },
        { date: "2026-01-03", amount: -3, payee: "Fixture" },
      ]);
  });

  it("rejects corrupt input and unknown sheets", async () => {
    await expect(parseExcelSheets(Buffer.from("not an XLSX")))
      .rejects.toThrow("Could not read Excel file");
    await expect(extractExcelRows(await workbookFixture(), "Missing", { date: "Date", amount: "Amount" }))
      .rejects.toThrow('Sheet "Missing" not found');
  });

  it("preserves Archiver output and Unzipper Open/Parse APIs", async () => {
    const archiver = require("archiver");
    const unzipper = require("unzipper");
    const archive = archiver("zip", { zlib: { level: 1 } });
    const chunks: Buffer[] = [];
    const complete = new Promise<Buffer>((resolve, reject) => {
      archive.on("error", reject);
      archive.on("data", (chunk: Buffer) => chunks.push(chunk));
      archive.on("end", () => resolve(Buffer.concat(chunks)));
    });
    archive.append("synthetic marker", { name: "fixture.txt" });
    await archive.finalize();
    const buffer = await complete;
    const directory = await unzipper.Open.buffer(buffer);
    expect(directory.files.map((entry: { path: string }) => entry.path)).toEqual(["fixture.txt"]);
    expect((await directory.files[0].buffer()).toString()).toBe("synthetic marker");
    const parsed = Readable.from([buffer]).pipe(unzipper.Parse({ forceStream: true }));
    const entries: string[] = [];
    for await (const entry of parsed) {
      entries.push(entry.path);
      expect((await entry.buffer()).toString()).toBe("synthetic marker");
    }
    expect(entries).toEqual(["fixture.txt"]);
  });
});

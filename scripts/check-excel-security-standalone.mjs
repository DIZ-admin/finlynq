// Run after `npm run build`. Uses only standalone-traced packages and synthetic
// in-memory workbook data. No server, database, credentials or network required.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

async function main() {
  const root = path.resolve(process.argv[2] || '.next/standalone');
  const req = createRequire(path.join(root, 'server.js'));
  function traced(loader, name) {
    const entry = loader.resolve(name);
    assert.ok(entry.startsWith(root + path.sep), `${name} fell back outside standalone`);
    return entry;
  }
  const excelEntry = traced(req, 'exceljs');
  const excelRequire = createRequire(excelEntry);
  traced(excelRequire, 'unzipper');
  assert.equal(excelRequire('unzipper/package.json').version, '0.12.5');
  const archiverRequire = createRequire(traced(excelRequire, 'archiver'));
  const zipRequire = createRequire(traced(archiverRequire, 'zip-stream'));
  for (const loader of [archiverRequire, zipRequire]) {
    const utilsRequire = createRequire(traced(loader, 'archiver-utils'));
    traced(utilsRequire, 'glob');
    assert.equal(utilsRequire('glob/package.json').version, '14.0.6');
  }
  const ExcelJS = req('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Synthetic').addRows([
    ['Date', 'Amount'], ['2026-01-02', 12.5],
  ]);
  const restored = new ExcelJS.Workbook();
  await restored.xlsx.load(await workbook.xlsx.writeBuffer());
  assert.equal(restored.worksheets[0].rowCount, 2);
  assert.equal(restored.worksheets[0].getRow(2).getCell(2).value, 12.5);
  console.log(JSON.stringify({
    standalone_trace: 'PASS', xlsx_roundtrip: 'PASS',
    exceljs: req('exceljs/package.json').version,
    unzipper: excelRequire('unzipper/package.json').version, glob: '14.0.6',
  }));
}

main().catch((error) => {
  console.error(`${error.name}: ${error.message}`);
  process.exitCode = 1;
});

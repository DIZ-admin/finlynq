// Run after `npm run build`. Copy the artifact outside the checkout, then
// exercise traced packages with synthetic data and a strict CJS resolution guard.
// No server, database, credentials or network required. Not an OS sandbox.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import Module, { createRequire, isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function contained(root, entry) {
  const real = realpathSync(entry);
  assert.ok(real === root || real.startsWith(root + path.sep), 'dependency escaped standalone');
  return real;
}

function privateClass(name) {
  return /^(?:\.env(?:\..*)?|auth\.json|secrets?)$|\.(?:db|sqlite3?|log)$/i.test(name);
}

// Metadata-only preflight: do not read/copy runtime evidence or secret stores.
// Locally generated logs can appear in Next's trace. Docker excludes *.log;
// apply the same no-copy boundary to this disposable dependency-only probe.
function preflight(root, dir = root) {
  let excluded = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (privateClass(entry.name)) {
      excluded++;
      continue;
    }
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) contained(root, file);
    else if (entry.isDirectory()) excluded += preflight(root, file);
  }
  return excluded;
}

async function probe(root) {
  root = realpathSync(root);
  const resolveFilename = Module._resolveFilename;
  let guardedResolutions = 0;
  Module._resolveFilename = function (name, ...args) {
    const entry = resolveFilename.call(this, name, ...args);
    if (!isBuiltin(entry)) {
      contained(root, entry);
      guardedResolutions++;
    }
    return entry;
  };
  try {
    const req = createRequire(path.join(root, 'server.js'));
    // A real file outside the artifact must be rejected even when it exists.
    assert.throws(() => req.resolve(fileURLToPath(import.meta.url)), /dependency escaped standalone/);
    function traced(loader, name) {
      return contained(root, loader.resolve(name));
    }
    const excelRequire = createRequire(traced(req, 'exceljs'));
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
    assert.ok(guardedResolutions > 0);
    console.log(JSON.stringify({
      standalone_trace: 'PASS', xlsx_roundtrip: 'PASS', isolated_artifact: true,
      guarded_cjs_resolutions: guardedResolutions,
      exceljs: req('exceljs/package.json').version,
      unzipper: excelRequire('unzipper/package.json').version, glob: '14.0.6',
    }));
  } finally {
    Module._resolveFilename = resolveFilename;
  }
}

async function main() {
  if (process.argv[2] === '--isolated-probe') {
    await probe(process.argv[3]);
    return;
  }
  const source = realpathSync(process.argv[2] || '.next/standalone');
  const excludedPrivateEntries = preflight(source);
  const temporary = mkdtempSync(path.join(tmpdir(), 'finlynq-standalone-security-'));
  try {
    const root = path.join(temporary, 'artifact');
    assert.ok(!root.startsWith(source + path.sep), 'copy must be outside source artifact');
    cpSync(source, root, {
      recursive: true, dereference: false, verbatimSymlinks: true,
      filter: (entry) => !privateClass(path.basename(entry)),
    });
    assert.equal(preflight(realpathSync(root)), 0);
    const env = { NODE_ENV: 'production', NODE_PATH: '', NODE_OPTIONS: '' };
    for (const key of ['PATH', 'TMPDIR', 'SYSTEMROOT']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const result = spawnSync(process.execPath,
      [fileURLToPath(import.meta.url), '--isolated-probe', root],
      { cwd: root, env, encoding: 'utf8', timeout: 30000 },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.isolated_artifact, true);
    console.log(JSON.stringify({ ...receipt, excluded_private_entries: excludedPrivateEntries }));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`${error.name}: ${error.message}`);
  process.exitCode = 1;
});

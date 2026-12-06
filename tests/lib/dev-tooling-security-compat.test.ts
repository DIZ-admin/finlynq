import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

describe("dev-tooling security compatibility", () => {
  it("keeps Vitest, coverage and mocker on the reviewed patched release", () => {
    const version = require("vitest/package.json").version;
    const vitestRequire = createRequire(require.resolve("vitest"));
    expect(version).toBe("4.1.12");
    expect(require("@vitest/coverage-v8/package.json").version).toBe(version);
    expect(vitestRequire("@vitest/mocker/package.json").version).toBe(version);
  });

  it("resolves patched minimatch under both affected tooling consumers", () => {
    const estreeRequire = createRequire(require.resolve("@typescript-eslint/typescript-estree"));
    const morphRequire = createRequire(require.resolve("ts-morph"));
    const commonRequire = createRequire(morphRequire.resolve("@ts-morph/common"));
    for (const consumer of [estreeRequire, commonRequire]) {
      expect(consumer("minimatch/package.json").version).toBe("11.0.10");
      const { minimatch, escape } = consumer("minimatch");
      const literal = "synthetic{7,8}[fixture].ts";
      expect(minimatch(literal, escape(literal, { magicalBraces: true }))).toBe(true);
      expect(minimatch("synthetic7fixture.ts", escape(literal, { magicalBraces: true }))).toBe(false);
    }
  });

  it("preserves ts-morph's real in-memory glob inclusion and exclusion", () => {
    const { Project } = require("ts-morph");
    const project = new Project({ useInMemoryFileSystem: true });
    project.getFileSystem().writeFileSync("/synthetic/src/main.ts", "export const value: number = 42;");
    project.getFileSystem().writeFileSync("/synthetic/src/ignored.test.ts", "export const ignored = true;");
    const files = project.addSourceFilesAtPaths(["/synthetic/**/*.ts", "!/synthetic/**/*.test.ts"]);
    expect(files.map((file: { getBaseName(): string }) => file.getBaseName())).toEqual(["main.ts"]);
    expect(files[0].getVariableDeclarationOrThrow("value").getInitializerOrThrow().getText()).toBe("42");
  });

  it("retains the old loader API with a patched esbuild, sync and async", async () => {
    const loaderRequire = createRequire(require.resolve("@esbuild-kit/esm-loader"));
    const coreRequire = createRequire(loaderRequire.resolve("@esbuild-kit/core-utils"));
    expect(coreRequire("esbuild/package.json").version).toBe("0.25.12");
    const core = loaderRequire("@esbuild-kit/core-utils");
    const source = "export const value: number = 42;";
    const sync = core.transformSync(source, "/synthetic/sync-security-fixture.ts", { format: "cjs" });
    const asyncResult = await core.transform(source, "/synthetic/async-security-fixture.ts", { format: "cjs" });
    for (const result of [sync, asyncResult]) {
      const sandboxModule = { exports: {} as { value?: number } };
      runInNewContext(result.code, { module: sandboxModule, exports: sandboxModule.exports });
      expect(sandboxModule.exports.value).toBe(42);
      expect(result.map).toBeTruthy();
    }
  });

  it("exports a synthetic Drizzle schema offline without DB credentials or project config", () => {
    const cwd = mkdtempSync(join(tmpdir(), "finlynq-drizzle-security-"));
    try {
      const root = resolve(dirname(require.resolve("drizzle-kit")));
      const schema = resolve("tests/fixtures/drizzle-security-schema.ts");
      const env: NodeJS.ProcessEnv = {
        NODE_ENV: "test",
        ...Object.fromEntries(
          ["PATH", "HOME", "TMPDIR", "SYSTEMROOT"].flatMap((name) =>
            process.env[name] ? [[name, process.env[name]!]] : []),
        ),
      };
      const result = spawnSync(process.execPath,
        [join(root, "bin.cjs"), "export", "--dialect", "postgresql", "--schema", schema],
        { cwd, env, encoding: "utf8", timeout: 20000 },
      );
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('CREATE TABLE "security_fixture"');
      expect(result.stdout).toContain('"label" text NOT NULL');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

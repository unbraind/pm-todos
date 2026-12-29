import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

/** Run the release updater against a temporary package. */
function updateVersion(t: TestContext, source: string) {
  const cwd = mkdtempSync(join(tmpdir(), "todos-release-version-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const index = join(cwd, "index.ts"), manifest = join(cwd, "manifest.json");
  writeFileSync(index, source);
  writeFileSync(manifest, '{"version":"1.0.0"}\n');
  writeFileSync(join(cwd, "package.json"), '{"version":"2.0.0"}\n');
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "../scripts/update-release-version.ts")],
    { cwd, encoding: "utf8", timeout: 10000 });
  assert.ifError(result.error);
  return { ...result, source: readFileSync(index, "utf8"), manifest: readFileSync(manifest, "utf8") };
}

const nestedVersions = `const extension = {
  before: {
    version: "before",
  },
  version: "1.0.0",
  after: {
    version: "after",
  },
};
`;

test("the release updater rewrites the extension version between two nested versions", (t) => {
  const result = updateVersion(t, nestedVersions);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.source, nestedVersions.replace('"1.0.0"', '"2.0.0"'));
  assert.equal(JSON.parse(result.manifest).version, "2.0.0");
});

for (const fields of [0, 2]) {
  test(`the release updater refuses ${fields} extension version fields before writing`, (t) => {
    const source = nestedVersions.replace('  version: "1.0.0",\n', '  version: "1.0.0",\n'.repeat(fields));
    const result = updateVersion(t, source);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /expected exactly one extension version field/i);
    assert.equal(result.source, source);
    assert.equal(result.manifest, '{"version":"1.0.0"}\n');
  });
}

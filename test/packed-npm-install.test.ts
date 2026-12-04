import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { packedNpmInstall } from "../scripts/packed-npm-install.ts";
import { testTime } from "./support/depth.ts";

const exec = promisify(execFile);

test("the global npm consumer installs from the matrix cache when the registry becomes unavailable", {
  timeout: testTime(30000),
}, async t => {
  const root = mkdtempSync(join(tmpdir(), "packed-npm-install-"));
  const npm = process.platform === "win32" ? process.execPath : "npm";
  const npmArgs = process.platform === "win32"
    ? [join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")]
    : [];
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: root,
    USERPROFILE: root,
    npm_config_globalconfig: join(root, "global-npmrc"),
    npm_config_userconfig: devNull,
    npm_config_cache: join(root, "pack-cache"),
    npm_config_fetch_retries: "0",
    npm_config_audit: "false",
    npm_config_fund: "false",
    PM_TELEMETRY_DISABLED: "1",
    PM_SENTRY_DISABLED: "1",
  };
  const host = "packed-test-host";
  const extension = "packed-test-extension";
  const version = "1.0.0";
  const server = createServer();
  t.after(() => {
    server.close();
    server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  });

  for (const name of [host, extension]) {
    const source = join(root, name);
    mkdirSync(source);
    writeFileSync(join(source, "package.json"), JSON.stringify({ name, version }));
    await exec(npm, [...npmArgs, "pack", "--ignore-scripts", "--pack-destination", root], {
      cwd: source, env,
    });
  }
  const tarball = readFileSync(join(root, `${host}-${version}.tgz`));
  const integrity = "sha512-" + createHash("sha512").update(tarball).digest("base64");
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const tarballPath = `/${host}/-/${host}-${version}.tgz`;
  const metadata = { name: host, "dist-tags": { latest: version }, versions: {
    [version]: { name: host, version, dist: { tarball: registry + tarballPath, integrity } },
  } };
  const requests: string[] = [];
  let available = true;
  server.on("request", (request, response) => {
    requests.push(request.url ?? "");
    response.setHeader("Cache-Control", "max-age=0");
    if (!available) {
      response.writeHead(503).end();
    } else if (request.url === tarballPath) {
      response.writeHead(200).end(tarball);
    } else {
      response.setHeader("Content-Type", "application/json");
      response.writeHead(200).end(JSON.stringify(metadata));
    }
  });

  const project = join(root, "project");
  const global = join(root, "global");
  const prefix = join(global, "prefix");
  mkdirSync(project);
  mkdirSync(global);
  const artifact = join(root, `${extension}-${version}.tgz`);
  const projectInstall = packedNpmInstall(root, `${host}@${version}`, artifact);
  const globalInstall = packedNpmInstall(root, `${host}@${version}`, artifact, prefix);
  await exec(npm, [...npmArgs, ...projectInstall.args], {
    cwd: project, env: { ...env, npm_config_cache: projectInstall.cache, npm_config_registry: registry },
  });
  assert.ok(requests.includes(`/${host}`));
  assert.ok(requests.includes(tarballPath));

  available = false;
  requests.length = 0;
  await exec(npm, [...npmArgs, ...globalInstall.args], {
    cwd: global, env: { ...env, npm_config_cache: globalInstall.cache, npm_config_registry: registry },
  });
  assert.deepEqual(requests, []);
  const globalModules = process.platform === "win32" ? join(prefix, "node_modules") : join(prefix, "lib", "node_modules");
  for (const name of [host, extension]) {
    assert.equal(JSON.parse(readFileSync(join(globalModules, name, "package.json"), "utf8")).version, version);
  }
});

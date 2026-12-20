// Only the GitHub-hosted publish job has the npm trusted publisher identity.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

type Registry = {
  "dist-tags": Record<string, string>;
  versions: Record<string, { gitHead: string; dist: { integrity: string } }>;
};
type Release = { version: string; sha: string; integrity: string };

function stable(version: string) {
  assert(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version), "Expected a stable version");
  return version.split(".").map(BigInt);
}

// A retry can verify a matching publication, but must never overwrite or retag it.
export function shouldPublish({ version, sha, integrity }: Release, registry: Registry) {
  const target = stable(version);
  const latest = registry["dist-tags"].latest;
  assert(latest, "Missing latest tag");
  const current = stable(latest);
  const existing = registry.versions[version];
  if (existing) {
    assert.equal(existing.gitHead, sha, "Different commit already published");
    assert.equal(existing.dist.integrity, integrity, "Different archive already published");
    assert.equal(latest, version, "Published version is not latest");
    return false;
  }
  const difference = target.findIndex((part, index) => part !== current[index]);
  const next = target[difference];
  const previous = current[difference];
  assert(next !== undefined && previous !== undefined && next > previous, "Release must advance latest");
  return true;
}

async function metadata(): Promise<Registry> {
  const response = await fetch("https://registry.npmjs.org/simwren", { signal: AbortSignal.timeout(15000) });
  assert(response.ok, `npm registry returned ${response.status}`);
  return (await response.json()) as Registry;
}

async function publish(version: string) {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(pkg.name, "simwren");
  assert.equal(pkg.version, version);
  assert.equal(JSON.parse(readFileSync(".release-please-manifest.json", "utf8"))["."], version);
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const [archive] = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json"], { encoding: "utf8" }),
  );
  const release = { version, sha, integrity: archive.integrity };
  console.log(release);
  const before = await metadata();
  if (!shouldPublish(release, before)) return;
  execFileSync("npm", ["publish", "--tag", "latest"], { stdio: "inherit" });
  // The public registry can lag a successful upload by several minutes. Never retry the write.
  for (let attempt = 0; attempt < 30; attempt++) {
    await delay(10000);
    const after = await metadata();
    if (!after.versions[version] || after["dist-tags"].latest !== version) continue;
    assert.equal(shouldPublish(release, after), false);
    assert.deepEqual(after["dist-tags"], { ...before["dist-tags"], latest: version });
    return;
  }
  throw Error("Timed out waiting for npm. Check the registry before recovery.");
}

if (process.argv[1] === import.meta.filename) {
  const version = process.argv[2];
  assert(version && process.env.GITHUB_ACTIONS === "true", "Use the release workflow");
  await publish(version);
}

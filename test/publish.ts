// Only the GitHub-hosted publish job has the npm trusted publisher identity.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
  const { latest, ...otherTags } = registry["dist-tags"];
  // Review intentional prerelease tag changes in source so retries use the same baseline.
  assert.deepEqual(otherTags, { next: "0.2.0-rc.1" }, "Unexpected npm tags");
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

async function archiveExists(version: string) {
  const url = `https://registry.npmjs.org/simwren/-/simwren-${version}.tgz`;
  const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(15000) }).catch(() => null);
  return response?.ok === true;
}

export function testedIntegrity(file: string) {
  const integrity = "sha512-" + createHash("sha512").update(readFileSync(file)).digest("base64");
  assert.equal(
    integrity,
    readFileSync(join(dirname(file), "integrity"), "utf8").trim(),
    "Archive differs from tested package",
  );
  return integrity;
}

async function publish(version: string) {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(pkg.name, "simwren");
  assert.equal(pkg.version, version);
  assert.equal(JSON.parse(readFileSync(".release-please-manifest.json", "utf8"))["."], version);
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  assert.equal(sha, process.env.GITHUB_SHA);
  const file = process.argv[3];
  assert(file);
  const integrity = testedIntegrity(file);
  const packed = JSON.parse(
    execFileSync("tar", ["-xOzf", file, "package/package.json"], { encoding: "utf8" }),
  );
  assert.equal(packed.name, pkg.name);
  assert.equal(packed.version, version);
  assert.equal(packed.gitHead, sha);
  const release = { version, sha, integrity };
  console.log(release);
  const before = await metadata();
  execFileSync("bash", ["test/release-target.sh", "verify"], {
    stdio: "inherit",
    env: { ...process.env, TAG: "v" + version },
  });
  if (shouldPublish(release, before))
    execFileSync("npm", ["publish", file, "--ignore-scripts", "--tag", "latest"], { stdio: "inherit" });
  // An earlier run uploaded this version, but the archive can still be late.
  else if (await archiveExists(version)) return;
  // The public registry can lag a successful upload by several minutes. Never retry the write.
  for (let attempt = 0; attempt < 54; attempt++) {
    await delay(10000);
    // The upload succeeded, so a failed read must not fail the job. A mismatch below still does.
    const after = await metadata().catch((error: unknown) => console.warn("Registry read failed.", error));
    if (!after?.versions[version] || after["dist-tags"].latest !== version) continue;
    assert.equal(shouldPublish(release, after), false);
    assert.deepEqual(after["dist-tags"], { ...before["dist-tags"], latest: version });
    // The metadata can appear before the archive that the verify job installs.
    if (await archiveExists(version)) return;
  }
  throw Error("Timed out waiting for npm. Check the registry before recovery.");
}

if (process.argv[1] === import.meta.filename) {
  const version = process.argv[2];
  assert(version && process.env.GITHUB_ACTIONS === "true", "Use the release workflow");
  await publish(version);
}

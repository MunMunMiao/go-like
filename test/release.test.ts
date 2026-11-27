// scripts/release.ts is exercised only as a subprocess, so the root coverage threshold never loads it.
// The pack tests call the real `npm pack`; stage and verify use a fake npm on PATH.
import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const script = join(import.meta.dir, "../scripts/release.ts")
const repository = "git+https://github.com/MunMunMiao/go-like.git"
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function temp(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "go-like-release-"))
  roots.push(root)
  return root
}

async function json(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true })
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
}

async function edit(path: string, change: (manifest: Record<string, any>) => void): Promise<void> {
  const manifest = JSON.parse(await readFile(path, "utf8")) as Record<string, any>
  change(manifest)
  await json(path, manifest)
}

/** Builds a two-package release repository whose dist directories are already built. */
async function fixture(version = "1.2.3"): Promise<string> {
  const root = await temp()
  await json(join(root, "package.json"), {
    name: "root",
    private: true,
    version,
    workspaces: ["packages/*"]
  })
  await writeFile(
    join(root, "CHANGELOG.md"),
    `# Changelog\n\n## [${version}] - 2026-11-18\n\n- first\n`
  )
  for (const name of ["core", "plug"]) {
    const full = `@go-like/${name}`
    const peers = name === "plug" ? { peerDependencies: { "@go-like/core": version } } : {}
    await json(join(root, "packages", name, "package.json"), {
      name: full,
      version,
      type: "module",
      publishConfig: { access: "public" },
      scripts: { prepublishOnly: "echo 'See RELEASING.md' >&2 && exit 1" },
      exports: { ".": "./src/index.ts" },
      ...peers
    })
    const dist = join(root, "packages", name, "dist")
    await json(join(dist, "package.json"), {
      name: full,
      version,
      type: "module",
      publishConfig: { access: "public" },
      exports: {
        ".": { types: "./index.d.ts", import: "./index.js", default: "./index.js" },
        "./package.json": "./package.json"
      },
      ...peers,
      license: "MIT",
      repository: { type: "git", url: repository }
    })
    await writeFile(join(dist, "index.js"), "export const value = 1\n")
    await writeFile(join(dist, "index.d.ts"), "export declare const value = 1\n")
    await writeFile(join(dist, "LICENSE"), "MIT\n")
    await writeFile(join(dist, "README.md"), `# ${full}\n`)
  }
  return root
}

interface Cli {
  readonly code: number
  readonly out: string
}

async function cli(args: string[], env: Record<string, string> = {}): Promise<Cli> {
  const home = await temp()
  // CI sets GITHUB_SHA to the real commit. Each case states the commit it tests, so the host
  // value must not reach stage's comparison and hide the branch under test.
  const base = { ...process.env }
  delete base.GITHUB_SHA
  const child = Bun.spawn([process.execPath, script, ...args], {
    env: {
      ...base,
      npm_config_cache: join(home, "cache"),
      npm_config_userconfig: join(home, "npmrc"),
      npm_config_update_notifier: "false",
      ...env
    },
    stdout: "pipe",
    stderr: "pipe"
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited
  ])
  return { code, out: `${stdout}${stderr}` }
}

interface Fake {
  readonly env: Record<string, string>
  readonly log: () => Promise<string[]>
}

/** Installs a fake npm that records calls and answers from a JSON state file. */
async function fakeNpm(state: Record<string, unknown> = {}): Promise<Fake> {
  const dir = await temp()
  const stub = join(dir, "bin", "npm")
  await mkdir(join(dir, "bin"), { recursive: true })
  await writeFile(
    stub,
    `#!${process.execPath}
const fs = require("node:fs")
const state = JSON.parse(fs.readFileSync(process.env.FAKE_NPM_STATE, "utf8"))
const args = process.argv.slice(2)
fs.appendFileSync(process.env.FAKE_NPM_LOG, args.join(" ") + "\\n")
const [a, b, c] = args
if (a === "stage" && b === "publish") {
  if (c === "--help") process.exit(state.noStage ? 1 : 0)
  if (state.failOn && c.includes(state.failOn)) { console.error(state.failMessage || "boom"); process.exit(1) }
  process.exit(0)
}
if (a === "view") {
  if (state.viewError && c === state.viewError) { console.error("npm error code E500 registry unreachable"); process.exit(1) }
  const entry = (state.published || {})[b]
  if (c === "version") {
    if (!entry) { console.error("npm error code E404"); process.exit(1) }
    console.log(b.split("@").pop()); process.exit(0)
  }
  if (c === "dist.integrity") {
    const seen = fs.readFileSync(process.env.FAKE_NPM_LOG, "utf8").split("\\n").filter((line) => line === args.join(" ")).length
    console.log(entry && seen > (state.hideFirst || 0) ? entry.integrity : ""); process.exit(0)
  }
  if (c.startsWith("dist-tags.")) { console.log(((state.tags || {})[b] || {})[c.slice(10)] || ""); process.exit(0) }
}
console.error("unexpected npm call: " + args.join(" ")); process.exit(2)
`
  )
  await chmod(stub, 0o755)
  await json(join(dir, "state.json"), state)
  await writeFile(join(dir, "calls.log"), "")
  return {
    env: {
      PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`,
      FAKE_NPM_STATE: join(dir, "state.json"),
      FAKE_NPM_LOG: join(dir, "calls.log")
    },
    log: async () => (await readFile(join(dir, "calls.log"), "utf8")).split("\n").filter(Boolean)
  }
}

async function packed(root: string, env: Record<string, string> = {}): Promise<string> {
  const out = join(root, "out")
  const result = await cli(["pack", "--out", out, "--root", root], env)
  expect(result.out).toContain("packed 2 packages")
  return out
}

function stagedCalls(calls: string[], out: string): string[] {
  return calls
    .filter((call) => call.startsWith("stage publish ") && !call.includes("--help"))
    .map((call) => call.replace(out, "OUT"))
}

async function visible(out: string, extra: Record<string, unknown> = {}) {
  const release = JSON.parse(await readFile(join(out, "release.json"), "utf8")) as {
    packages: Array<{ name: string; integrity: string }>
  }
  const published: Record<string, unknown> = {}
  const tags: Record<string, unknown> = {}
  for (const item of release.packages) {
    published[`${item.name}@1.2.3`] = { integrity: item.integrity }
    tags[item.name] = { latest: "1.2.3" }
  }
  return fakeNpm({ published, tags, ...extra })
}

test("npm is available for the pack tests", () => {
  expect(Bun.which("npm")).not.toBeNull()
})

test("check accepts a consistent release", async () => {
  const root = await fixture()
  const result = await cli(["check", "--root", root])
  expect(result.code).toBe(0)
  expect(result.out).toContain("release check passed for 2 packages")
})

test("check reports every broken publish invariant", async () => {
  const core = (root: string) => join(root, "packages/core/package.json")
  const plug = (root: string) => join(root, "packages/plug/package.json")
  const coreDist = (root: string) => join(root, "packages/core/dist/package.json")
  const plugDist = (root: string) => join(root, "packages/plug/dist/package.json")
  const rootManifest = (root: string) => join(root, "package.json")
  const cases: Array<[string, (root: string) => Promise<void>, string]> = [
    ["version", (r) => edit(plug(r), (m) => (m.version = "9.9.9")), "differs from root"],
    [
      "pin",
      (r) => edit(plug(r), (m) => (m.peerDependencies["@go-like/core"] = "1.2.0")),
      "expected exactly 1.2.3"
    ],
    [
      "dist pin",
      (r) => edit(plugDist(r), (m) => (m.peerDependencies["@go-like/core"] = "1.2.0")),
      "dist peerDependencies.@go-like/core is 1.2.0"
    ],
    [
      "missing guard",
      (r) => edit(core(r), (m) => delete m.scripts.prepublishOnly),
      "must block direct publish"
    ],
    [
      "guard that lets publish through",
      (r) => edit(core(r), (m) => (m.scripts.prepublishOnly = "true")),
      "must exit non-zero"
    ],
    [
      "directory",
      (r) => edit(core(r), (m) => (m.publishConfig.directory = "dist")),
      "publishConfig.directory"
    ],
    ["access", (r) => edit(core(r), (m) => delete m.publishConfig.access), "publishConfig.access"],
    ["scope", (r) => edit(core(r), (m) => (m.name = "core")), "name must match @go-like/"],
    [
      "dotted name",
      (r) => edit(core(r), (m) => (m.name = "@go-like/foo.bar")),
      "name must match @go-like/"
    ],
    [
      "private package",
      (r) => edit(core(r), (m) => (m.private = true)),
      "holds only published packages"
    ],
    [
      "numeric prerelease",
      (r) => edit(rootManifest(r), (m) => (m.version = "1.2.3-1")),
      "needs an alphabetic first identifier"
    ],
    [
      "range-like dist-tag x",
      (r) => edit(rootManifest(r), (m) => (m.version = "1.2.3-x.1")),
      "needs an alphabetic first identifier"
    ],
    [
      "range-like dist-tag v1",
      (r) => edit(rootManifest(r), (m) => (m.version = "1.2.3-v1.0")),
      "needs an alphabetic first identifier"
    ],
    [
      "leading-zero prerelease",
      (r) => edit(rootManifest(r), (m) => (m.version = "1.2.3-rc.01")),
      "is not SemVer"
    ],
    [
      "src export",
      (r) => edit(coreDist(r), (m) => (m.exports["."].import = "./src/index.ts")),
      "not built"
    ],
    [
      "workspace",
      (r) => edit(plugDist(r), (m) => (m.dependencies = { x: "workspace:*" })),
      "workspace:*"
    ],
    ["dist scripts", (r) => edit(coreDist(r), (m) => (m.scripts = {})), "must not contain scripts"],
    [
      "repository",
      (r) => edit(coreDist(r), (m) => (m.repository.url = "git+https://example.com/x.git")),
      "repository.url"
    ],
    [
      "dist publishConfig",
      (r) => edit(coreDist(r), (m) => (m.publishConfig = {})),
      "publishConfig must be exactly"
    ],
    [
      "dist version",
      (r) => edit(coreDist(r), (m) => (m.version = "0.0.1")),
      "dist name or version"
    ],
    ["missing dist", (r) => rm(coreDist(r)), "dist/package.json is missing"]
  ]
  for (const [label, mutate, expected] of cases) {
    const root = await fixture()
    await mutate(root)
    const result = await cli(["check", "--root", root])
    expect([label, result.code]).toEqual([label, 1])
    expect([label, result.out.includes(expected)]).toEqual([label, true])
  }
})

test("check rejects a bad root version and an empty packages directory", async () => {
  const root = await fixture()
  await edit(join(root, "package.json"), (m) => (m.version = "one"))
  await rm(join(root, "packages/core"), { recursive: true })
  await rm(join(root, "packages/plug"), { recursive: true })
  const result = await cli(["check", "--root", root])
  expect(result.code).toBe(1)
  expect(result.out).toContain("is not SemVer")
  expect(result.out).toContain("no packages found")
})

test("check rejects two directories that declare the same package", async () => {
  const root = await fixture()
  await json(join(root, "packages/plug2/package.json"), { name: "@go-like/plug", version: "1.2.3" })
  const result = await cli(["check", "--root", root])
  expect(result.code).toBe(1)
  expect(result.out).toContain("packages/plug and packages/plug2 both declare @go-like/plug")
})

test("check validates the tag and the changelog heading", async () => {
  const root = await fixture()
  expect((await cli(["check", "--tag", "v1.2.3", "--root", root])).code).toBe(0)
  const wrong = await cli(["check", "--tag", "v1.2.4", "--root", root])
  expect(wrong.code).toBe(1)
  expect(wrong.out).toContain("must equal v1.2.3")
  await writeFile(join(root, "CHANGELOG.md"), "# Changelog\n\n## [1.2.30] - 2026-11-18\n")
  const missing = await cli(["check", "--tag", "v1.2.3", "--root", root])
  expect(missing.code).toBe(1)
  expect(missing.out).toContain('"## [1.2.3] - YYYY-MM-DD"')
})

test("bump rewrites versions and exact pins and nothing else", async () => {
  const root = await fixture()
  const files = ["package.json", "packages/core/package.json", "packages/plug/package.json"].map(
    (file) => join(root, file)
  )
  const before = await Promise.all(files.map((file) => readFile(file, "utf8")))
  const result = await cli(["bump", "2.0.0-rc.1", "--root", root])
  expect(result.code).toBe(0)
  const after = await Promise.all(files.map((file) => readFile(file, "utf8")))
  expect(after).toEqual(before.map((source) => source.replaceAll("1.2.3", "2.0.0-rc.1")))
})

test("bump refuses unusable versions and stale pins without writing anything", async () => {
  const root = await fixture()
  expect((await cli(["bump", "next", "--root", root])).out).toContain("is not SemVer")
  expect((await cli(["bump", "1.2.3", "--root", root])).out).toContain("already at 1.2.3")
  expect((await cli(["bump", "1.3.0-1", "--root", root])).out).toContain(
    "needs an alphabetic first identifier"
  )
  expect((await cli(["bump", "1.3.0-x.1", "--root", root])).out).toContain(
    "needs an alphabetic first identifier"
  )
  await edit(join(root, "packages/plug/package.json"), (m) => {
    m.peerDependencies["@go-like/core"] = "1.2.0"
  })
  const stale = await cli(["bump", "1.3.0", "--root", root])
  expect(stale.code).toBe(1)
  expect(stale.out).toContain("expected exactly 1.3.0")
  expect(JSON.parse(await readFile(join(root, "package.json"), "utf8")).version).toBe("1.2.3")
})

test("pack writes one tarball per package and a verifiable release.json", async () => {
  const root = await fixture()
  const out = await packed(root, { GITHUB_SHA: "abc123" })
  const release = JSON.parse(await readFile(join(out, "release.json"), "utf8"))
  expect(release.version).toBe("1.2.3")
  expect(release.commit).toBe("abc123")
  expect(release.packages.map((item: { name: string }) => item.name)).toEqual([
    "@go-like/core",
    "@go-like/plug"
  ])
  for (const item of release.packages as Array<{
    file: string
    integrity: string
    shasum: string
  }>) {
    const bytes = await readFile(join(out, item.file))
    expect(item.integrity).toBe(`sha512-${createHash("sha512").update(bytes).digest("base64")}`)
    expect(item.shasum).toBe(createHash("sha1").update(bytes).digest("hex"))
  }
})

test("pack refuses broken inputs and leaking or incomplete tarballs", async () => {
  const broken = await fixture()
  await rm(join(broken, "packages/core/dist/package.json"))
  expect((await cli(["pack", "--root", broken])).out).toContain("dist/package.json is missing")

  const leaky = await fixture()
  await writeFile(join(leaky, "packages/core/dist/secret.ts"), "export {}\n")
  const leak = await cli(["pack", "--root", leaky])
  expect(leak.code).toBe(1)
  expect(leak.out).toContain("tarball leaks secret.ts")

  const mapped = await fixture()
  await writeFile(join(mapped, "packages/core/dist/index.js.map"), "{}\n")
  expect((await cli(["pack", "--root", mapped])).out).toContain("tarball leaks index.js.map")

  const sourced = await fixture()
  await mkdir(join(sourced, "packages/core/dist/src"), { recursive: true })
  await writeFile(join(sourced, "packages/core/dist/src/x.js"), "export {}\n")
  expect((await cli(["pack", "--root", sourced])).out).toContain("tarball leaks src/x.js")

  const bare = await fixture()
  await rm(join(bare, "packages/plug/dist/LICENSE"))
  expect((await cli(["pack", "--root", bare])).out).toContain("tarball lacks LICENSE")

  const unread = await fixture()
  await rm(join(unread, "packages/core/dist/README.md"))
  expect((await cli(["pack", "--root", unread])).out).toContain("tarball lacks README.md")
})

test("stage stages core first, then the rest, under latest and without a provenance flag", async () => {
  const root = await fixture()
  const out = await packed(root)
  const fake = await fakeNpm({ tags: { "@go-like/core": { latest: "0.0.0-stage" } } })
  const result = await cli(["stage", "--from", out, "--root", root], fake.env)
  expect(result.code).toBe(0)
  expect(result.out).toContain("staged @go-like/core@1.2.3")
  expect(result.out).toContain("staged 2 packages at 1.2.3 with tag latest")
  expect(result.out).toContain("Approve @go-like/core first")
  expect(stagedCalls(await fake.log(), out)).toEqual([
    "stage publish OUT/go-like-core-1.2.3.tgz --tag latest --access public",
    "stage publish OUT/go-like-plug-1.2.3.tgz --tag latest --access public"
  ])
})

test("stage derives a dist-tag from a prerelease and accepts an uppercase one", async () => {
  const root = await fixture("1.2.3-rc.1")
  const out = await packed(root)
  const fake = await fakeNpm()
  const result = await cli(["stage", "--from", out, "--root", root, "--dry-run"], fake.env)
  expect(result.code).toBe(0)
  expect(result.out).toContain("checked 2 packages at 1.2.3-rc.1 with tag rc")
  const calls = (await fake.log()).filter((call) => call.includes(".tgz"))
  expect(calls).toHaveLength(2)
  expect(calls.every((call) => call.includes("--tag rc") && call.includes("--dry-run"))).toBe(true)

  const upper = await fixture("1.2.3-RC.1")
  const upperOut = await packed(upper)
  const again = await fakeNpm()
  const staged = await cli(["stage", "--from", upperOut, "--root", upper, "--dry-run"], again.env)
  expect(staged.out).toContain("with tag RC")
  expect(stagedCalls(await again.log(), upperOut)[0]).toContain(
    "go-like-core-1.2.3-RC.1.tgz --tag RC"
  )

  const numeric = await fixture("1.2.3-1")
  const refusal = await cli(["pack", "--root", numeric])
  expect(refusal.code).toBe(1)
  expect(refusal.out).toContain("needs an alphabetic first identifier")
})

test("stage refuses tampered tarballs, public versions, a missing stage command, a different commit and a latest regression", async () => {
  const root = await fixture()
  const out = await packed(root, { GITHUB_SHA: "aaa" })

  const fake = await fakeNpm({ published: { "@go-like/plug@1.2.3": { integrity: "x" } } })
  const published = await cli(["stage", "--from", out, "--root", root], {
    ...fake.env,
    GITHUB_SHA: "aaa"
  })
  expect(published.out).toContain("@go-like/plug@1.2.3 is already public")
  expect((await fake.log()).some((call) => call.includes(".tgz"))).toBe(false)

  const mismatch = await cli(["stage", "--from", out, "--root", root], {
    ...fake.env,
    GITHUB_SHA: "bbb"
  })
  expect(mismatch.out).toContain("was packed at aaa, but this run is bbb")

  const noStage = await fakeNpm({ noStage: true })
  expect((await cli(["stage", "--from", out, "--root", root], noStage.env)).out).toContain(
    "cannot stage packages"
  )

  const newer = await fakeNpm({ tags: { "@go-like/core": { latest: "9.0.0" } } })
  const regression = await cli(["stage", "--from", out, "--root", root], newer.env)
  expect(regression.code).toBe(1)
  expect(regression.out).toContain("latest is 9.0.0, which is newer than 1.2.3")

  await writeFile(join(out, "go-like-core-1.2.3.tgz"), "tampered")
  const tampered = await cli(["stage", "--from", out, "--root", root], (await fakeNpm()).env)
  expect(tampered.code).toBe(1)
  expect(tampered.out).toContain("@go-like/core: tarball changed since pack")
})

test("stage aborts when the registry cannot be read instead of assuming the package is new", async () => {
  const root = await fixture()
  const out = await packed(root)
  const broken = await fakeNpm({ viewError: "version" })
  const version = await cli(["stage", "--from", out, "--root", root], broken.env)
  expect(version.code).toBe(1)
  expect(version.out).toContain("npm view @go-like/core@1.2.3 version failed")

  const latest = await fakeNpm({ viewError: "dist-tags.latest" })
  const regression = await cli(["stage", "--from", out, "--root", root], latest.env)
  expect(regression.code).toBe(1)
  expect(regression.out).toContain("npm view @go-like/core dist-tags.latest failed")
  expect((await latest.log()).some((call) => call.includes(".tgz"))).toBe(false)
  expect((await broken.log()).some((call) => call.includes(".tgz"))).toBe(false)
})

test("stage refuses a release.json that does not belong to the checkout", async () => {
  const root = await fixture()
  const out = await packed(root)
  const fake = await fakeNpm()
  const releasePath = join(out, "release.json")
  const original = await readFile(releasePath, "utf8")

  await edit(releasePath, (m) => (m.packages = m.packages.slice(0, 1)))
  expect((await cli(["stage", "--from", out, "--root", root], fake.env)).out).toContain(
    "lists different packages than the checkout"
  )

  await writeFile(releasePath, original)
  await edit(join(root, "package.json"), (m) => (m.version = "9.9.9"))
  expect((await cli(["stage", "--from", out, "--root", root], fake.env)).out).toContain(
    "release.json is for 1.2.3, but the checkout is 9.9.9"
  )
  expect((await fake.log()).some((call) => call.includes(".tgz"))).toBe(false)
})

test("stage allowlists every release.json field before it reaches a command line", async () => {
  const root = await fixture()
  const out = await packed(root)
  const fake = await fakeNpm()
  const releasePath = join(out, "release.json")
  const original = await readFile(releasePath, "utf8")
  const cases: Array<[(m: Record<string, any>) => void, string]> = [
    [(m) => (m.packages[0].name = "@evil/core"), "name @evil/core is invalid"],
    [(m) => (m.packages[0].name = "@go-like/--registry=x"), "is invalid"],
    [(m) => (m.packages[0].file = "../go-like-core-1.2.3.tgz"), "is invalid"],
    [(m) => (m.packages[0].file = "--registry=x.tgz"), "is invalid"],
    [(m) => (m.packages[0].integrity = "sha512-short"), "integrity of @go-like/core is invalid"],
    [(m) => (m.version = "latest"), "is not SemVer"]
  ]
  for (const [mutate, expected] of cases) {
    await writeFile(releasePath, original)
    await edit(releasePath, mutate)
    const result = await cli(["stage", "--from", out, "--root", root], fake.env)
    expect([expected, result.code, result.out.includes(expected)]).toEqual([expected, 1, true])
  }
  expect((await fake.log()).some((call) => call.includes(".tgz"))).toBe(false)
})

test("stage stops at the first failure and says what to reject", async () => {
  const root = await fixture()
  const out = await packed(root)
  const fake = await fakeNpm({ failOn: "plug" })
  const result = await cli(["stage", "--from", out, "--root", root], fake.env)
  expect(result.code).toBe(1)
  expect(result.out).toContain("@go-like/plug: npm stage publish failed.")
  expect(result.out).toContain("Staged before it: @go-like/core.")
  expect(result.out).toContain("Reject every staged 1.2.3")

  const again = await fakeNpm({
    failOn: "core",
    failMessage: "Cannot publish over previously staged version"
  })
  const duplicate = await cli(["stage", "--from", out, "--root", root], again.env)
  expect(duplicate.out).toContain("already in the staging area")
  expect(duplicate.out).toContain("Staged before it: none.")
})

test("verify checks integrity and the dist-tag of every public package", async () => {
  const root = await fixture()
  const out = await packed(root)
  const release = JSON.parse(await readFile(join(out, "release.json"), "utf8")) as {
    packages: Array<{ name: string; integrity: string }>
  }
  const published: Record<string, unknown> = {}
  const tags: Record<string, unknown> = {}
  for (const item of release.packages) {
    published[`${item.name}@1.2.3`] = { integrity: item.integrity }
    tags[item.name] = { latest: "1.2.3" }
  }
  const good = await fakeNpm({ published, tags })
  const ok = await cli(["verify", "--from", out, "--wait", "0"], good.env)
  expect(ok.code).toBe(0)
  expect(ok.out).toContain("verified 2 packages at 1.2.3 under latest")

  tags["@go-like/plug"] = { latest: "1.2.2" }
  published["@go-like/core@1.2.3"] = { integrity: "sha512-other" }
  const bad = await cli(
    ["verify", "--from", out, "--wait", "0"],
    (await fakeNpm({ published, tags })).env
  )
  expect(bad.code).toBe(1)
  expect(bad.out).toContain("@go-like/core: integrity differs")
  expect(bad.out).toContain("@go-like/plug: dist-tag latest is 1.2.2, expected 1.2.3")
})

test("verify waits for approved packages to become visible and reports registry errors", async () => {
  const root = await fixture()
  const out = await packed(root)
  const slow = await visible(out, { hideFirst: 1 })
  const waited = await cli(["verify", "--from", out, "--wait", "10", "--interval", "0.1"], slow.env)
  expect(waited.code).toBe(0)
  expect(waited.out).toContain("waiting for 2 packages: @go-like/core, @go-like/plug")
  expect(waited.out).toContain("verified 2 packages")

  const never = await visible(out, { hideFirst: 99 })
  const timeout = await cli(["verify", "--from", out, "--wait", "0"], never.env)
  expect(timeout.code).toBe(1)
  expect(timeout.out).toContain("not public yet: @go-like/core, @go-like/plug")

  const unreachable = await visible(out, { viewError: "dist.integrity" })
  const failed = await cli(["verify", "--from", out, "--wait", "5"], unreachable.env)
  expect(failed.code).toBe(1)
  expect(failed.out).toContain("npm view @go-like/core@1.2.3 dist.integrity failed")
  expect(failed.out).not.toContain("not public yet")

  const invalid = await cli(["verify", "--from", out, "--wait", "-1"], slow.env)
  expect(invalid.out).toContain("--wait must be a non-negative number")
})

test("the CLI rejects unknown commands, unknown options and missing values", async () => {
  const root = await fixture()
  const out = await packed(root)
  const fake = await fakeNpm()
  for (const args of [[], ["publish"], ["stage"], ["verify"], ["bump"], ["check", "extra"]]) {
    const result = await cli(args)
    expect([args, result.code]).toEqual([args, 1])
    expect(result.out).toContain("usage: release.ts")
  }
  const typo = await cli(["stage", "--from", out, "--root", root, "--dryrun"], fake.env)
  expect(typo.code).toBe(1)
  expect(typo.out).toContain("unknown option --dryrun")
  expect((await fake.log()).some((call) => call.includes(".tgz"))).toBe(false)
  expect((await cli(["check", "--root", root, "--tag"])).out).toContain("--tag needs a value")
  expect((await cli(["verify", "--from", out, "--wait"])).out).toContain("--wait needs a value")
  expect((await cli(["verify", "--from", out, "--wait", "--interval", "1"])).out).toContain(
    "--wait needs a value"
  )
})

test("an empty release.json is rejected", async () => {
  const dir = await temp()
  await json(join(dir, "release.json"), { version: "1.2.3", packages: [] })
  expect((await cli(["stage", "--from", dir])).out).toContain("release.json lists no packages")
})

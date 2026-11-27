import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

type Json = Record<string, unknown>

interface Pkg {
  readonly name: string
  readonly dir: string
  readonly file: string
  readonly manifest: Json
}

interface Entry {
  readonly name: string
  readonly file: string
  readonly integrity: string
}

interface Parsed {
  readonly values: ReadonlyMap<string, string>
  readonly flags: ReadonlySet<string>
  readonly positional: readonly string[]
}

const Repository = "git+https://github.com/MunMunMiao/go-like.git"
const DependencyFields = ["dependencies", "peerDependencies", "optionalDependencies"] as const
const Identifier = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)"
const Semver = new RegExp(
  `^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${Identifier}(?:\\.${Identifier})*))?$`,
  "u"
)
const NamePattern = /^@go-like\/[a-z0-9][a-z0-9-]*$/u
const FilePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*\.tgz$/u
const IntegrityPattern = /^sha512-[A-Za-z0-9+/]{86}==$/u
const ShasumPattern = /^[0-9a-f]{40}$/u
const Usage =
  "usage: release.ts check [--tag vX.Y.Z] | bump <version> | pack [--out dir] | stage --from dir [--dry-run] | verify --from dir [--wait s] [--interval s] (all accept --root dir)"
const Commands: Record<string, { values: string[]; flags: string[]; positional: number }> = {
  check: { values: ["--root", "--tag"], flags: [], positional: 0 },
  bump: { values: ["--root"], flags: [], positional: 1 },
  pack: { values: ["--root", "--out"], flags: [], positional: 0 },
  stage: { values: ["--root", "--from"], flags: ["--dry-run"], positional: 0 },
  verify: { values: ["--root", "--from", "--wait", "--interval"], flags: [], positional: 0 }
}

/** Parses one command line strictly: unknown options and missing values are errors. */
function parse(command: string, args: readonly string[]): Parsed {
  const spec = Commands[command]
  if (spec === undefined) throw new Error(Usage)
  const values = new Map<string, string>()
  const flags = new Set<string>()
  const positional: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === undefined) break
    if (!arg.startsWith("--")) {
      positional.push(arg)
    } else if (spec.flags.includes(arg)) {
      flags.add(arg)
    } else if (spec.values.includes(arg)) {
      const value = args[index + 1]
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value`)
      values.set(arg, value)
      index += 1
    } else {
      throw new Error(`unknown option ${arg}\n${Usage}`)
    }
  }
  if (positional.length !== spec.positional) throw new Error(Usage)
  return { values, flags, positional }
}

/** Narrows one parsed JSON value to an object, or an empty object. */
function record(value: unknown): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value))
}

/** Reads one JSON file as an object. */
async function readJson(path: string): Promise<Json> {
  return record(JSON.parse(await readFile(path, "utf8")))
}

/** Reads one required string field. */
function text(value: Json, key: string): string {
  const field = value[key]
  if (typeof field !== "string" || field === "")
    throw new Error(`${key} must be a non-empty string`)
  return field
}

/** Collects every string leaf of a nested JSON value. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value]
  if (typeof value !== "object" || value === null) return []
  return Object.values(value).flatMap(strings)
}

/** Lists every package under packages/. They are all published, so none may be private. */
async function loadPackages(root: string): Promise<Pkg[]> {
  const base = join(root, "packages")
  const names = (await readdir(base, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const found: Pkg[] = []
  const owners = new Map<string, string>()
  for (const directory of names) {
    const file = join(base, directory, "package.json")
    if (!existsSync(file)) continue
    const manifest = await readJson(file)
    const name = text(manifest, "name")
    const owner = owners.get(name)
    if (owner !== undefined) {
      throw new Error(`packages/${owner} and packages/${directory} both declare ${name}`)
    }
    owners.set(name, directory)
    found.push({ name, dir: join(base, directory), file, manifest })
  }
  return found
}

/**
 * Maps a version to its npm dist-tag. Prereleases never become latest.
 * npm refuses a tag that parses as a SemVer range, so x, X and v<digit> are rejected too.
 */
function distTag(version: string): string {
  const prerelease = Semver.exec(version)?.[4]
  if (prerelease === undefined) return "latest"
  const id = prerelease.split(".")[0] ?? ""
  if (!/^[A-Za-z][0-9A-Za-z-]*$/u.test(id) || id === "latest" || /^(?:[xX]$|[vV]\d)/u.test(id)) {
    throw new Error(
      `prerelease ${prerelease} needs an alphabetic first identifier that is not latest, x or v<digit>`
    )
  }
  return id
}

/** Orders two SemVer strings. A release sorts above its prereleases. */
function compare(left: string, right: string): number {
  const a = Semver.exec(left)
  const b = Semver.exec(right)
  if (a === null || b === null) return 0
  for (const index of [1, 2, 3]) {
    const difference = Number(a[index]) - Number(b[index])
    if (difference !== 0) return difference
  }
  if (a[4] === b[4]) return 0
  if (a[4] === undefined) return 1
  if (b[4] === undefined) return -1
  return a[4] < b[4] ? -1 : 1
}

/** Runs one command without a shell and captures its output. */
async function run(argv: string[], cwd = process.cwd()) {
  const child = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited
  ])
  return { code, stdout, stderr }
}

/** Reads one npm view field. A missing package or version is empty. Any other failure throws. */
async function view(spec: string, field: string): Promise<string> {
  const result = await run(["npm", "view", spec, field])
  if (result.code === 0) return result.stdout.trim()
  if (`${result.stdout}${result.stderr}`.includes("E404")) return ""
  throw new Error(`npm view ${spec} ${field} failed: ${result.stderr.trim()}`)
}

/** Throws when a release entry holds a value that must not reach a command line. */
function validate(entry: Entry): void {
  if (!NamePattern.test(entry.name)) throw new Error(`release entry name ${entry.name} is invalid`)
  if (!FilePattern.test(entry.file)) throw new Error(`release entry file ${entry.file} is invalid`)
  if (!IntegrityPattern.test(entry.integrity)) {
    throw new Error(`release entry integrity of ${entry.name} is invalid`)
  }
}

/** Reports internal dependency ranges that are not the exact release version. */
function pinProblems(
  manifest: Json,
  internal: ReadonlySet<string>,
  version: string,
  fail: (message: string) => void
): void {
  for (const field of DependencyFields) {
    for (const [dependency, range] of Object.entries(record(manifest[field]))) {
      if (internal.has(dependency) && range !== version) {
        fail(`${field}.${dependency} is ${String(range)}, expected exactly ${version}`)
      }
    }
  }
}

/** Reports problems in the generated dist manifest that npm would publish. */
async function distProblems(
  pkg: Pkg,
  internal: ReadonlySet<string>,
  version: string,
  fail: (message: string) => void
): Promise<void> {
  const path = join(pkg.dir, "dist", "package.json")
  if (!existsSync(path)) {
    fail("dist/package.json is missing; run bun run build")
    return
  }
  const dist = await readJson(path)
  if (dist.name !== pkg.name || dist.version !== version) fail("dist name or version differs")
  for (const key of ["private", "scripts"]) {
    if (dist[key] !== undefined) fail(`dist/package.json must not contain ${key}`)
  }
  if (JSON.stringify(dist.publishConfig) !== JSON.stringify({ access: "public" })) {
    fail("dist publishConfig must be exactly { access: public }")
  }
  if (record(dist.repository).url !== Repository) {
    fail(`dist repository.url must be ${Repository}`)
  }
  pinProblems(dist, internal, version, (message) => {
    fail(`dist ${message}`)
  })
  for (const field of DependencyFields) {
    for (const [dependency, range] of Object.entries(record(dist[field]))) {
      if (typeof range === "string" && range.startsWith("workspace:")) {
        fail(`dist ${field}.${dependency} still uses ${range}`)
      }
    }
  }
  for (const target of strings(dist.exports)) {
    if (target.startsWith("./src/")) fail(`dist exports target ${target}, which is not built`)
  }
}

/** Validates lockstep versions, publish manifests and, with a tag, the tag and changelog. */
async function check(root: string, tag: string | undefined): Promise<string[]> {
  const problems: string[] = []
  const version = text(await readJson(join(root, "package.json")), "version")
  if (!Semver.test(version)) problems.push(`root version ${version} is not SemVer`)
  else {
    try {
      distTag(version)
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error))
    }
  }
  const packages = await loadPackages(root)
  if (packages.length === 0) problems.push("no packages found")
  const internal = new Set(packages.map((pkg) => pkg.name))
  for (const pkg of packages) {
    const fail = (message: string): void => {
      problems.push(`${pkg.name}: ${message}`)
    }
    if (!NamePattern.test(pkg.name)) fail("name must match @go-like/<lowercase-name>")
    if (pkg.manifest.private === true) {
      fail("packages/ holds only published packages; move private ones elsewhere")
    }
    if (pkg.manifest.version !== version) {
      fail(`version ${String(pkg.manifest.version)} differs from root ${version}`)
    }
    const guard = record(pkg.manifest.scripts).prepublishOnly
    if (typeof guard !== "string" || guard === "") {
      fail("scripts.prepublishOnly must block direct publish")
    } else if ((await run(["sh", "-c", guard], pkg.dir)).code === 0) {
      fail("scripts.prepublishOnly must exit non-zero")
    }
    const config = record(pkg.manifest.publishConfig)
    if (config.directory !== undefined) fail("publishConfig.directory is ignored by npm; remove it")
    if (config.access !== "public") fail("publishConfig.access must be public")
    pinProblems(pkg.manifest, internal, version, fail)
    await distProblems(pkg, internal, version, fail)
  }
  if (tag !== undefined) {
    if (tag !== `v${version}`) problems.push(`tag ${tag} must equal v${version}`)
    const changelog = await readFile(join(root, "CHANGELOG.md"), "utf8").catch(() => "")
    const heading = new RegExp(
      `^## \\[${version.replaceAll(".", "\\.")}\\] - \\d{4}-\\d{2}-\\d{2}$`,
      "mu"
    )
    if (!heading.test(changelog)) {
      problems.push(`CHANGELOG.md needs a "## [${version}] - YYYY-MM-DD" section`)
    }
  }
  return problems
}

/** Sets every package, the root and every internal exact pin to one version. */
async function bump(root: string, next: string): Promise<void> {
  if (!Semver.test(next)) throw new Error(`${next} is not SemVer`)
  distTag(next)
  const rootFile = join(root, "package.json")
  const old = text(await readJson(rootFile), "version")
  if (old === next) throw new Error(`already at ${next}`)
  const packages = await loadPackages(root)
  const internal = packages.map((pkg) => pkg.name)
  const updates: Array<readonly [string, string]> = []
  for (const file of [rootFile, ...packages.map((pkg) => pkg.file)]) {
    let source = (await readFile(file, "utf8")).replace(
      `"version": "${old}"`,
      `"version": "${next}"`
    )
    for (const name of internal) {
      source = source.replaceAll(`"${name}": "${old}"`, `"${name}": "${next}"`)
    }
    const manifest = record(JSON.parse(source))
    if (manifest.version !== next) throw new Error(`${file}: version was not updated`)
    pinProblems(manifest, new Set(internal), next, (message) => {
      throw new Error(`${file}: ${message}`)
    })
    updates.push([file, source])
  }
  for (const [file, source] of updates) await writeFile(file, source)
  console.log(`bumped ${updates.length} manifests from ${old} to ${next}`)
}

/** Packs every dist directory once and records the exact bytes in release.json. */
async function pack(root: string, out: string | undefined): Promise<void> {
  const problems = await check(root, undefined)
  if (problems.length > 0) throw new Error(problems.join("\n"))
  const version = text(await readJson(join(root, "package.json")), "version")
  const target = resolve(out ?? join(root, ".artifacts", "release", version))
  await mkdir(target, { recursive: true })
  const packages: Array<
    Entry & { readonly shasum: string; readonly size: unknown; readonly fileCount: number }
  > = []
  for (const pkg of await loadPackages(root)) {
    const result = await run(
      ["npm", "pack", "--json", "--ignore-scripts", "--pack-destination", target],
      join(pkg.dir, "dist")
    )
    if (result.code !== 0) throw new Error(`${pkg.name}: npm pack failed\n${result.stderr}`)
    const parsed: unknown = JSON.parse(result.stdout)
    const entry = record(Array.isArray(parsed) ? parsed[0] : undefined)
    const files = (Array.isArray(entry.files) ? entry.files : []).map((file) =>
      String(record(file).path)
    )
    for (const required of ["package.json", "LICENSE", "README.md"]) {
      if (!files.includes(required)) throw new Error(`${pkg.name}: tarball lacks ${required}`)
    }
    const leaked = files.filter(
      (file) =>
        (file.endsWith(".ts") && !file.endsWith(".d.ts")) ||
        file.endsWith(".map") ||
        /^(src|test)\//u.test(file)
    )
    if (leaked.length > 0) throw new Error(`${pkg.name}: tarball leaks ${leaked.join(", ")}`)
    const item = {
      name: pkg.name,
      file: text(entry, "filename"),
      integrity: text(entry, "integrity"),
      shasum: text(entry, "shasum"),
      size: entry.size,
      fileCount: files.length
    }
    validate(item)
    if (!ShasumPattern.test(item.shasum)) throw new Error(`${pkg.name}: npm returned a bad shasum`)
    packages.push(item)
  }
  const commit = process.env.GITHUB_SHA ?? null
  await writeFile(
    join(target, "release.json"),
    `${JSON.stringify({ version, commit, packages }, null, 2)}\n`
  )
  const rows = packages.map(
    (item) => `| ${item.name} | ${item.fileCount} | ${item.shasum} | ${item.integrity} |`
  )
  const table = [
    "| package | files | shasum | integrity |",
    "| --- | --- | --- | --- |",
    ...rows
  ].join("\n")
  console.log(`packed ${packages.length} packages at ${version} into ${target}\n${table}`)
  const summary = process.env.GITHUB_STEP_SUMMARY
  if (summary !== undefined) await appendFile(summary, `## Release ${version}\n\n${table}\n`)
}

/** Reads release.json. Every field that reaches a command line is allowlisted first. */
async function readRelease(
  from: string
): Promise<{ version: string; commit: unknown; entries: Entry[] }> {
  const release = await readJson(join(from, "release.json"))
  const version = text(release, "version")
  if (!Semver.test(version)) throw new Error(`release.json version ${version} is not SemVer`)
  const entries = (Array.isArray(release.packages) ? release.packages : [])
    .map(record)
    .map((item) => ({
      name: text(item, "name"),
      file: text(item, "file"),
      integrity: text(item, "integrity")
    }))
  if (entries.length === 0) throw new Error("release.json lists no packages")
  for (const entry of entries) validate(entry)
  const rank = (entry: Entry): number => (entry.name === "@go-like/core" ? 0 : 1)
  entries.sort(
    (left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name, "en-US")
  )
  return { version, commit: release.commit, entries }
}

/** Verifies the packed bytes, then stages every package. Nothing becomes public without approval. */
async function stage(root: string, from: string, dryRun: boolean): Promise<void> {
  const { version, commit, entries } = await readRelease(from)
  const sha = process.env.GITHUB_SHA
  if (typeof commit === "string" && sha !== undefined && commit !== sha) {
    throw new Error(`release.json was packed at ${commit}, but this run is ${sha}`)
  }
  const rootVersion = text(await readJson(join(root, "package.json")), "version")
  if (version !== rootVersion) {
    throw new Error(`release.json is for ${version}, but the checkout is ${rootVersion}`)
  }
  const expected = (await loadPackages(root)).map((pkg) => pkg.name).sort()
  const listed = entries.map((entry) => entry.name).sort()
  if (JSON.stringify(expected) !== JSON.stringify(listed)) {
    throw new Error("release.json lists different packages than the checkout")
  }
  for (const entry of entries) {
    const bytes = await readFile(join(from, entry.file))
    const digest = createHash("sha512").update(bytes).digest("base64")
    if (`sha512-${digest}` !== entry.integrity) {
      throw new Error(`${entry.name}: tarball changed since pack`)
    }
  }
  const tag = distTag(version)
  const probe = await run(["npm", "stage", "publish", "--help"])
  if (probe.code !== 0) {
    throw new Error("this npm cannot stage packages; use an npm that has `npm stage publish`")
  }
  for (const entry of entries) {
    if ((await view(`${entry.name}@${version}`, "version")) !== "") {
      throw new Error(`${entry.name}@${version} is already public`)
    }
    if (tag === "latest") {
      const latest = await view(entry.name, "dist-tags.latest")
      if (latest !== "" && compare(latest, version) > 0) {
        throw new Error(`${entry.name}: latest is ${latest}, which is newer than ${version}`)
      }
    }
  }
  const staged: string[] = []
  for (const entry of entries) {
    const result = await run([
      "npm",
      "stage",
      "publish",
      join(from, entry.file),
      "--tag",
      tag,
      "--access",
      "public",
      ...(dryRun ? ["--dry-run"] : [])
    ])
    process.stdout.write(result.stdout)
    process.stderr.write(result.stderr)
    if (result.code !== 0) {
      const hint = result.stderr.includes("previously staged")
        ? " It is already in the staging area; review it there instead of staging again."
        : ""
      throw new Error(
        `${entry.name}: npm stage publish failed.${hint} Staged before it: ${staged.join(", ") || "none"}. ` +
          `Reject every staged ${version} unless you have reviewed the complete set.`
      )
    }
    staged.push(entry.name)
    console.log(`${dryRun ? "checked" : "staged"} ${entry.name}@${version}`)
  }
  console.log(
    `${dryRun ? "checked" : "staged"} ${staged.length} packages at ${version} with tag ${tag}. ` +
      "Approve @go-like/core first, wait until npm view shows it, then approve the rest."
  )
}

/** Waits for every package to be public with the packed integrity and the expected dist-tag. */
async function verify(from: string, waitSeconds: number, intervalSeconds: number): Promise<void> {
  const { version, entries } = await readRelease(from)
  const tag = distTag(version)
  const deadline = performance.now() + waitSeconds * 1000
  while (true) {
    const pending: string[] = []
    const wrong: string[] = []
    for (const entry of entries) {
      const integrity = await view(`${entry.name}@${version}`, "dist.integrity")
      const pointer = await view(entry.name, `dist-tags.${tag}`)
      if (integrity === "" || pointer === "") pending.push(entry.name)
      else if (integrity !== entry.integrity) wrong.push(`${entry.name}: integrity differs`)
      else if (pointer !== version) {
        wrong.push(`${entry.name}: dist-tag ${tag} is ${pointer}, expected ${version}`)
      }
    }
    if (wrong.length > 0) throw new Error(wrong.join("\n"))
    if (pending.length === 0) break
    if (performance.now() >= deadline) throw new Error(`not public yet: ${pending.join(", ")}`)
    console.log(`waiting for ${pending.length} packages: ${pending.join(", ")}`)
    await Bun.sleep(intervalSeconds * 1000)
  }
  console.log(`verified ${entries.length} packages at ${version} under ${tag}`)
}

/** Reads one non-negative number option. */
function seconds(args: Parsed, name: string, fallback: string): number {
  const value = Number(args.values.get(name) ?? fallback)
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number`)
  return value
}

try {
  const [command = "", ...rest] = process.argv.slice(2)
  const args = parse(command, rest)
  const root = resolve(args.values.get("--root") ?? process.cwd())
  const from = args.values.get("--from")
  if (command === "check") {
    const problems = await check(root, args.values.get("--tag"))
    if (problems.length > 0) throw new Error(problems.join("\n"))
    console.log(`release check passed for ${(await loadPackages(root)).length} packages`)
  } else if (command === "bump") {
    await bump(root, args.positional[0] ?? "")
  } else if (command === "pack") {
    await pack(root, args.values.get("--out"))
  } else if (from === undefined) {
    throw new Error(Usage)
  } else if (command === "stage") {
    await stage(root, resolve(from), args.flags.has("--dry-run"))
  } else {
    await verify(resolve(from), seconds(args, "--wait", "600"), seconds(args, "--interval", "10"))
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}

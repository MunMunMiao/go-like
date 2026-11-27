import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")

/** Reads the exact ignore pattern from one core script, so the test runs what the lane runs. */
async function ignorePattern(script: string): Promise<string> {
  const manifest: { scripts?: Record<string, string> } = await Bun.file(
    join(root, "packages/core/package.json")
  ).json()
  const command = manifest.scripts?.[script] ?? ""
  const match = /--path-ignore-patterns=(?:'([^']*)'|"([^"]*)"|(\S+))/u.exec(command)
  const pattern = match?.[1] ?? match?.[2] ?? match?.[3]
  if (pattern === undefined) throw new Error(`core ${script} has no --path-ignore-patterns`)
  return pattern
}

// Bun 1.4.4 silently ignored the earlier spelling `/e2e/`, which ran three E2E files in the unit lane.
for (const script of ["test:unit", "test:unit:coverage"]) {
  test(`core ${script} ignores the test/e2e directory and keeps the other tests`, async () => {
    const pattern = await ignorePattern(script)
    const directory = await mkdtemp(join(tmpdir(), "go-like-core-lane-"))
    try {
      await mkdir(join(directory, "test/e2e"), { recursive: true })
      await writeFile(
        join(directory, "test/unit.test.ts"),
        'import { test } from "bun:test"\ntest("unit lane runs this", () => {})\n'
      )
      await writeFile(
        join(directory, "test/e2e/runtime.test.ts"),
        'import { expect, test } from "bun:test"\ntest("e2e file reached the unit lane", () => {\n  expect(true).toBe(false)\n})\n'
      )
      const child = Bun.spawn(
        [
          process.execPath,
          "test",
          "--isolate",
          "--no-orphans",
          `--path-ignore-patterns=${pattern}`,
          "test"
        ],
        { cwd: directory, stdout: "pipe", stderr: "pipe" }
      )
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited
      ])
      const output = `${stdout}\n${stderr}`
      expect(code, output).toBe(0)
      expect(output).toContain("Ran 1 test across 1 file")
      expect(output).not.toContain("e2e file reached the unit lane")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
}

import { expect, test } from "bun:test"
import { getEventListeners } from "node:events"

import {
  dockerInventoryCommands,
  dockerRemovalCommands,
  newDockerOwner,
  runCommand
} from "../e2e/suites"

test("Docker ownership uses one exact label instead of go-like name prefixes", () => {
  const owner = newDockerOwner("registry-consul-docker")
  const commands = dockerInventoryCommands(owner)

  expect(owner).toStartWith("registry-consul-docker-")
  expect(commands).toEqual([
    [
      "docker",
      "ps",
      "--all",
      "--filter",
      `label=io.go-like.e2e.owner=${owner}`,
      "--format",
      "{{.Names}}"
    ],
    [
      "docker",
      "network",
      "ls",
      "--filter",
      `label=io.go-like.e2e.owner=${owner}`,
      "--format",
      "{{.Name}}"
    ],
    [
      "docker",
      "volume",
      "ls",
      "--filter",
      `label=io.go-like.e2e.owner=${owner}`,
      "--format",
      "{{.Name}}"
    ]
  ])
  expect(JSON.stringify(commands)).not.toContain("go-like-")
})

test("newDockerOwner returns a different valid owner for each invocation of the same suite", () => {
  const suite = "registry-consul-docker"
  const first = newDockerOwner(suite)
  const second = newDockerOwner(suite)
  const ownerPattern = /^[a-z0-9][a-z0-9_.-]{0,127}$/
  const invocationSuffix = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  const prefix = `${suite}-`

  expect(first).not.toBe(second)
  expect(first).toMatch(ownerPattern)
  expect(second).toMatch(ownerPattern)
  expect(first).toStartWith(prefix)
  expect(second).toStartWith(prefix)
  expect(first).not.toBe(prefix)
  expect(second).not.toBe(prefix)
  expect(first).not.toBe(`${prefix}fixed`)
  expect(second).not.toBe(`${prefix}fixed`)
  expect(first.slice(prefix.length)).toMatch(invocationSuffix)
  expect(second.slice(prefix.length)).toMatch(invocationSuffix)
})

test("Docker ownership fails closed for missing or unsafe owner values", () => {
  expect(() => dockerInventoryCommands("")).toThrow("invalid GO_LIKE_E2E_OWNER")
  expect(() => dockerInventoryCommands("foreign owner")).toThrow("invalid GO_LIKE_E2E_OWNER")
  expect(() => dockerInventoryCommands("--filter=all")).toThrow("invalid GO_LIKE_E2E_OWNER")
})

test("Docker cleanup commands remove containers before dependent resources", () => {
  expect(
    dockerRemovalCommands({
      containers: new Set(["owned-container"]),
      networks: new Set(["owned-network"]),
      volumes: new Set(["owned-volume"])
    })
  ).toEqual([
    ["docker", "rm", "--force", "--volumes", "owned-container"],
    ["docker", "network", "rm", "owned-network"],
    ["docker", "volume", "rm", "owned-volume"]
  ])
})

test("runCommand preserves a pre-aborted reason before spawning an executable", async () => {
  const controller = new AbortController()
  const reason = Object.freeze({ code: "PRE_ABORT" })
  controller.abort(reason)
  let failure: unknown = null
  try {
    await runCommand(import.meta.dir, {
      cwd: ".",
      command: ["go-like-command-that-does-not-exist"],
      timeoutMs: 2_000,
      signal: controller.signal
    })
  } catch (error) {
    failure = error
  }
  expect(failure).toBe(reason)
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
})

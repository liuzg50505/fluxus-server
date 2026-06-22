import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { FLUXUS_REGISTRY_SCHEMA_VERSION } from "@fluxus/protocol"

import { createFluxusRegistryManager } from "./fluxus_registry_manager"

function createTempRegistryDirectory(content: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fluxus-registry-manager-"))
  const registryPath = path.join(dir, "registry.json")
  fs.writeFileSync(registryPath, JSON.stringify(content, null, 2), "utf-8")
  return dir
}

test("loads registry entries from the new grouped format", () => {
  const registryPath = createTempRegistryDirectory({
    schemaVersion: FLUXUS_REGISTRY_SCHEMA_VERSION,
    fluxusExec: {
      fn_exec: {
        code: "return 1",
        capturedVars: [],
        capturedFunctionRefs: {},
        capturedConstantRefs: {},
        params: [],
        kind: "exec",
        sourceFile: "src/exec.ts",
      },
    },
    fluxusTask: {},
    fluxusFunc: {
      fn_func: {
        code: "return await helper()",
        capturedVars: [],
        capturedFunctionRefs: {
          helper: "fn_helper",
        },
        capturedConstantRefs: {},
        params: ["name"],
        kind: "func",
        sourceFile: "src/func.ts",
      },
    },
    fluxusConstants: {
      "const:src/exec.ts:SERVER_COUNT": {
        constantKey: "const:src/exec.ts:SERVER_COUNT",
        constantVersion: "cver_123",
        value: 7,
        sourceFile: "src/exec.ts",
        declaredName: "SERVER_COUNT",
        kind: "const",
      }
    }
  })

  const manager = createFluxusRegistryManager(registryPath)

  assert.equal(manager.getExec("fn_exec")?.kind, "exec")
  assert.equal(manager.getExec("fn_func")?.kind, "func")
  assert.equal(manager.getConstant("const:src/exec.ts:SERVER_COUNT")?.value, 7)
  assert.deepEqual(Object.keys(manager.getExecs()).sort(), ["fn_exec", "fn_func"])
})

test("injects registry constants into server execution", async () => {
  const registryPath = createTempRegistryDirectory({
    schemaVersion: FLUXUS_REGISTRY_SCHEMA_VERSION,
    fluxusExec: {
      fn_exec: {
        code: "return SERVER_COUNT + 1",
        capturedVars: [],
        capturedFunctionRefs: {},
        capturedConstantRefs: {
          SERVER_COUNT: "const:src/exec.ts:SERVER_COUNT",
        },
        params: [],
        kind: "exec",
        sourceFile: "src/exec.ts",
      },
    },
    fluxusTask: {},
    fluxusFunc: {},
    fluxusConstants: {
      "const:src/exec.ts:SERVER_COUNT": {
        constantKey: "const:src/exec.ts:SERVER_COUNT",
        constantVersion: "cver_123",
        value: 41,
        sourceFile: "src/exec.ts",
        declaredName: "SERVER_COUNT",
        kind: "const",
      }
    }
  })

  const manager = createFluxusRegistryManager(registryPath)
  const result = await manager.execute("fn_exec", {}, {})

  assert.equal(result, 42)
})

test("uses configured vm timeout for registry execution", async () => {
  const registryPath = createTempRegistryDirectory({
    schemaVersion: FLUXUS_REGISTRY_SCHEMA_VERSION,
    fluxusExec: {
      fn_exec: {
        code: "while (true) {}",
        capturedVars: [],
        capturedFunctionRefs: {},
        capturedConstantRefs: {},
        params: [],
        kind: "exec",
        sourceFile: "src/exec.ts",
      },
    },
    fluxusTask: {},
    fluxusFunc: {},
    fluxusConstants: {}
  })

  const manager = createFluxusRegistryManager(registryPath, {
    vmTimeoutMs: 1,
  })

  await assert.rejects(
    () => manager.execute("fn_exec", {}, {}),
    /Script execution timed out/
  )
})

test("rejects legacy flat registry files", () => {
  const registryPath = createTempRegistryDirectory({
    fn_exec: {
      code: "return 1",
      capturedVars: [],
      capturedFunctionRefs: {},
      capturedConstantRefs: {},
      params: [],
      kind: "exec",
      sourceFile: "src/exec.ts",
    },
  })

  assert.throws(
    () => createFluxusRegistryManager(registryPath),
    /Invalid Fluxus registry file/
  )
})

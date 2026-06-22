import * as fs from "node:fs"
import * as path from "node:path"
import vm from "node:vm"
import * as ts from "typescript"
import {
  parseFluxusRegistryFile,
  type FluxusConstantRegistryEntry,
  type FluxusRegistryEntry,
  type FluxusRegistrySnapshot,
} from "@fluxus/protocol"
import { isDevMode } from "../../utils/runtime_mode"

const DEFAULT_VM_TIMEOUT_MS = 10000
const DEFAULT_REGISTRY_WATCH_DEBOUNCE_MS = 1000
const DEFAULT_REGISTRY_POLL_INTERVAL_MS = 1000

interface RegistryFileState {
  mtimeMs: number
  size: number
}

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function createEmptySnapshot(): FluxusRegistrySnapshot {
  return {
    functions: {},
    constants: {},
  }
}

function normalizeFluxusRegistry(raw: unknown): FluxusRegistrySnapshot {
  const registry = parseFluxusRegistryFile(raw)
  return {
    functions: {
      ...registry.fluxusExec,
      ...registry.fluxusTask,
      ...registry.fluxusFunc,
    },
    constants: registry.fluxusConstants,
  }
}

function loadFluxusRegistryFile(registryPath: string): FluxusRegistrySnapshot {
  if (!fs.existsSync(registryPath)) {
    return createEmptySnapshot()
  }

  const content = fs.readFileSync(registryPath, "utf-8")
  return normalizeFluxusRegistry(JSON.parse(content))
}

function buildParamBinding(params: string[]): string {
  if (params.length === 0) {
    return ""
  }

  return `const [${params.join(", ")}] = __args;`
}

function compileRegisteredFunction(entry: FluxusRegistryEntry): vm.Script {
  const paramBinding = buildParamBinding(entry.params)
  const wrappedCode = `
(async function() {
  async function __fluxusRegisteredFunction__(ctx, __args) {
    ${paramBinding}
    ${entry.code}
  }
  return await __fluxusRegisteredFunction__(ctx, __args);
})()
`

  const transpiled = ts.transpileModule(wrappedCode, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2019,
      esModuleInterop: true,
      removeComments: true,
    },
  }).outputText

  return new vm.Script(transpiled, {
    filename: "fluxus_exec.ts",
  })
}

async function executeRegisteredFunction(
  entry: FluxusRegistryEntry,
  capturedVars: Record<string, any>,
  context: any,
  args: any[],
  callFunction: (functionId: string, args: any[]) => Promise<any>,
  vmTimeoutMs: number,
  functionId?: string,
  compilationCache?: Record<string, vm.Script>
): Promise<any> {
  let script: vm.Script

  if (functionId && compilationCache && compilationCache[functionId]) {
    script = compilationCache[functionId]
  } else {
    script = compileRegisteredFunction(entry)
    if (functionId && compilationCache) {
      compilationCache[functionId] = script
    }
  }

  const sandboxContext: Record<string, any> = {
    ...capturedVars,
    ctx: context,
    __args: args,
    __fluxusCallFunc__: callFunction,
    console,
    Promise,
    JSON,
    fetch,
  }

  for (const [localName, targetFunctionId] of Object.entries(entry.capturedFunctionRefs)) {
    sandboxContext[localName] = (...functionArgs: any[]) => callFunction(targetFunctionId, functionArgs)
  }

  for (const [localName, constantKey] of Object.entries(entry.capturedConstantRefs)) {
    sandboxContext[localName] = resolveConstantValue(context, constantKey)
  }

  const vmContext = vm.createContext(sandboxContext)
  const result = script.runInContext(vmContext, {
    timeout: vmTimeoutMs,
    displayErrors: true,
  })

  if (result instanceof Promise) {
    return await result
  }

  return result
}

function resolveConstantValue(context: any, constantKey: string): unknown {
  const constants = context?.__fluxusConstants
  if (isRecord(constants) && constantKey in constants) {
    return constants[constantKey]?.value
  }

  return undefined
}

export interface FluxusRegistryManagerOptions {
  loggerPrefix?: string
  vmTimeoutMs?: number
  watchDebounceMs?: number
}

function isJsonRegistryFile(fileName: string): boolean {
  return path.extname(fileName).toLowerCase() === ".json"
}

function mergeRegistrySnapshot<T>(
  target: Record<string, T>,
  source: Record<string, T>
): number {
  let duplicateCount = 0

  for (const [functionId, entry] of Object.entries(source)) {
    if (functionId in target) {
      duplicateCount += 1
      continue
    }

    target[functionId] = entry
  }

  return duplicateCount
}

function loadFluxusRegistryDirectory(registryDir: string): FluxusRegistrySnapshot {
  if (!fs.existsSync(registryDir)) {
    return createEmptySnapshot()
  }

  const stat = fs.statSync(registryDir)
  if (!stat.isDirectory()) {
    console.warn(`[fluxusRegistry] Registry path is not a directory: ${registryDir}`)
    return createEmptySnapshot()
  }

  const result = createEmptySnapshot()
  let duplicateCount = 0
  const entries = fs.readdirSync(registryDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isJsonRegistryFile(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name))

  for (const entry of entries) {
    const filePath = path.join(registryDir, entry.name)
    const snapshot = loadFluxusRegistryFile(filePath)
    duplicateCount += mergeRegistrySnapshot(result.functions, snapshot.functions)
    duplicateCount += mergeRegistrySnapshot(result.constants, snapshot.constants)
  }

  if (duplicateCount > 0) {
    console.warn(`[fluxusRegistry] Skipped ${duplicateCount} duplicate registry entr${duplicateCount === 1 ? "y" : "ies"} while loading ${registryDir}`)
  }

  return result
}

export class FluxusRegistryManager {
  private readonly currentRegistryPath: string
  private snapshot: FluxusRegistrySnapshot = createEmptySnapshot()
  private compilationCache: Record<string, vm.Script> = {}
  private registryPollTimer: ReturnType<typeof setInterval> | null = null
  private registryReloadTimer: ReturnType<typeof setTimeout> | null = null
  private registryReloadInProgress = false
  private registryReloadPending = false
  private pendingReloadReasons = new Set<string>()
  private lastRegistryState = new Map<string, RegistryFileState>()

  constructor(
    registryPath: string,
    private readonly options: FluxusRegistryManagerOptions = {}
  ) {
    this.currentRegistryPath = registryPath
    this.reload()
    this.startWatching()
  }

  private get logPrefix(): string {
    return this.options.loggerPrefix || "fluxusRegistry"
  }

  private get vmTimeoutMs(): number {
    return normalizeVmTimeoutMs(this.options.vmTimeoutMs)
  }

  private get watchDebounceMs(): number {
    return normalizeWatchDebounceMs(this.options.watchDebounceMs)
  }

  private log(message: string): void {
    console.log(`[${this.logPrefix}] ${message}`)
  }

  private warn(message: string): void {
    console.warn(`[${this.logPrefix}] ${message}`)
  }

  private error(message: string, err?: unknown): void {
    if (err !== undefined) {
      console.error(`[${this.logPrefix}] ${message}`, err)
      return
    }

    console.error(`[${this.logPrefix}] ${message}`)
  }

  private startWatching(): void {
    if (!isDevMode()) {
      return
    }

    if (this.registryPollTimer) {
      return
    }

    if (!fs.existsSync(this.currentRegistryPath)) {
      this.warn(`Registry watch path not found: ${this.currentRegistryPath}`)
      return
    }

    const stat = fs.statSync(this.currentRegistryPath)
    if (!stat.isDirectory()) {
      this.warn(`Registry watch path is not a directory: ${this.currentRegistryPath}`)
      return
    }

    this.lastRegistryState = this.readRegistryDirectoryState()
    this.registryPollTimer = setInterval(() => {
      this.inspectRegistryDirectoryChanges()
    }, DEFAULT_REGISTRY_POLL_INTERVAL_MS)
    this.log(`Watching registry directory for changes: ${this.currentRegistryPath}`)
  }

  private inspectRegistryDirectoryChanges(): void {
    const nextState = this.readRegistryDirectoryState()
    const changedFiles = this.diffRegistryDirectoryState(this.lastRegistryState, nextState)
    this.lastRegistryState = nextState

    if (changedFiles.length === 0) {
      return
    }

    for (const changedFile of changedFiles) {
      this.log(`Detected registry file change: ${changedFile}`)
      this.scheduleReload(changedFile)
    }
  }

  private readRegistryDirectoryState(): Map<string, RegistryFileState> {
    const state = new Map<string, RegistryFileState>()

    if (!fs.existsSync(this.currentRegistryPath)) {
      return state
    }

    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(this.currentRegistryPath, { withFileTypes: true })
    } catch (err) {
      this.error(`Failed to read registry directory: ${this.currentRegistryPath}`, err)
      return state
    }

    for (const entry of entries) {
      if (!entry.isFile() || !isJsonRegistryFile(entry.name)) {
        continue
      }

      const filePath = path.join(this.currentRegistryPath, entry.name)
      try {
        const stat = fs.statSync(filePath)
        state.set(entry.name, {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
        })
      } catch (err) {
        this.error(`Failed to stat registry file: ${filePath}`, err)
      }
    }

    return state
  }

  private diffRegistryDirectoryState(
    prevState: Map<string, RegistryFileState>,
    nextState: Map<string, RegistryFileState>
  ): string[] {
    const changedFiles = new Set<string>()

    for (const [fileName, nextMeta] of nextState.entries()) {
      const prevMeta = prevState.get(fileName)
      if (!prevMeta) {
        changedFiles.add(fileName)
        continue
      }

      if (prevMeta.mtimeMs !== nextMeta.mtimeMs || prevMeta.size !== nextMeta.size) {
        changedFiles.add(fileName)
      }
    }

    for (const fileName of prevState.keys()) {
      if (!nextState.has(fileName)) {
        changedFiles.add(fileName)
      }
    }

    return Array.from(changedFiles).sort((left, right) => left.localeCompare(right))
  }

  private scheduleReload(reason: string): void {
    this.pendingReloadReasons.add(reason)

    if (this.registryReloadTimer) {
      clearTimeout(this.registryReloadTimer)
    }

    this.log(`Scheduled registry reload in ${this.watchDebounceMs}ms`)

    this.registryReloadTimer = setTimeout(() => {
      this.registryReloadTimer = null
      void this.reloadDebounced()
    }, this.watchDebounceMs)
  }

  private async reloadDebounced(): Promise<void> {
    if (this.registryReloadInProgress) {
      this.registryReloadPending = true
      this.log("Registry reload already in progress; queued one more pass")
      return
    }

    this.registryReloadInProgress = true
    try {
      do {
        const reasons = Array.from(this.pendingReloadReasons)
        this.pendingReloadReasons.clear()
        this.registryReloadPending = false
        this.log(`Reloading registry from disk due to changes in: ${reasons.join(", ") || "(unknown file)"}`)
        this.reload()
      } while (this.registryReloadPending)
    } finally {
      this.registryReloadInProgress = false
    }
  }

  private compileSnapshot(snapshot: FluxusRegistrySnapshot): Record<string, vm.Script> {
    const cache: Record<string, vm.Script> = {}
    let compiledCount = 0
    let errorCount = 0

    for (const [functionId, entry] of Object.entries(snapshot.functions)) {
      try {
        cache[functionId] = compileRegisteredFunction(entry)
        compiledCount += 1
      } catch (err) {
        this.error(`Failed to compile registry entry ${functionId}:`, err)
        errorCount += 1
      }
    }

    this.log(`Precompiled ${compiledCount} registry entries (${errorCount} errors)`)
    return cache
  }

  private setSnapshot(snapshot: FluxusRegistrySnapshot): void {
    this.snapshot = snapshot
    this.compilationCache = this.compileSnapshot(snapshot)
  }

  private loadFromDisk(): FluxusRegistrySnapshot {
    if (!fs.existsSync(this.currentRegistryPath)) {
      this.warn(`Registry path not found: ${this.currentRegistryPath}`)
      return createEmptySnapshot()
    }

    const stat = fs.statSync(this.currentRegistryPath)

    if (stat.isDirectory()) {
      const snapshot = loadFluxusRegistryDirectory(this.currentRegistryPath)
      this.log(`Loaded ${Object.keys(snapshot.functions).length} registry entries from directory: ${this.currentRegistryPath}`)
      return snapshot
    }

    this.warn(`Registry path is not a directory: ${this.currentRegistryPath}`)
    return createEmptySnapshot()
  }

  reload(): FluxusRegistrySnapshot {
    const snapshot = this.loadFromDisk()
    this.setSnapshot(snapshot)
    this.log(`Loaded ${Object.keys(snapshot.functions).length} registry entries from registry`)
    return this.snapshot
  }

  getExecs(): Record<string, FluxusRegistryEntry> {
    return this.getEntries()
  }

  getExec(functionId: string): FluxusRegistryEntry | null {
    return this.getEntry(functionId)
  }

  getConstant(constantKey: string): FluxusConstantRegistryEntry | null {
    return this.snapshot.constants[constantKey] ?? null
  }

  getConstantValue(constantKey: string): unknown {
    return this.getConstant(constantKey)?.value
  }

  getConstants(): Record<string, FluxusConstantRegistryEntry> {
    return this.snapshot.constants
  }

  async execute<T = any>(
    functionId: string,
    capturedVars: Record<string, any>,
    context: any,
    args: any[] = [],
    depth = 0
  ): Promise<T> {
    if (depth > 50) {
      throw new Error("Maximum fluxus function call depth exceeded.")
    }

    const funcDef = this.getExec(functionId)
    if (!funcDef) {
      throw new Error(`Function '${functionId}' is not registered.`)
    }

    return await executeRegisteredFunction(
      funcDef,
      capturedVars,
      {
        ...context,
        __fluxusConstants: this.snapshot.constants,
      },
      args,
      async (targetFunctionId, targetArgs) => {
        return await this.execute(targetFunctionId, {}, context, targetArgs, depth + 1)
      },
      this.vmTimeoutMs,
      functionId,
      this.compilationCache
    ) as T
  }

  private getEntries(): Record<string, FluxusRegistryEntry> {
    return this.snapshot.functions
  }

  private getEntry(functionId: string): FluxusRegistryEntry | null {
    return this.snapshot.functions[functionId] ?? null
  }

  close(): void {
    if (this.registryReloadTimer) {
      clearTimeout(this.registryReloadTimer)
      this.registryReloadTimer = null
    }

    if (this.registryPollTimer) {
      clearInterval(this.registryPollTimer)
      this.registryPollTimer = null
    }
  }
}

export function createFluxusRegistryManager(
  registryPath: string,
  options: FluxusRegistryManagerOptions = {}
): FluxusRegistryManager {
  return new FluxusRegistryManager(registryPath, options)
}

function normalizeVmTimeoutMs(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_VM_TIMEOUT_MS
  }

  if (!Number.isFinite(value) || value <= 0) {
    return DEFAULT_VM_TIMEOUT_MS
  }

  return Math.floor(value)
}

function normalizeWatchDebounceMs(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_REGISTRY_WATCH_DEBOUNCE_MS
  }

  if (!Number.isFinite(value) || value < 0) {
    return DEFAULT_REGISTRY_WATCH_DEBOUNCE_MS
  }

  return Math.floor(value)
}

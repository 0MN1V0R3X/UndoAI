import fs from 'node:fs'
import path from 'node:path'
import { resolveSafeWorkspacePath } from './security.ts'

export interface BlastDependencyEdge {
  from: string
  to: string
  relation: string
}

export interface BlastNodeInsight {
  file: string
  tier: 'origin' | 'direct' | 'transitive'
  role: string
  whyItMatters: string
  suggestedChecks: string[]
}

export interface BlastRadiusResult {
  source: 'graphify' | 'static-fallback'
  targetFile: string
  directDependents: string[]
  transitiveDependents: string[]
  affectedFiles: string[]
  severity: 'low' | 'medium' | 'high'
  summary: string
  edges: BlastDependencyEdge[]
  nodeInsights: BlastNodeInsight[]
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
  'out',
  '__pycache__',
  'venv'
])

const SCANNABLE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css'])

function normalizeRelPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
}

interface GraphifyNode {
  id?: string
  path?: string
  file?: string
  label?: string
}

interface GraphifyEdge {
  source?: string
  target?: string
  from?: string
  to?: string
  type?: string
  relation?: string
}

interface GraphifyPayload {
  nodes?: GraphifyNode[]
  edges?: GraphifyEdge[]
  links?: GraphifyEdge[]
}

function tryLoadGraphify(projectRoot: string, normalizedTarget: string): BlastRadiusResult | null {
  const graphPath = path.join(path.resolve(projectRoot), 'graphify-out', 'graph.json')
  if (!fs.existsSync(graphPath)) return null

  try {
    const raw = fs.readFileSync(graphPath, 'utf-8')
    const parsed = JSON.parse(raw) as GraphifyPayload
    const nodes = Array.isArray(parsed.nodes) ? parsed.nodes : []
    const edges = Array.isArray(parsed.edges)
      ? parsed.edges
      : Array.isArray(parsed.links)
        ? parsed.links
        : []

    if (nodes.length === 0 && edges.length === 0) return null

    const idToPath = new Map<string, string>()
    for (const n of nodes) {
      const fileRef = n.path || n.file || n.id || n.label
      if (!fileRef) continue
      const norm = normalizeRelPath(fileRef)
      if (n.id) idToPath.set(n.id, norm)
      idToPath.set(norm, norm)
    }

    // Reverse adjacency: dependency -> Set of files that import/depend on it
    const reverseDeps = new Map<string, Set<string>>()
    const addDependent = (dependency: string, dependent: string) => {
      if (dependency === dependent) return
      let set = reverseDeps.get(dependency)
      if (!set) {
        set = new Set<string>()
        reverseDeps.set(dependency, set)
      }
      set.add(dependent)
    }

    for (const e of edges) {
      const rawSrc = e.source ?? e.from
      const rawDst = e.target ?? e.to
      if (!rawSrc || !rawDst) continue
      const src = idToPath.get(rawSrc) ?? normalizeRelPath(rawSrc)
      const dst = idToPath.get(rawDst) ?? normalizeRelPath(rawDst)
      const rel = (e.type || e.relation || 'imports').toLowerCase()
      // If relation is "imported_by" or "used_by", src is the dependency and dst depends on it.
      // Otherwise (imports / depends_on / calls / references), src depends on dst.
      if (rel === 'imported_by' || rel === 'used_by' || rel === 'impacts') {
        addDependent(src, dst)
      } else {
        addDependent(dst, src)
      }
    }

    return buildBfsResult('graphify', normalizedTarget, reverseDeps)
  } catch {
    return null
  }
}

function collectWorkspaceFiles(rootDir: string, currentDir: string, out: string[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
      collectWorkspaceFiles(rootDir, path.join(currentDir, entry.name), out)
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase()
      if (!SCANNABLE_EXTS.has(ext)) continue
      const rel = normalizeRelPath(path.relative(rootDir, path.join(currentDir, entry.name)))
      out.push(rel)
    }
  }
}

const IMPORT_PATTERNS = [
  /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /@import\s+(?:url\(\s*)?['"]([^'"]+)['"]\s*\)?/g
]

function resolveImportTarget(
  projectRoot: string,
  fromRel: string,
  specifier: string,
  knownFiles: Set<string>
): string | null {
  if (!specifier.startsWith('.')) return null
  const fromDir = path.dirname(fromRel)
  const rawCandidate = normalizeRelPath(path.posix.normalize(path.posix.join(fromDir === '.' ? '' : fromDir, specifier)))

  const candidates = [
    rawCandidate,
    `${rawCandidate}.ts`,
    `${rawCandidate}.tsx`,
    `${rawCandidate}.js`,
    `${rawCandidate}.jsx`,
    `${rawCandidate}.mjs`,
    `${rawCandidate}.cjs`,
    `${rawCandidate}.css`,
    `${rawCandidate}/index.ts`,
    `${rawCandidate}/index.tsx`,
    `${rawCandidate}/index.js`
  ]

  // Also handle TypeScript ESM imports referencing `.js` for `.ts` source files
  if (rawCandidate.endsWith('.js')) {
    candidates.push(rawCandidate.replace(/\.js$/, '.ts'))
    candidates.push(rawCandidate.replace(/\.js$/, '.tsx'))
  }

  for (const c of candidates) {
    if (knownFiles.has(c)) return c
  }

  // Fallback check on filesystem inside root
  try {
    const abs = resolveSafeWorkspacePath(projectRoot, rawCandidate)
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      return normalizeRelPath(path.relative(projectRoot, abs))
    }
  } catch {
    return null
  }
  return null
}

function buildStaticReverseGraph(projectRoot: string): Map<string, Set<string>> {
  const normalizedRoot = path.resolve(projectRoot)
  const files: string[] = []
  collectWorkspaceFiles(normalizedRoot, normalizedRoot, files)
  const knownFiles = new Set(files)
  const reverseDeps = new Map<string, Set<string>>()

  for (const relFile of files) {
    let content = ''
    try {
      const abs = resolveSafeWorkspacePath(normalizedRoot, relFile)
      const stat = fs.statSync(abs)
      if (stat.size > 262144) continue
      content = fs.readFileSync(abs, 'utf-8')
    } catch {
      continue
    }

    for (const pattern of IMPORT_PATTERNS) {
      pattern.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = pattern.exec(content)) !== null) {
        const spec = match[1]
        const resolved = resolveImportTarget(normalizedRoot, relFile, spec, knownFiles)
        if (!resolved || resolved === relFile) continue
        let set = reverseDeps.get(resolved)
        if (!set) {
          set = new Set<string>()
          reverseDeps.set(resolved, set)
        }
        set.add(relFile)
      }
    }
  }

  return reverseDeps
}



function inferNodeInsight(
  file: string,
  tier: 'origin' | 'direct' | 'transitive',
  targetFile: string,
  importedBy: string[]
): BlastNodeInsight {
  const lower = file.toLowerCase()
  const downstreamNote =
    importedBy.length > 0
      ? ` Feeds into ${importedBy.slice(0, 3).join(', ')}.`
      : ''

  if (/cart|pricing/.test(lower)) {
    return {
      file,
      tier,
      role: 'Pricing & Cart Math',
      whyItMatters:
        tier === 'origin'
          ? `Edited pricing module. Any formula bug here cascades directly into order totals and receipts.${downstreamNote}`
          : `Consumes \`${targetFile}\` to compute cart totals and discounts.${downstreamNote}`,
      suggestedChecks: [
        "Verify SAVE100 on an ₹850 cart keeps payable total at ₹750 (never ₹0).",
        'Confirm removing or changing a coupon recalculates subtotal and discount accurately.'
      ]
    }
  }
  if (/checkout/.test(lower)) {
    return {
      file,
      tier,
      role: 'Checkout Order Summary',
      whyItMatters: `Imports \`${targetFile}\` to build the payable order summary shown before payment confirmation.${downstreamNote}`,
      suggestedChecks: [
        'Verify order summary payable amount matches cart total after coupon application.',
        'Confirm currency and saved discount fields stay populated for valid and empty coupons.'
      ]
    }
  }
  if (/receipt/.test(lower)) {
    return {
      file,
      tier,
      role: 'Receipt Formatting',
      whyItMatters: `Depends on \`${targetFile}\` to format the post-payment receipt line items and saved amount.${downstreamNote}`,
      suggestedChecks: [
        'Confirm the receipt total matches the exact amount charged during checkout.',
        'Verify the saved discount label renders correctly when a coupon is applied.'
      ]
    }
  }
  if (/theme|\.css$/.test(lower)) {
    return {
      file,
      tier,
      role: 'Presentation Styles',
      whyItMatters:
        tier === 'origin'
          ? `Stylesheet edit. Should change visual tokens without altering checkout or pricing behavior.${downstreamNote}`
          : `Shares styling rules alongside \`${targetFile}\`.${downstreamNote}`,
      suggestedChecks: [
        'Verify contrast, focus ring visibility, and button legibility on desktop and mobile.',
        'Confirm visual styling changes did not alter adjacent checkout or form behavior.'
      ]
    }
  }
  if (/auth|guard|session/.test(lower)) {
    return {
      file,
      tier,
      role: 'Authentication & Access Guard',
      whyItMatters: `Controls protected route access. Any fail-open change lets unauthenticated callers through.${downstreamNote}`,
      suggestedChecks: [
        'Verify missing or null sessions return false / HTTP 401 (fail-closed).',
        'Confirm non-admin roles remain blocked from admin actions.'
      ]
    }
  }
  if (/billing|invoice|tax/.test(lower)) {
    return {
      file,
      tier,
      role: 'Billing & Tax Calculation',
      whyItMatters: `Computes billable invoice amounts and tax components.${downstreamNote}`,
      suggestedChecks: [
        'Verify tax is still added to net subtotal after discounts.',
        'Check rounding behavior across edge amounts (e.g., 0, 1000, fractional tax).'
      ]
    }
  }
  if (/payment|stripe|webhook/.test(lower)) {
    return {
      file,
      tier,
      role: 'Payment & Webhook Security',
      whyItMatters: `Handles payment credentials or cryptographic signature verification.${downstreamNote}`,
      suggestedChecks: [
        'Verify API keys, tokens, and secrets are never written to logs.',
        'Confirm invalid webhook signatures are strictly rejected.'
      ]
    }
  }
  if (/queue|retry|worker|job/.test(lower)) {
    return {
      file,
      tier,
      role: 'Background Queue & Retries',
      whyItMatters: `Coordinates delivery retries and loop termination bounds.${downstreamNote}`,
      suggestedChecks: [
        'Verify failing deliveries stop cleanly once max retry attempts are reached.',
        'Confirm backoff delays stay bounded and do not spin at 0ms.'
      ]
    }
  }
  if (/app\.|main\.|index\.|server\./.test(lower)) {
    return {
      file,
      tier,
      role: 'Application Entry Point',
      whyItMatters:
        tier === 'transitive'
          ? `Transitively depends on \`${targetFile}\` through intermediate modules; end-to-end user flows can break even when this file was untouched.${downstreamNote}`
          : `Directly wires \`${targetFile}\` into the running application flow.${downstreamNote}`,
      suggestedChecks: [
        'Run an end-to-end flow check covering both order summary and receipt output.',
        'Verify downstream UI renders cleanly with no runtime exceptions.'
      ]
    }
  }

  return {
    file,
    tier,
    role: tier === 'origin' ? 'Edited Module' : tier === 'direct' ? 'Direct Dependent' : 'Transitive Dependent',
    whyItMatters:
      tier === 'origin'
        ? `Target file modified in this snapshot.${downstreamNote}`
        : tier === 'direct'
          ? `Directly imports \`${targetFile}\` and can break if exported contracts or return values change.${downstreamNote}`
          : `Transitively impacted by changes in \`${targetFile}\` via intermediate imports.${downstreamNote}`,
    suggestedChecks: [
      `Run regression checks covering \`${file}\` after changes to \`${targetFile}\`.`,
      'Confirm exported interfaces and runtime invariants still match baseline behavior.'
    ]
  }
}

function buildBfsResult(
  source: 'graphify' | 'static-fallback',
  targetFile: string,
  reverseDeps: Map<string, Set<string>>
): BlastRadiusResult {
  // Match exact path or suffix match if target lacks leading folder (e.g. "cart.ts" -> "src/cart.ts")
  let canonicalTarget = targetFile
  if (!reverseDeps.has(canonicalTarget)) {
    for (const key of reverseDeps.keys()) {
      if (key.endsWith(`/${targetFile}`) || key === targetFile) {
        canonicalTarget = key
        break
      }
    }
  }

  const directSet = new Set<string>(reverseDeps.get(canonicalTarget) ?? [])
  const visited = new Set<string>([canonicalTarget, ...directSet])
  const queue = [...directSet]
  const transitiveSet = new Set<string>()
  const edges: BlastDependencyEdge[] = []
  const edgeKeys = new Set<string>()
  const pushEdge = (from: string, to: string) => {
    const key = `${from}->${to}`
    if (!edgeKeys.has(key)) {
      edgeKeys.add(key)
      edges.push({ from, to, relation: 'imports' })
    }
  }

  for (const dep of directSet) {
    pushEdge(dep, canonicalTarget)
  }

  while (queue.length > 0) {
    const current = queue.shift()!
    const parents = reverseDeps.get(current)
    if (!parents) continue
    for (const dep of parents) {
      pushEdge(dep, current)
      if (!visited.has(dep)) {
        visited.add(dep)
        transitiveSet.add(dep)
        queue.push(dep)
      }
    }
  }

  const directDependents = [...directSet].sort()
  const transitiveDependents = [...transitiveSet].sort()
  const affectedFiles = [...directDependents, ...transitiveDependents]
  const count = affectedFiles.length
  const severity: BlastRadiusResult['severity'] =
    count >= 3 ? 'high' : count >= 1 ? 'medium' : 'low'

  const summary =
    count === 0
      ? `No downstream dependents found for ${targetFile} (${source}).`
      : `${count} downstream file${count === 1 ? '' : 's'} depend on ${targetFile} (${directDependents.length} direct, ${transitiveDependents.length} transitive · ${source}).`

  const nodeInsights: BlastNodeInsight[] = [
    inferNodeInsight(canonicalTarget, 'origin', canonicalTarget, [...(reverseDeps.get(canonicalTarget) ?? [])].sort()),
    ...directDependents.map((f) =>
      inferNodeInsight(f, 'direct', canonicalTarget, [...(reverseDeps.get(f) ?? [])].sort())
    ),
    ...transitiveDependents.map((f) =>
      inferNodeInsight(f, 'transitive', canonicalTarget, [...(reverseDeps.get(f) ?? [])].sort())
    )
  ]

  return {
    source,
    targetFile: canonicalTarget,
    directDependents,
    transitiveDependents,
    affectedFiles,
    severity,
    summary,
    edges,
    nodeInsights
  }
}

/**
 * Generates a genuine Graphify-compatible graph payload (`graphify-out/graph.json`)
 * from the workspace's actual source files and import edges.
 */
export function buildGraphifyPayloadFromWorkspace(projectRoot: string): {
  schema: string
  generator: string
  generatedAt: string
  nodes: Array<{ id: string; path: string; label: string }>
  edges: Array<{ source: string; target: string; type: string }>
} {
  const normalizedRoot = path.resolve(projectRoot)
  const files: string[] = []
  collectWorkspaceFiles(normalizedRoot, normalizedRoot, files)
  files.sort()
  const reverseDeps = buildStaticReverseGraph(normalizedRoot)
  const nodeIdByPath = new Map<string, string>()
  const nodes = files.map((file, idx) => {
    const id = `n${idx + 1}`
    nodeIdByPath.set(file, id)
    return {
      id,
      path: file,
      label: path.basename(file)
    }
  })

  const edges: Array<{ source: string; target: string; type: string }> = []
  for (const [dependency, dependents] of reverseDeps.entries()) {
    const targetId = nodeIdByPath.get(dependency)
    if (!targetId) continue
    for (const dependent of [...dependents].sort()) {
      const sourceId = nodeIdByPath.get(dependent)
      if (!sourceId) continue
      edges.push({
        source: sourceId,
        target: targetId,
        type: 'imports'
      })
    }
  }

  return {
    schema: 'graphify.v1',
    generator: 'undoai-graphify-builder',
    generatedAt: new Date().toISOString(),
    nodes,
    edges
  }
}

/**
 * Computes downstream blast radius for an edited file inside projectRoot.
 * Prefers Graphify (`graphify-out/graph.json`) when present, otherwise uses static import analysis.
 */
export function computeBlastRadius(projectRoot: string, editedRelPath: string): BlastRadiusResult {
  // Validate path confinement first
  resolveSafeWorkspacePath(projectRoot, editedRelPath)
  const normalizedTarget = normalizeRelPath(editedRelPath)

  const fromGraphify = tryLoadGraphify(projectRoot, normalizedTarget)
  if (fromGraphify) return fromGraphify

  const reverseDeps = buildStaticReverseGraph(projectRoot)
  return buildBfsResult('static-fallback', normalizedTarget, reverseDeps)
}

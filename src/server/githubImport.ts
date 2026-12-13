import path from 'node:path'

export interface ParsedGithubRepo {
  owner: string
  repo: string
  branch?: string
}

export interface ImportedGithubWorkspace {
  repoLabel: string
  branch: string
  files: Record<string, string>
  totalRepoFiles: number
}

const VALID_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,100}$/
const VALID_BRANCH_RE = /^[A-Za-z0-9_./-]{1,120}$/
const SCANNABLE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css'])
const SKIP_PATH_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.git',
  '.next',
  'vendor',
  'out',
  '__pycache__'
])

const MAX_IMPORT_FILES = 20
const MAX_SINGLE_FILE_BYTES = 32 * 1024
const MAX_TOTAL_BYTES = 256 * 1024

/**
 * Strictly validates a public GitHub repository URL or owner/repo shorthand.
 * Rejects non-GitHub hosts, credentials, query strings, and traversal sequences.
 */
export function parseGithubRepoUrl(rawInput: string): ParsedGithubRepo {
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    throw Object.assign(new Error('Enter a public GitHub repository URL (e.g. https://github.com/owner/repo).'), {
      statusCode: 400
    })
  }

  const trimmed = rawInput.trim().replace(/\/+$/, '')

  // Allow owner/repo shorthand
  if (!trimmed.includes('://') && !trimmed.includes('github.com')) {
    const parts = trimmed.split('/')
    if (parts.length !== 2) {
      throw Object.assign(new Error('Use https://github.com/owner/repo or owner/repo format.'), { statusCode: 400 })
    }
    const owner = parts[0]
    const repo = parts[1].replace(/\.git$/i, '')
    if (!VALID_SEGMENT_RE.test(owner) || !VALID_SEGMENT_RE.test(repo) || owner === '..' || repo === '..') {
      throw Object.assign(new Error('Invalid GitHub owner or repository name.'), { statusCode: 400 })
    }
    return { owner, repo }
  }

  if (trimmed.includes('..')) {
    throw Object.assign(new Error('Invalid GitHub repository URL: path traversal rejected.'), { statusCode: 400 })
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`)
  } catch {
    throw Object.assign(new Error('Invalid GitHub repository URL.'), { statusCode: 400 })
  }

  if (parsed.protocol !== 'https:' || (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com')) {
    throw Object.assign(new Error('Only public https://github.com repositories are supported.'), { statusCode: 400 })
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw Object.assign(new Error('GitHub URL must not contain credentials, query parameters, or fragments.'), {
      statusCode: 400
    })
  }

  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length < 2) {
    throw Object.assign(new Error('GitHub URL must include both owner and repository name.'), { statusCode: 400 })
  }

  const owner = segments[0]
  const repo = segments[1].replace(/\.git$/i, '')
  if (!VALID_SEGMENT_RE.test(owner) || !VALID_SEGMENT_RE.test(repo) || owner === '..' || repo === '..') {
    throw Object.assign(new Error('Invalid GitHub owner or repository name.'), { statusCode: 400 })
  }

  let branch: string | undefined
  if (segments.length >= 4 && segments[2] === 'tree') {
    const rawBranch = segments.slice(3).join('/')
    if (!VALID_BRANCH_RE.test(rawBranch) || rawBranch.includes('..')) {
      throw Object.assign(new Error('Invalid branch name in GitHub URL.'), { statusCode: 400 })
    }
    branch = rawBranch
  }

  return { owner, repo, branch }
}

function isSafeScannableRepoPath(relPath: string): boolean {
  if (!relPath || relPath.startsWith('/') || relPath.includes('\0') || relPath.includes('\\')) return false
  const parts = relPath.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..' || SKIP_PATH_SEGMENTS.has(p))) return false
  if (/\.min\.(?:js|css)$/i.test(relPath) || /\.d\.ts$/i.test(relPath)) return false
  const ext = path.posix.extname(relPath).toLowerCase()
  return SCANNABLE_EXTS.has(ext)
}

function scoreSourcePath(relPath: string): number {
  let score = 0
  if (relPath.startsWith('src/')) score += 40
  if (relPath.startsWith('app/') || relPath.startsWith('lib/') || relPath.startsWith('server')) score += 25
  if (/cart|checkout|auth|payment|billing|pricing|api|server|index|app|main/i.test(relPath)) score += 20
  if (/test|spec|story|mock/i.test(relPath)) score -= 15
  score -= relPath.split('/').length * 3
  return score
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  timeoutMs = 8000
): Promise<globalThis.Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchFn(url, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'UndoAI-Sandbox'
      },
      signal: controller.signal
    })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Fetches up to 20 scannable JS/TS/CSS source files from a public GitHub repo
 * via GitHub's official REST API + raw.githubusercontent.com with strict size caps.
 */
export async function fetchPublicGithubFiles(
  rawUrl: string,
  options?: { fetchFn?: typeof fetch }
): Promise<ImportedGithubWorkspace> {
  const fetchFn = options?.fetchFn ?? fetch
  const { owner, repo, branch: requestedBranch } = parseGithubRepoUrl(rawUrl)

  const repoMetaUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  const metaRes = await fetchWithTimeout(fetchFn, repoMetaUrl)
  if (metaRes.status === 404) {
    throw Object.assign(new Error(`Public repository ${owner}/${repo} was not found on GitHub.`), { statusCode: 404 })
  }
  if (metaRes.status === 403) {
    throw Object.assign(
      new Error('GitHub API rate limit reached for this IP. Try pasting a custom file diff directly below.'),
      { statusCode: 429 }
    )
  }
  if (!metaRes.ok) {
    throw Object.assign(new Error(`GitHub API returned HTTP ${metaRes.status}.`), { statusCode: 502 })
  }

  const meta = (await metaRes.json()) as { default_branch?: string; full_name?: string; private?: boolean }
  if (meta.private) {
    throw Object.assign(new Error('Private repositories cannot be fetched from the hosted sandbox.'), {
      statusCode: 403
    })
  }

  const branch = requestedBranch || meta.default_branch || 'main'
  const treeUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`
  const treeRes = await fetchWithTimeout(fetchFn, treeUrl)
  if (!treeRes.ok) {
    throw Object.assign(new Error(`Could not read repository file tree for branch "${branch}" (HTTP ${treeRes.status}).`), {
      statusCode: 502
    })
  }

  const treeJson = (await treeRes.json()) as {
    tree?: Array<{ path?: string; type?: string; size?: number }>
  }
  const allBlobs = (treeJson.tree ?? []).filter((item) => item.type === 'blob' && typeof item.path === 'string')

  // Also check for graphify-out/graph.json if the repo committed one!
  const hasGraphify = allBlobs.some((b) => b.path === 'graphify-out/graph.json' && (b.size ?? 0) <= MAX_SINGLE_FILE_BYTES)

  const candidates = allBlobs
    .filter((b) => isSafeScannableRepoPath(b.path!) && (b.size ?? 0) <= MAX_SINGLE_FILE_BYTES)
    .sort((a, b) => scoreSourcePath(b.path!) - scoreSourcePath(a.path!))
    .slice(0, MAX_IMPORT_FILES)

  if (candidates.length === 0) {
    throw Object.assign(
      new Error('No scannable JS/TS/CSS source files under 32KB were found in that repository.'),
      { statusCode: 422 }
    )
  }

  const pathsToFetch = candidates.map((c) => c.path!)
  if (hasGraphify) pathsToFetch.push('graphify-out/graph.json')

  const files: Record<string, string> = {}
  let totalBytes = 0

  for (const relPath of pathsToFetch) {
    const encodedPath = relPath.split('/').map(encodeURIComponent).join('/')
    const rawFileUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodedPath}`
    try {
      const fileRes = await fetchWithTimeout(fetchFn, rawFileUrl, 6000)
      if (!fileRes.ok) continue
      const text = await fileRes.text()
      const byteLen = Buffer.byteLength(text, 'utf-8')
      if (byteLen > MAX_SINGLE_FILE_BYTES || totalBytes + byteLen > MAX_TOTAL_BYTES) continue
      files[relPath] = text
      totalBytes += byteLen
    } catch {
      // Skip individual slow/unreadable files cleanly
    }
  }

  if (Object.keys(files).filter((k) => k !== 'graphify-out/graph.json').length === 0) {
    throw Object.assign(new Error('Could not download source files from GitHub.'), { statusCode: 502 })
  }

  return {
    repoLabel: meta.full_name || `${owner}/${repo}`,
    branch,
    files,
    totalRepoFiles: allBlobs.length
  }
}

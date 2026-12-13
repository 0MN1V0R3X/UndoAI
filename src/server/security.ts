import type { NextFunction, Request, Response } from 'express'
import path from 'node:path'

const FORBIDDEN_PATH_SEGMENTS = new Set(['..', '__proto__', 'constructor', 'prototype'])

/**
 * Resolves a relative file path strictly inside baseDir, blocking path traversal,
 * null bytes, prototype-pollution keys, and absolute escape attempts.
 */
export function resolveSafeWorkspacePath(baseDir: string, relativePath: string): string {
  if (
    typeof relativePath !== 'string' ||
    !relativePath.trim() ||
    relativePath.length > 260 ||
    relativePath.includes('\0') ||
    /^[A-Za-z]:/.test(relativePath.trim())
  ) {
    throw new Error('Invalid file path.')
  }
  const normalizedBase = path.resolve(baseDir)
  const cleaned = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const segments = cleaned.split('/')
  if (cleaned.startsWith('..') || segments.some((seg) => FORBIDDEN_PATH_SEGMENTS.has(seg))) {
    throw new Error('Path traversal rejected.')
  }
  const resolved = path.resolve(normalizedBase, cleaned)
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('Resolved path escapes workspace root.')
  }
  return resolved
}

/**
 * Verifies whether a Host / X-Forwarded-Host value belongs to a trusted application domain,
 * preventing Host Header Injection in canonical/OpenGraph URL generation.
 */
export function isTrustedHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase()
  if (!host || !/^(?:[a-z0-9-]+\.)*[a-z0-9-]+(?::\d{1,5})?$/.test(host)) {
    return false
  }
  const hostname = host.replace(/:\d+$/, '')
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === 'undoai-x.ai.studio' ||
    hostname.endsWith('.run.app') ||
    hostname.endsWith('.ai.studio')
  ) {
    return true
  }

  const configuredHosts = new Set<string>()
  for (const raw of [process.env.PUBLIC_URL || '', ...(process.env.ALLOWED_ORIGIN || '').split(',')]) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    try {
      const parsed = new URL(trimmed)
      configuredHosts.add(parsed.host.toLowerCase())
      configuredHosts.add(parsed.hostname.toLowerCase())
    } catch {
      // Ignore malformed env entries
    }
  }
  return configuredHosts.has(host) || configuredHosts.has(hostname)
}

/**
 * Applies strict HTTP security headers on every response.
 * Enforces X-Frame-Options: DENY and frame-ancestors 'none' in production or when STRICT_HEADERS=true.
 */
export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  const isProd = process.env.NODE_ENV === 'production' || process.env.STRICT_HEADERS === 'true'
  const forwardedProto = (req.headers['x-forwarded-proto'] || '').toString().split(',')[0].trim().toLowerCase()
  const isHttps = isProd || req.secure || forwardedProto === 'https'

  const cspDirectives = [
    "default-src 'self'",
    isProd ? "script-src 'self'" : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data:",
    "font-src 'self' data: https://fonts.gstatic.com",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(isProd ? ["frame-ancestors 'none'"] : []),
    ...(isHttps ? ['upgrade-insecure-requests'] : [])
  ]

  if (isProd) {
    res.setHeader('X-Frame-Options', 'DENY')
  }
  res.setHeader('Content-Security-Policy', cspDirectives.join('; '))
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()'
  )
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none')
  res.setHeader('X-DNS-Prefetch-Control', 'off')

  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains')
  }

  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store')
  }

  next()
}

/**
 * Restricts CORS to origins explicitly listed in ALLOWED_ORIGIN (comma-separated).
 * Defaults to same-origin only with zero wildcard Access-Control-Allow-Origin headers,
 * and blocks cross-site state-changing requests flagged by Fetch Metadata.
 */
export function corsAllowlistMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin
  const secFetchSite = (req.headers['sec-fetch-site'] || '').toString().trim().toLowerCase()
  const isStateChanging = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS'

  if (!origin) {
    if (isStateChanging && secFetchSite === 'cross-site') {
      res.status(403).json({ error: 'Cross-site request blocked.' })
      return
    }
    next()
    return
  }

  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim()
  let originHost = ''
  try {
    originHost = new URL(origin).host
  } catch {
    res.status(403).json({ error: 'Invalid Origin header.' })
    return
  }

  const allowlist = (process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean)

  const normalizedOrigin = origin.replace(/\/+$/, '')
  const isSameOrigin = Boolean(host) && originHost === host
  const isExplicitlyAllowed = allowlist.includes(normalizedOrigin)

  if (isSameOrigin || isExplicitlyAllowed) {
    if (isExplicitlyAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-UndoAI-Workspace')
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end()
      return
    }
    next()
    return
  }

  if (req.method === 'OPTIONS' || req.method !== 'GET') {
    res.status(403).json({ error: 'Cross-origin request blocked by CORS policy.' })
    return
  }

  next()
}

interface RateBucket {
  count: number
  resetAt: number
}

export interface RateLimiterOptions {
  max: number
  windowMs: number
  keyPrefix: string
}

/**
 * Lightweight in-memory per-IP rate limiter for AI review and sandbox mutation endpoints.
 */
export function createIpRateLimiter(options: RateLimiterOptions) {
  const buckets = new Map<string, RateBucket>()

  const middleware = (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now()
    const rawIp = (req.ip || req.socket.remoteAddress || 'unknown').toString()
    const key = `${options.keyPrefix}:${rawIp}`

    let bucket = buckets.get(key)
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + options.windowMs }
      buckets.set(key, bucket)
    }

    bucket.count += 1
    const remaining = Math.max(0, options.max - bucket.count)
    res.setHeader('X-RateLimit-Limit', String(options.max))
    res.setHeader('X-RateLimit-Remaining', String(remaining))

    if (bucket.count > options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))
      res.setHeader('Retry-After', String(retryAfterSec))
      res.status(429).json({
        error: `Rate limit exceeded. Try again in ${retryAfterSec}s.`
      })
      return
    }

    // Periodic pruning to prevent unbounded memory growth
    if (buckets.size > 2000) {
      for (const [k, b] of buckets.entries()) {
        if (now >= b.resetAt) buckets.delete(k)
      }
    }

    next()
  }

  return Object.assign(middleware, {
    reset: () => buckets.clear()
  })
}

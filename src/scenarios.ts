export interface TestFileInfo {
  name: string
  titles: string[]
  exampleCode: string
}

export interface CandidatePreset {
  id: string
  label: string
  candidateSha: string
  verdict: 'passed' | 'regression' | 'inconclusive'
  reason?: string
  tests: Array<{ title: string; state: 'pass' | 'assertion' | 'inconclusive' }>
}

export interface CheckProjectScenario {
  id: string
  label: string
  baselineSha: string
  issue?: string
  files: TestFileInfo[]
  presets: CandidatePreset[]
}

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

export interface BlastRadiusSummary {
  source: 'graphify' | 'static-fallback'
  targetFile: string
  directDependents: string[]
  transitiveDependents: string[]
  affectedFiles: string[]
  severity: 'low' | 'medium' | 'high'
  summary: string
  edges?: BlastDependencyEdge[]
  nodeInsights?: BlastNodeInsight[]
}

export interface PromptRootCauseSummary {
  userPrompt?: string
  category: string
  whyAiDidThis: string
  unintendedSideEffect: string
  promptGuardrail: string
}

export interface TimelineEntry {
  id: number
  file: string
  kind: 'Created' | 'Modified' | 'Restore' | 'Proposal'
  stamp: string
  run: string
  status?: 'Pending' | 'Approved' | 'Rejected'
  agent?: string
  old: string | null
  body: string | null
  blastRadius?: BlastRadiusSummary
  rootCause?: PromptRootCauseSummary
}

export const BASE_PRICING_CODE = `function handle(request) {
  const basket = JSON.parse(request.body)
  const amount = basket.items.reduce((sum, price) => sum + price, 0)
  const discount = basket.coupon === 'SAVE100' ? 100 : 0
  return JSON.stringify({
    total: Math.max(0, amount - discount),
    discount,
    color: '#434459'
  })
}`

export const BUGGY_PRICING_CODE = `function handle(request) {
  const basket = JSON.parse(request.body)
  const amount = basket.items.reduce((sum, price) => sum + price, 0)
  const discount = basket.coupon === 'SAVE100' ? 100 : 0
  return JSON.stringify({
    total: Math.max(0, amount - amount),
    discount,
    color: '#087c69'
  })
}`

export const FIXED_PRICING_CODE = `function handle(request) {
  const basket = JSON.parse(request.body)
  const amount = basket.items.reduce((sum, price) => sum + price, 0)
  const discount = basket.coupon === 'SAVE100' ? 100 : 0
  return JSON.stringify({
    total: Math.max(0, amount - discount),
    discount,
    color: '#087c69'
  })
}`

export const CHECK_PROJECTS: Record<string, CheckProjectScenario> = {
  fieldnotes: {
    id: 'fieldnotes',
    label: 'Fieldnotes Store (store/)',
    baselineSha: '4f81a2c',
    files: [
      {
        name: 'tests/checkout.spec.ts',
        titles: [
          'adds items and reaches subtotal ⦻850',
          'discounted receipt shows ⦻750 after SAVE100',
          'updates confirm order button to teal'
        ],
        exampleCode: `import { test, expect } from '@playwright/test';

test('discounted receipt shows ⦻750 after SAVE100', async ({ page }) => {
  await page.goto('/');
  await page.locator('#add').click();
  await page.locator('#code').fill('SAVE100');
  await page.locator('#apply').click();
  await page.locator('#pay').click();
  await expect(page.locator('#paid')).toHaveText('⦻750');
});`
      }
    ],
    presets: [
      {
        id: 'regression-zero',
        label: 'HEAD · Broken discount formula (amount - amount)',
        candidateSha: '9b2e104',
        verdict: 'regression',
        reason: 'Error: expect(locator).toHaveText(expected) failed\nLocator: locator(\'#paid\')\nExpected string: "⦻750"\nReceived string: "⦻0"',
        tests: [
          { title: 'adds items and reaches subtotal ⦻850', state: 'pass' },
          { title: 'discounted receipt shows ⦻750 after SAVE100', state: 'assertion' },
          { title: 'updates confirm order button to teal', state: 'pass' }
        ]
      },
      {
        id: 'fixed-checkout',
        label: 'HEAD · Corrected discount formula (amount - discount)',
        candidateSha: 'c71d88a',
        verdict: 'passed',
        tests: [
          { title: 'adds items and reaches subtotal ⦻850', state: 'pass' },
          { title: 'discounted receipt shows ⦻750 after SAVE100', state: 'pass' },
          { title: 'updates confirm order button to teal', state: 'pass' }
        ]
      },
      {
        id: 'fixture-changed',
        label: 'Incomplete · Test input modified between commits',
        candidateSha: 'e09a411',
        verdict: 'inconclusive',
        reason: 'Test, fixture or configuration changed. Select revisions with common test inputs.',
        tests: []
      }
    ]
  },
  mandir: {
    id: 'mandir',
    label: 'Mandir Studio (Pilot Replay)',
    baselineSha: '6f2a901',
    files: [
      {
        name: 'tests/robots-policy.spec.ts',
        titles: [
          'site owner content signal declaration is preserved',
          'home page stays accessible and renders primary hero'
        ],
        exampleCode: `import { test, expect } from '@playwright/test';

test('site owner content signal declaration is preserved', async ({ request }) => {
  const res = await request.get('/robots.txt');
  expect(res.ok()).toBeTruthy();
  const body = await res.text();
  expect(body).toContain('Content-Signal: search=yes, ai-input=yes');
});`
      }
    ],
    presets: [
      {
        id: 'pilot-regression',
        label: 'pilot-regression · Missing Content-Signal declaration',
        candidateSha: 'a17c420',
        verdict: 'regression',
        reason: 'Error: expect(received).toContain(expected)\nExpected substring: "Content-Signal: search=yes, ai-input=yes"\nReceived string: "User-agent: *\\nAllow: /"\n- Content-Signal: search=yes, ai-input=yes',
        tests: [
          { title: 'site owner content signal declaration is preserved', state: 'assertion' },
          { title: 'home page stays accessible and renders primary hero', state: 'pass' }
        ]
      },
      {
        id: 'pilot-fixed',
        label: 'pilot-fixed · Content-Signal restored',
        candidateSha: 'd84f512',
        verdict: 'passed',
        tests: [
          { title: 'site owner content signal declaration is preserved', state: 'pass' },
          { title: 'home page stays accessible and renders primary hero', state: 'pass' }
        ]
      },
      {
        id: 'pilot-incomplete',
        label: 'pilot-regression -> pilot-fixed (broken baseline)',
        candidateSha: 'd84f512',
        verdict: 'inconclusive',
        reason: 'Baseline failed: Expected substring: "Content-Signal: search=yes, ai-input=yes"',
        tests: [
          { title: 'site owner content signal declaration is preserved', state: 'inconclusive' }
        ]
      }
    ]
  },
  'first-commit': {
    id: 'first-commit',
    label: 'First Commit Repo',
    baselineSha: '',
    issue: 'Choose an earlier saved commit. A first commit has no previous version to compare.',
    files: [],
    presets: []
  },
  'no-tests': {
    id: 'no-tests',
    label: 'Missing Playwright Setup',
    baselineSha: '12ab34c',
    issue: 'This app needs a committed Playwright test, configuration and npm lockfile before you can run a comparison.',
    files: [],
    presets: []
  }
}

export const INITIAL_TIMELINE: TimelineEntry[] = [
  {
    id: 1,
    file: 'store/index.html',
    kind: 'Created',
    stamp: '12m ago',
    run: 'Storefront setup',
    old: null,
    body: '<button id="pay" disabled>Confirm order →</button>\n<h2>Total <b id="total"><span class="sym">⦻</span>0</b></h2>'
  },
  {
    id: 2,
    file: 'store/pricing.js',
    kind: 'Created',
    stamp: '10m ago',
    run: 'Storefront setup',
    old: null,
    body: BASE_PRICING_CODE
  },
  {
    id: 3,
    file: 'store/shop.css',
    kind: 'Modified',
    stamp: '6m ago',
    run: 'Styling agent',
    old: '.sym { font-size: .88em; }\n#pay { background: #434459; }',
    body: '.sym { font-size: .88em; }\n#pay { background: #087c69; }'
  },
  {
    id: 4,
    file: 'store/pricing.js',
    kind: 'Modified',
    stamp: '3m ago',
    run: 'Checkout refactor',
    old: BASE_PRICING_CODE,
    body: BUGGY_PRICING_CODE
  },
  {
    id: 5,
    file: 'store/pricing.js',
    kind: 'Proposal',
    stamp: 'Pending',
    run: 'Proposal #2 · AI refactor',
    status: 'Pending',
    agent: 'CheckoutRefactorBot',
    old: BASE_PRICING_CODE,
    body: BUGGY_PRICING_CODE
  }
]

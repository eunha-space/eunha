import { expect, test, type Page } from '@playwright/test'

const send = async (page: Page, id: string) => {
  const text = (await page.screenshot({ type: 'png' })).toString('base64')
  for (let i = 0; i * 3000 < text.length; i++) console.log(`PIC ${id} ${String(i).padStart(4, '0')} ${text.slice(i * 3000, (i + 1) * 3000)}`)
}
type V = [name: string, weight: number, size: string, fg: string, bg: string]
const quiet = 'color-mix(in oklab, var(--foreground) 9%, var(--background))'
const ink = 'color-mix(in oklab, var(--foreground) 68%, var(--background))'
const variants: V[] = [
  ['A now', 600, '54cqh', 'var(--muted-foreground)', 'var(--muted)'],
  ['G accent soft', 400, 'max(45cqh, 9px)', 'color-mix(in oklab, var(--muted-foreground) 85%, var(--accent))', 'var(--accent)'],
  ['H accent', 400, 'max(45cqh, 9px)', 'var(--muted-foreground)', 'var(--accent)'],
  ['I accent 500', 500, 'max(42cqh, 9px)', 'color-mix(in oklab, var(--muted-foreground) 85%, var(--accent))', 'var(--accent)'],
  ['J muted soft', 400, 'max(45cqh, 9px)', 'color-mix(in oklab, var(--muted-foreground) 85%, var(--muted))', 'var(--muted)'],
  ['K accent 50', 400, 'max(50cqh, 9px)', 'color-mix(in oklab, var(--muted-foreground) 85%, var(--accent))', 'var(--accent)'],
]
const looks = [
  ['eunha', 'Inter', ''],
  ['naru', '"JetBrains Mono"', '--background:#fff;--foreground:#0a1128;--muted:oklch(0.945 0 0);--muted-foreground:oklch(0.441 0.041 263.2);--border:oklch(0.89 0 0);--primary:#1652d0;--accent:oklch(0.92 0 0);'],
] as const
for (const [look, font, vars] of looks) {
  for (const scheme of ['light', 'dark'] as const) {
    if (look === 'naru' && scheme === 'dark') continue
    test(`grid ${look} ${scheme}`, async ({ browser, baseURL }, info) => {
      const context = await browser.newContext({ baseURL, colorScheme: scheme, viewport: { width: 720, height: 560 }, deviceScaleFactor: 2 })
      const page = await context.newPage()
      await page.goto('/')
      await page.waitForTimeout(500)
      await page.evaluate(({ variants, font, vars }) => {
        const cell = (size: number, letter: string, [, weight, text, fg, bg]: (typeof variants)[number], square: boolean) =>
          `<span style="position:relative;display:inline-flex;flex:none;width:${size}px;height:${size}px;border-radius:${square ? 6 : 999}px;overflow:hidden">
            <span style="display:flex;width:100%;height:100%;align-items:center;justify-content:center;container-type:size;background:${bg};color:${fg}"><span style="font-size:${text};line-height:1;font-weight:${weight}">${letter}</span></span>
            <span style="position:absolute;inset:0;border-radius:inherit;border:1px solid var(--border);box-sizing:border-box"></span></span>`
        const host = document.createElement('div')
        host.style.cssText = `${vars}position:fixed;inset:0;z-index:99999;background:var(--background);color:var(--foreground);padding:10px;font-family:${font},system-ui,sans-serif`
        host.innerHTML = variants.map((v) => `<div style="display:flex;align-items:center;gap:9px;height:88px"><b style="width:92px;font:12px sans-serif">${v[0]}</b>${
          ([[80, 'W'], [64, 'N'], [40, 'J'], [40, 'M'], [40, 'Q'], [36, 'S'], [32, 'I'], [24, 'A'], [20, 'G'], [16, 'W'], [16, 'E']] as const).map(([s, l], i) => cell(s, l, v, i === 5 || i === 7)).join('')}</div>`).join('')
        document.body.append(host)
      }, { variants, font, vars })
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(700)
      await send(page, `${info.project.name}-${look}-${scheme}`)
      expect(true).toBe(true)
    })
  }
}

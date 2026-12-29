// Builds the browser version into pages/: the shop at /kvartal/, the panel at /kvartal/control/.
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url))
const run = (cwd, script, ...args) => execFileSync(process.execPath, [script, ...args], { cwd: at(cwd), stdio: 'inherit', env: { ...process.env, BROWSER_BUILD: '1' } })

rmSync(at('pages'), { recursive: true, force: true })
run('web', 'node_modules/vite/bin/vite.js', 'build', '--base', '/kvartal/', '--outDir', '../pages', '--emptyOutDir')
run('control', 'node_modules/@angular/cli/bin/ng.js', 'build', '--configuration', 'production,browser')
cpSync(at('control/dist/control/browser'), at('pages/control'), { recursive: true })

// There is nothing to connect to: the page may not send anything anywhere.
const csp = "default-src 'self'; connect-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'"
for (const page of ['pages/index.html', 'pages/control/index.html']) {
  const html = readFileSync(at(page), 'utf8')
  const next = html.replace(/<meta charset="utf-8"\s*\/?>/i, (m) => `${m}<meta http-equiv="Content-Security-Policy" content="${csp}">`)
  if (next === html) throw new Error(`${page}: no place for the CSP`)
  writeFileSync(at(page), next)
}
copyFileSync(at('pages/index.html'), at('pages/404.html'))

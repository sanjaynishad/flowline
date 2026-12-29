// Renders the app, tray, extension and site icons from the master logo SVG.
// Needs a browser: npx playwright install chromium (or PW_CHANNEL=msedge / chrome).
const { chromium } = require('playwright')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const source = path.join(root, 'src/renderer/src/assets/logo.svg')

// The @-suffixed tray files are picked up by Electron according to display scaling.
const targets = [
  ['build/icon.png', 512],
  ['resources/icon.png', 256],
  ['resources/tray.png', 16],
  ['resources/tray@1.25x.png', 20],
  ['resources/tray@1.5x.png', 24],
  ['resources/tray@2x.png', 32],
  ['browser-extension/icon128.png', 128]
]

async function run() {
  const svg = fs.readFileSync(source, 'utf8')
  const channel = process.env.PW_CHANNEL
  const browser = await chromium.launch(channel ? { channel } : {})
  const page = await browser.newPage()
  await page.setContent(
    `<style>body{margin:0}svg{display:block;width:100vw;height:100vh}</style>${svg}`
  )

  for (const [file, size] of targets) {
    await page.setViewportSize({ width: size, height: size })
    await page.screenshot({ path: path.join(root, file), omitBackground: true })
    console.log(`wrote ${file} (${size}px)`)
  }

  await browser.close()
  fs.copyFileSync(source, path.join(root, 'site/public/favicon.svg'))
  console.log('wrote site/public/favicon.svg')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})

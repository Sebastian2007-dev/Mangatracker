/**
 * Stellt das Android-APK per HTTP im lokalen Netz bereit (z.B. Windows-Hotspot),
 * damit es ohne Kabel aufs Handy kommt.
 *
 *   node scripts/serve-apk.mjs [pfad/zur.apk] [port]
 *
 * Auf dem Handy die angezeigte Adresse im Browser oeffnen und das APK installieren.
 * Beenden mit Strg+C.
 */
import { createServer } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { basename, resolve } from 'node:path'

const apkPath = resolve(process.argv[2] ?? 'installer/app-release.apk')
const port = Number(process.argv[3] ?? 8080)

if (!existsSync(apkPath)) {
  console.error(`APK nicht gefunden: ${apkPath}`)
  process.exit(1)
}

const fileName = 'MangaTracker.apk'

function page() {
  const { size, mtime } = statSync(apkPath)
  const mb = (size / 1024 / 1024).toFixed(1)
  return `<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Manga Tracker APK</title>
<style>
  body{font-family:system-ui,sans-serif;background:#111;color:#eee;display:flex;min-height:100vh;
       align-items:center;justify-content:center;margin:0;padding:16px;box-sizing:border-box}
  .box{max-width:420px;text-align:center}
  a{display:block;background:#7c3aed;color:#fff;text-decoration:none;padding:18px;border-radius:12px;
    font-size:1.2rem;font-weight:600;margin:24px 0}
  small{color:#999;line-height:1.5}
</style></head><body><div class="box">
<h1>Manga Tracker</h1>
<a href="/${fileName}">APK herunterladen (${mb} MB)</a>
<small>Gebaut: ${mtime.toLocaleString('de-DE')}<br>
Nach dem Download die Datei oeffnen und "Installieren" waehlen.<br>
Falls gefragt: dem Browser "Unbekannte Apps installieren" erlauben.</small>
</div></body></html>`
}

const server = createServer((req, res) => {
  const url = (req.url ?? '/').split('?')[0]
  const from = req.socket.remoteAddress

  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(page())
    return
  }

  if (url === `/${fileName}` || url === `/${basename(apkPath)}`) {
    const { size } = statSync(apkPath)
    console.log(`→ Download gestartet von ${from}`)
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': size,
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Cache-Control': 'no-store'
    })
    const stream = createReadStream(apkPath)
    stream.pipe(res)
    res.on('finish', () => console.log(`✓ Download fertig (${from})`))
    stream.on('error', () => res.destroy())
    return
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' })
  res.end('Not found')
})

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${port} ist belegt — anderen Port angeben.` : err)
  process.exit(1)
})

server.listen(port, '0.0.0.0', () => {
  const addresses = Object.entries(networkInterfaces())
    .flatMap(([name, list]) => (list ?? []).map((a) => ({ name, ...a })))
    .filter((a) => a.family === 'IPv4' && !a.internal)

  // 192.168.137.x ist das Standardnetz des Windows-Hotspots
  addresses.sort((a, b) => Number(b.address.startsWith('192.168.137.')) - Number(a.address.startsWith('192.168.137.')))

  console.log(`\nAPK: ${apkPath}`)
  console.log('\nAuf dem Handy im Browser oeffnen:\n')
  for (const a of addresses) {
    const hint = a.address.startsWith('192.168.137.') ? '   <-- Windows-Hotspot' : ''
    console.log(`   http://${a.address}:${port}   (${a.name})${hint}`)
  }
  console.log('\nBeenden mit Strg+C\n')
})

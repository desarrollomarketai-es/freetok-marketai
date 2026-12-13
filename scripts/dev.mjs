import { spawn } from 'node:child_process'

const children = []

function run(name, command, args, color) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
  const tag = `\x1b[${color}m[${name}]\x1b[0m`
  const pipe = (stream) => stream.setEncoding('utf8')
  child.stdout.on('data', (d) => process.stdout.write(String(d).split('\n').filter(Boolean).map((l) => `${tag} ${l}`).join('\n') + '\n'))
  child.stderr.on('data', (d) => process.stderr.write(String(d).split('\n').filter(Boolean).map((l) => `${tag} ${l}`).join('\n') + '\n'))
  pipe(child.stdout); pipe(child.stderr)
  child.on('exit', (code) => {
    console.log(`${tag} salió con código ${code}`)
    shutdown()
  })
  children.push(child)
}

let closing = false
function shutdown() {
  if (closing) return
  closing = true
  for (const c of children) c.kill('SIGTERM')
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

run('api', process.execPath, ['server/src/index.js'], '36')
run('web', 'npm', ['run', 'dev', '-w', 'web'], '35')

console.log('\n  API   http://localhost:8787')
console.log('  Web   http://localhost:5173\n')

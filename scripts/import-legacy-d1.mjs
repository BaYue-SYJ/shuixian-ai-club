import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const remote = process.argv.includes('--remote')
const sample = process.argv.includes('--sample')
const location = remote ? '--remote' : '--local'
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'

function run(args) {
  const useNode = args[0] === 'node'
  const command = useNode ? process.execPath : npx
  const commandArgs = useNode ? args.slice(1) : args
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit', shell: !useNode && process.platform === 'win32' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status || 1)
}

run(['wrangler', 'd1', 'migrations', 'apply', 'ai-resource-community', location, '--force'])
run(['node', 'scripts/build-legacy-import.mjs', ...(sample ? ['--sample'] : [])])

const importPath = sample ? path.join(root, 'scripts', 'import', 'legacy-sample.sql') : path.join(root, 'scripts', 'import', 'legacy-prompts')
const files = sample ? [importPath] : (await readdir(importPath)).filter(file => file.endsWith('.sql')).sort().map(file => path.join(importPath, file))
for (const file of files) run(['wrangler', 'd1', 'execute', 'ai-resource-community', location, '--file', file, '--yes'])
console.log(`Imported ${sample ? 'the local sample' : 'the full legacy prompt collection'} to the ${remote ? 'remote' : 'local'} D1 database.`)

import { execSync, spawnSync } from 'node:child_process'
import * as readline from 'node:readline'
import qrcode from 'qrcode-terminal'
import { DEFAULT_MQTT_HOST, DEFAULT_MQTT_PORT } from '../config.js'

const PAIR_API_BASE = process.env.PAIR_API_BASE ?? 'https://pair.folotoy.cn'
const POLL_INTERVAL_MS = 3000
const POLL_TIMEOUT_MS = 300_000 // 5 minutes

// ── Types ───────────────────────────────────────────────

type CreateSessionResponse = {
  session_id: string
  pair_url: string
  expires_at: string
}

type PollResponse =
  | { status: 'pending' }
  | { status: 'completed'; toy_sn: string; toy_key: string; mqtt_host?: string; mqtt_port?: number }
  | { status: 'expired' }

type PairedDevice = {
  toy_sn: string
  toy_key: string
  mqtt_host?: string
  mqtt_port?: number
}

// ── Helpers ─────────────────────────────────────────────

function checkOpenClaw(): void {
  try {
    execSync('openclaw --version', { stdio: 'pipe' })
  } catch {
    console.error('Error: openclaw is not installed or not in PATH.')
    console.error('Install it first: npm i -g openclaw')
    process.exit(1)
  }
}

function installPlugin(): void {
  try {
    const list = execSync('openclaw plugins list', { stdio: 'pipe' }).toString()
    if (list.includes('folotoy-debate-plugin')) return
  } catch {
    // ignore
  }
  console.log('Installing FoloToy Debate plugin...')
  execSync('openclaw plugins install @arraylee/folotoy-debate-plugin', { stdio: 'inherit' })
}

async function createSession(): Promise<CreateSessionResponse> {
  const res = await fetch(`${PAIR_API_BASE}/api/pair`, { method: 'POST' })
  if (!res.ok) throw new Error(`Failed to create pairing session (HTTP ${res.status})`)
  return res.json() as Promise<CreateSessionResponse>
}

function displayQR(url: string): void {
  qrcode.generate(url, { small: true }, (qr: string) => {
    console.log(qr)
  })
  console.log(`Or open this URL on your phone: ${url}\n`)
}

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function pollSession(sessionId: string): Promise<PairedDevice> {
  const deadline = Date.now() + POLL_TIMEOUT_MS
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
  let i = 0

  while (Date.now() < deadline) {
    process.stdout.write(`\r${frames[i++ % frames.length]} Waiting for pairing...`)
    const res = await fetch(`${PAIR_API_BASE}/api/pair/${sessionId}`)
    if (!res.ok) throw new Error(`Poll failed (HTTP ${res.status})`)
    const data = (await res.json()) as PollResponse

    if (data.status === 'completed') {
      process.stdout.write('\r\x1b[32m✓\x1b[0m Paired successfully!        \n')
      return data
    }
    if (data.status === 'expired') {
      process.stdout.write('\r')
      throw new Error('Pairing session expired. Please try again.')
    }
    await sleep(POLL_INTERVAL_MS)
  }
  throw new Error('Pairing timed out after 5 minutes.')
}

function restartGateway(): void {
  try {
    execSync('openclaw gateway restart', { stdio: 'inherit' })
  } catch {
    console.warn('⚠ Failed to restart gateway. Restart manually: openclaw gateway restart')
  }
}

/** Safe config set — uses spawnSync to avoid shell escaping issues with special characters */
function configSet(key: string, value: string): void {
  const result = spawnSync('openclaw', ['config', 'set', key, value], { stdio: 'pipe' })
  if (result.status !== 0) {
    throw new Error(`openclaw config set ${key} failed: ${result.stderr?.toString()}`)
  }
}

function configGet(key: string): string {
  try {
    return execSync(`openclaw config get ${key}`, { stdio: 'pipe' }).toString().trim()
  } catch {
    return ''
  }
}

function ask(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    rl.question(question, (answer) => {
      rl.close()
      resolve(answer.trim())
    })
  })
}

async function pairNewDevice(label: string): Promise<PairedDevice> {
  console.log(`\nCreating pairing session for ${label}...\n`)
  const session = await createSession()
  console.log(`Scan this QR code with your phone,`)
  console.log(`then scan ${label}'s QR code on the phone:\n`)
  displayQR(session.pair_url)
  return pollSession(session.session_id)
}

// ── Commands ─────────────────────────────────────────────

async function install() {
  console.log('🧸 FoloToy Debate Plugin Installer\n')

  // Step 1: check prerequisites
  console.log('Checking openclaw...')
  checkOpenClaw()
  console.log('✓ openclaw found\n')

  // Step 2: install plugin if not present
  installPlugin()

  // Step 3: pair first device
  const deviceA = await pairNewDevice('the first device')

  const mqttHost = deviceA.mqtt_host ?? DEFAULT_MQTT_HOST
  const mqttPort = deviceA.mqtt_port ?? DEFAULT_MQTT_PORT

  // Step 4: ask whether to add a second device (enables debate/performance features)
  console.log()
  const addSecond = await ask('Add a second device to enable debate/performance features? (y/n): ')

  if (addSecond.toLowerCase() !== 'y') {
    // Single device — use legacy flat config for full backward compatibility
    console.log('\nWriting configuration (single device)...')
    configSet('channels.folotoy.flow', 'direct')
    configSet('channels.folotoy.toy_sn', deviceA.toy_sn)
    configSet('channels.folotoy.toy_key', deviceA.toy_key)
    configSet('channels.folotoy.mqtt_host', mqttHost)
    configSet('channels.folotoy.mqtt_port', String(mqttPort))

    console.log('\nRestarting gateway...')
    restartGateway()
    console.log('\n\x1b[32m✓ FoloToy plugin installed and configured!\x1b[0m')
    console.log(`  Toy SN: ${deviceA.toy_sn}`)
    console.log(`\nTo add a second device later and enable debate mode, run: folotoy-debate-plugin add-device`)
    return
  }

  // Step 5: collect names & souls for both devices
  console.log('\nLet\'s set up names and personas for both devices.\n')

  const deviceAName = (await ask('Name for the first device (default: A): ')) || 'A'
  const deviceASoul = await ask(`Persona (soul) for "${deviceAName}" — leave blank to use OpenClaw default:\n> `)

  // Step 6: pair second device
  const deviceB = await pairNewDevice('the second device')
  const deviceBName = (await ask(`\nName for the second device (default: B): `)) || 'B'
  const deviceBSoul = await ask(`Persona (soul) for "${deviceBName}" — leave blank to use OpenClaw default:\n> `)

  // Step 7: write multi-device config
  console.log('\nWriting configuration (two devices)...')
  configSet('channels.folotoy.mqtt_host', mqttHost)
  configSet('channels.folotoy.mqtt_port', String(mqttPort))

  configSet('channels.folotoy.device_a_sn', deviceA.toy_sn)
  configSet('channels.folotoy.device_a_key', deviceA.toy_key)
  configSet('channels.folotoy.device_a_name', deviceAName)
  if (deviceASoul) configSet('channels.folotoy.device_a_soul', deviceASoul)

  configSet('channels.folotoy.device_b_sn', deviceB.toy_sn)
  configSet('channels.folotoy.device_b_key', deviceB.toy_key)
  configSet('channels.folotoy.device_b_name', deviceBName)
  if (deviceBSoul) configSet('channels.folotoy.device_b_soul', deviceBSoul)

  // Step 8: restart gateway
  console.log('\nRestarting gateway...')
  restartGateway()

  console.log('\n\x1b[32m✓ FoloToy Debate plugin installed and configured!\x1b[0m')
  console.log(`  Device A: "${deviceAName}" (${deviceA.toy_sn})`)
  console.log(`  Device B: "${deviceBName}" (${deviceB.toy_sn})`)
  console.log()
  console.log('To start a debate, tell either device:')
  console.log('  "我想让你们辩论，辩题是：<your topic>"')
  console.log()
  console.log('To update a persona later:')
  console.log(`  folotoy-debate-plugin set-soul ${deviceAName}`)
  console.log(`  folotoy-debate-plugin set-soul ${deviceBName}`)
}

async function addDevice() {
  console.log('🧸 Add a second FoloToy device\n')
  checkOpenClaw()

  // Check if device A is already configured
  const existingSn = configGet('channels.folotoy.device_a_sn') || configGet('channels.folotoy.toy_sn')
  if (!existingSn) {
    console.error('No existing device found. Run "folotoy-debate-plugin install" first.')
    process.exit(1)
  }

  // Prompt for first device's name/soul if not yet set
  const existingName = configGet('channels.folotoy.device_a_name') || 'A'
  console.log(`Existing device detected: "${existingName}" (${existingSn})\n`)

  const updateFirst = await ask(`Update "${existingName}"'s name or persona? (y/n): `)
  if (updateFirst.toLowerCase() === 'y') {
    const newName = (await ask(`New name for "${existingName}" (leave blank to keep): `)) || existingName
    const newSoul = await ask(`New persona for "${newName}" (leave blank to keep current):\n> `)

    // Migrate legacy toy_sn/toy_key to device_a_* if needed
    const existingKey = configGet('channels.folotoy.device_a_key') || configGet('channels.folotoy.toy_key')
    configSet('channels.folotoy.device_a_sn', existingSn)
    configSet('channels.folotoy.device_a_key', existingKey)
    configSet('channels.folotoy.device_a_name', newName)
    if (newSoul) configSet('channels.folotoy.device_a_soul', newSoul)
  }

  // Pair second device
  const deviceB = await pairNewDevice('the second device')
  const deviceBName = (await ask('\nName for the second device (default: B): ')) || 'B'
  const deviceBSoul = await ask(`Persona for "${deviceBName}" (leave blank for OpenClaw default):\n> `)

  configSet('channels.folotoy.device_b_sn', deviceB.toy_sn)
  configSet('channels.folotoy.device_b_key', deviceB.toy_key)
  configSet('channels.folotoy.device_b_name', deviceBName)
  if (deviceBSoul) configSet('channels.folotoy.device_b_soul', deviceBSoul)

  const mqttHost = deviceB.mqtt_host ?? DEFAULT_MQTT_HOST
  const mqttPort = deviceB.mqtt_port ?? DEFAULT_MQTT_PORT
  configSet('channels.folotoy.mqtt_host', mqttHost)
  configSet('channels.folotoy.mqtt_port', String(mqttPort))

  console.log('\nRestarting gateway...')
  restartGateway()

  console.log('\n\x1b[32m✓ Second device added!\x1b[0m')
  console.log(`  Device B: "${deviceBName}" (${deviceB.toy_sn})`)
}

async function setSoul(deviceNameArg?: string) {
  checkOpenClaw()

  const deviceName = deviceNameArg ?? (await ask('Device name (e.g. A or B): '))
  if (!deviceName) {
    console.error('Device name is required.')
    process.exit(1)
  }

  const slot = deviceName.toUpperCase() === 'B' ||
    configGet('channels.folotoy.device_b_name').toLowerCase() === deviceName.toLowerCase()
    ? 'b'
    : 'a'

  const currentSoul = configGet(`channels.folotoy.device_${slot}_soul`)
  if (currentSoul) console.log(`\nCurrent persona: "${currentSoul}"`)

  const newSoul = await ask(`New persona for "${deviceName}" (leave blank to clear):\n> `)
  configSet(`channels.folotoy.device_${slot}_soul`, newSoul)

  console.log('\nRestarting gateway...')
  restartGateway()

  console.log(`\n\x1b[32m✓ Persona updated for "${deviceName}"\x1b[0m`)
  if (newSoul) {
    console.log(`  "${newSoul}"`)
  } else {
    console.log('  (cleared — will use OpenClaw default)')
  }
}

// ── Main ─────────────────────────────────────────────────

async function main() {
  const command = process.argv[2]
  const arg = process.argv[3]

  switch (command) {
    case 'install':
      await install()
      break
    case 'add-device':
      await addDevice()
      break
    case 'set-soul':
      await setSoul(arg)
      break
    default:
      console.log('Usage:')
      console.log('  folotoy-debate-plugin install            # First-time setup')
      console.log('  folotoy-debate-plugin add-device         # Add a second device')
      console.log('  folotoy-debate-plugin set-soul [name]    # Update a device\'s persona')
      process.exit(command ? 1 : 0)
  }
}

main().catch((err) => {
  console.error(`\n\x1b[31mError:\x1b[0m ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})

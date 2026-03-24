import type { MqttClient } from 'mqtt'
import { buildNotificationTopic } from './mqtt.js'
import type { ScriptLine } from './skills/base.js'

// Chinese TTS: ~4 characters per second, plus a buffer between turns
const CHARS_PER_SECOND = 4
const MIN_PLAY_MS = 3000
const BUFFER_MS = 1500

export type DeviceEntry = {
  name: string
  soul: string
  sn: string
  client: MqttClient
  nextMsgId: number
}

export type PerformanceStatus = 'idle' | 'preparing' | 'playing'

type QueueItem = ScriptLine & { sn: string }

type PerformanceState = {
  status: PerformanceStatus
  skillName: string
  currentTopic: string
  queue: QueueItem[]
  timer?: ReturnType<typeof setTimeout>
}

const states = new Map<string, PerformanceState>()

function getState(accountId: string): PerformanceState {
  if (!states.has(accountId)) {
    states.set(accountId, { status: 'idle', skillName: '', currentTopic: '', queue: [] })
  }
  return states.get(accountId)!
}

function estimatePlayMs(text: string): number {
  return Math.max(MIN_PLAY_MS, Math.ceil(text.length / CHARS_PER_SECOND) * 1000) + BUFFER_MS
}

function pushNotification(device: DeviceEntry, text: string): void {
  const topic = buildNotificationTopic(device.sn)
  const msg = {
    msgId: device.nextMsgId++,
    identifier: 'send_notification',
    outParams: { text },
  }
  device.client.publish(topic, JSON.stringify(msg))
}

/** Start playing a script. Cancels any in-progress performance first. */
export function startPerformance(
  accountId: string,
  skillName: string,
  topic: string,
  lines: ScriptLine[],
  devices: DeviceEntry[]
): void {
  cancelPerformance(accountId)

  const deviceMap = new Map(devices.map((d) => [d.name, d]))
  const queue: QueueItem[] = lines
    .filter((line) => deviceMap.has(line.deviceName))
    .map((line) => ({ ...line, sn: deviceMap.get(line.deviceName)!.sn }))

  const state = getState(accountId)
  state.status = 'playing'
  state.skillName = skillName
  state.currentTopic = topic
  state.queue = queue

  scheduleNext(accountId, devices, 0)
}

function scheduleNext(accountId: string, devices: DeviceEntry[], index: number): void {
  const state = getState(accountId)
  if (state.status !== 'playing' || index >= state.queue.length) {
    state.status = 'idle'
    return
  }

  const item = state.queue[index]!
  const device = devices.find((d) => d.name === item.deviceName)
  if (!device) {
    scheduleNext(accountId, devices, index + 1)
    return
  }

  pushNotification(device, item.text)

  const delay = estimatePlayMs(item.text)
  state.timer = setTimeout(() => {
    scheduleNext(accountId, devices, index + 1)
  }, delay)
}

/** Cancel current performance, clear queue and timer */
export function cancelPerformance(accountId: string): void {
  const state = getState(accountId)
  if (state.timer !== undefined) {
    clearTimeout(state.timer)
    state.timer = undefined
  }
  state.status = 'idle'
  state.queue = []
}

export function isPlaying(accountId: string): boolean {
  return getState(accountId).status !== 'idle'
}

export function getCurrentPerformanceInfo(accountId: string): { skillName: string; topic: string } {
  const state = getState(accountId)
  return { skillName: state.skillName, topic: state.currentTopic }
}

export function setPreparing(accountId: string): void {
  getState(accountId).status = 'preparing'
}

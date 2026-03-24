import type { OpenClawPluginApi, ChannelPlugin, PluginRuntime } from 'openclaw/plugin-sdk/core'
import {
  resolveCredentials,
  createMqttClient,
  buildInboundTopic,
  buildOutboundTopic,
  buildNotificationTopic,
} from './mqtt.js'
import { pickSoothingReply } from './soothing.js'
import {
  DEFAULT_MQTT_HOST,
  DEFAULT_MQTT_PORT,
  DEFAULT_SUMMARY_ENABLED,
  DEFAULT_SUMMARY_MAX_CHARS,
  getDeviceSpecs,
  specToPluginConfig,
} from './config.js'
import type { FlatChannelConfig } from './config.js'
import { detectSkillIntent, classifyInterruptIntent } from './skills/registry.js'
import { debateSkill } from './skills/debate.js'
import type { ScriptSkill } from './skills/base.js'
import {
  startPerformance,
  cancelPerformance,
  isPlaying,
  getCurrentPerformanceInfo,
  setPreparing,
} from './performance.js'
import type { DeviceEntry } from './performance.js'

type InboundMessage = {
  msgId: number
  identifier: 'chat_input'
  inputParams: { text: string; recording_id: number }
}

type OutboundMessage = {
  msgId: number
  identifier: 'chat_output'
  outParams: { content: string; recording_id: number; order: number; is_finished: boolean }
}

type NotificationMessage = {
  msgId: number
  identifier: 'send_notification'
  outParams: { text: string }
}

// Per-account device entries (accountId → list of connected devices)
const accountDevices = new Map<string, DeviceEntry[]>()

// Subagent runtime, set at plugin registration
let subagentRuntime: PluginRuntime['subagent'] | undefined

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Send a single-shot reply to a device and close the interaction */
function sendDirectReply(device: DeviceEntry, msgId: number, recordingId: number, text: string): void {
  const topic = buildOutboundTopic(device.sn)
  const contentMsg: OutboundMessage = {
    msgId,
    identifier: 'chat_output',
    outParams: { content: text, recording_id: recordingId, order: 1, is_finished: false },
  }
  device.client.publish(topic, JSON.stringify(contentMsg))
  const finishMsg: OutboundMessage = {
    msgId,
    identifier: 'chat_output',
    outParams: { content: '', recording_id: recordingId, order: 2, is_finished: true },
  }
  device.client.publish(topic, JSON.stringify(finishMsg))
}

/** Generate a script via subagent and launch the performance */
async function launchPerformance(
  subagent: PluginRuntime['subagent'],
  skill: ScriptSkill,
  topic: string,
  devices: DeviceEntry[],
  accountId: string,
  log: { warn?: (msg: string) => void; error?: (msg: string) => void } | undefined
): Promise<void> {
  setPreparing(accountId)

  const [deviceA, deviceB] = devices
  if (!deviceA || !deviceB) {
    cancelPerformance(accountId)
    return
  }

  const sessionKey = `performance-script-${accountId}-${Date.now()}`
  const prompt = skill.buildPrompt(
    { name: deviceA.name, soul: deviceA.soul },
    { name: deviceB.name, soul: deviceB.soul },
    topic
  )

  try {
    const { runId } = await subagent.run({ sessionKey, message: prompt, deliver: false })
    const result = await subagent.waitForRun({ runId, timeoutMs: 60_000 })
    if (result.status !== 'ok') {
      log?.warn?.('Script generation did not complete successfully')
      cancelPerformance(accountId)
      return
    }

    const { messages } = await subagent.getSessionMessages({ sessionKey, limit: 1 })
    const lastMsg = messages[messages.length - 1] as { content?: string; text?: string } | undefined
    const responseText = lastMsg?.content ?? lastMsg?.text ?? ''
    const lines = skill.parseScript(responseText)

    if (lines.length === 0) {
      log?.warn?.('Script generation returned empty result — check AI response format')
      cancelPerformance(accountId)
      return
    }

    startPerformance(accountId, skill.name, topic, lines, devices)
  } catch (err) {
    log?.error?.(`Script generation failed: ${String(err)}`)
    cancelPerformance(accountId)
  } finally {
    await subagent.deleteSession({ sessionKey }).catch(() => {})
  }
}

// ── Channel plugin ────────────────────────────────────────────────────────────

const folotoyChannel: ChannelPlugin<FlatChannelConfig> = {
  id: 'folotoy',
  meta: {
    id: 'folotoy',
    label: 'FoloToy',
    selectionLabel: 'FoloToy',
    docsPath: '/channels/folotoy',
    blurb: 'Empower your FoloToy with OpenClaw AI capabilities.',
  },
  capabilities: {
    chatTypes: ['direct'],
  },
  configSchema: {
    schema: {
      type: 'object',
      properties: {
        // Shared MQTT
        mqtt_host: { type: 'string', default: DEFAULT_MQTT_HOST },
        mqtt_port: { type: 'number', default: DEFAULT_MQTT_PORT },
        // Device A
        device_a_sn: { type: 'string' },
        device_a_key: { type: 'string' },
        device_a_name: { type: 'string', default: 'A' },
        device_a_soul: { type: 'string' },
        // Device B
        device_b_sn: { type: 'string' },
        device_b_key: { type: 'string' },
        device_b_name: { type: 'string', default: 'B' },
        device_b_soul: { type: 'string' },
        // Summary
        summary_enabled: { type: 'boolean', default: DEFAULT_SUMMARY_ENABLED },
        summary_max_chars: { type: 'number', default: DEFAULT_SUMMARY_MAX_CHARS },
        // Legacy single-device fields
        flow: { type: 'string', enum: ['direct', 'api'], default: 'direct' },
        toy_sn: { type: 'string' },
        toy_key: { type: 'string' },
        api_url: { type: 'string', default: 'https://api.folotoy.cn' },
        api_key: { type: 'string' },
      },
    },
    uiHints: {
      mqtt_host: { label: 'MQTT Host', placeholder: DEFAULT_MQTT_HOST },
      mqtt_port: { label: 'MQTT Port' },
      device_a_sn: { label: 'Device A — SN' },
      device_a_key: { label: 'Device A — Key', sensitive: true },
      device_a_name: { label: 'Device A — Name' },
      device_a_soul: { label: 'Device A — Persona (Soul)' },
      device_b_sn: { label: 'Device B — SN' },
      device_b_key: { label: 'Device B — Key', sensitive: true },
      device_b_name: { label: 'Device B — Name' },
      device_b_soul: { label: 'Device B — Persona (Soul)' },
      summary_enabled: { label: 'Enable Summary' },
      summary_max_chars: { label: 'Summary Max Characters' },
      flow: { label: 'Auth Flow (Legacy)' },
      toy_sn: { label: 'Toy SN (Legacy)' },
      toy_key: { label: 'Toy Key (Legacy)', sensitive: true },
      api_url: { label: 'API URL (Legacy)', placeholder: 'https://api.folotoy.cn' },
      api_key: { label: 'API Key (Legacy)', sensitive: true },
    },
  },
  config: {
    listAccountIds: (cfg) => {
      const folotoy = (cfg as Record<string, unknown> & { channels?: { folotoy?: FlatChannelConfig } })
        .channels?.folotoy
      if (!folotoy) return []
      return getDeviceSpecs(folotoy).length > 0 ? ['default'] : []
    },
    resolveAccount: (cfg, _accountId) => {
      const folotoy = (cfg as Record<string, unknown> & { channels?: { folotoy?: FlatChannelConfig } })
        .channels?.folotoy
      return folotoy ?? ({} as FlatChannelConfig)
    },
  },
  gateway: {
    startAccount: async (ctx) => {
      const { account, cfg, accountId, abortSignal, channelRuntime, log } = ctx

      if (!channelRuntime) {
        log?.warn?.('channelRuntime not available — skipping MQTT connection')
        return
      }

      const specs = getDeviceSpecs(account)
      if (specs.length === 0) {
        log?.warn?.('No devices configured — skipping MQTT connection')
        return
      }

      const summaryEnabled = account.summary_enabled ?? DEFAULT_SUMMARY_ENABLED
      const summaryMaxChars = account.summary_max_chars ?? DEFAULT_SUMMARY_MAX_CHARS

      // Connect all configured devices
      const devices: DeviceEntry[] = []
      for (const spec of specs) {
        const pluginConfig = specToPluginConfig(spec, account)
        log?.info?.(`Connecting device "${spec.name}" (${spec.sn}) to MQTT...`)
        const credentials = await resolveCredentials(pluginConfig)
        const client = await createMqttClient(pluginConfig, credentials)
        devices.push({ name: spec.name, soul: spec.soul, sn: spec.sn, client, nextMsgId: 1 })
        log?.info?.(`Device "${spec.name}" connected`)
      }

      accountDevices.set(accountId, devices)

      // ── Message handler (shared logic, per-device closure) ──────────────────
      const handleMessage = async (senderDevice: DeviceEntry, msg: InboundMessage) => {
        const { msgId, inputParams: { text, recording_id } } = msg

        // ── Case 1: Interrupt an in-progress performance ──
        if (isPlaying(accountId)) {
          cancelPerformance(accountId)
          const intent = classifyInterruptIntent(text)

          if (intent === 'new_topic') {
            const skillResult = detectSkillIntent(text)
            const newTopic = skillResult?.topic ?? getCurrentPerformanceInfo(accountId).topic
            const skill = skillResult?.skill ?? debateSkill
            if (subagentRuntime && devices.length >= 2) {
              sendDirectReply(senderDevice, msgId, recording_id, skill.soothingOnNewTopic(newTopic))
              void launchPerformance(subagentRuntime, skill, newTopic, devices, accountId, log)
            } else {
              await runNormalChat(senderDevice, msg)
            }
            return
          }

          if (intent === 'exit') {
            sendDirectReply(senderDevice, msgId, recording_id, debateSkill.soothingOnExit())
            return
          }

          // intent === 'chat' → fall through to normal chat
          await runNormalChat(senderDevice, msg)
          return
        }

        // ── Case 2: Skill trigger (debate etc.) — only if 2 devices configured ──
        if (subagentRuntime && devices.length >= 2) {
          const skillResult = detectSkillIntent(text)
          if (skillResult) {
            const { skill, topic } = skillResult
            sendDirectReply(senderDevice, msgId, recording_id, skill.soothingOnStart(topic))
            void launchPerformance(subagentRuntime, skill, topic, devices, accountId, log)
            return
          }
        }

        // ── Case 3: Normal chat ──
        await runNormalChat(senderDevice, msg)
      }

      // ── Normal chat dispatcher (original flow) ──────────────────────────────
      const runNormalChat = async (device: DeviceEntry, msg: InboundMessage) => {
        const { msgId, inputParams: { text, recording_id } } = msg
        const outboundTopic = buildOutboundTopic(device.sn)
        let order = 1

        // Immediate soothing acknowledgment
        const soothingMsg: OutboundMessage = {
          msgId,
          identifier: 'chat_output',
          outParams: { content: pickSoothingReply(text), recording_id, order, is_finished: false },
        }
        device.client.publish(outboundTopic, JSON.stringify(soothingMsg))

        const inboundCtx = channelRuntime.reply.finalizeInboundContext({
          Body: text,
          From: device.sn,
          To: device.sn,
          SessionKey: `folotoy-${accountId}-${device.sn}`,
          AccountId: accountId,
          Provider: 'folotoy',
        })

        const replyChunks: string[] = []
        try {
          await channelRuntime.reply.dispatchReplyWithBufferedBlockDispatcher({
            ctx: inboundCtx,
            cfg,
            dispatcherOptions: {
              deliver: async (replyPayload) => {
                if (!replyPayload.text) return
                replyChunks.push(replyPayload.text)
              },
              onError: (err) => log?.error?.(`Dispatch error: ${String(err)}`),
            },
          })

          let finalText = replyChunks.join('')

          // Summarize if enabled and text exceeds threshold
          if (summaryEnabled && subagentRuntime && finalText.length > summaryMaxChars) {
            try {
              const sessionKey = `folotoy-summary-${accountId}-${Date.now()}`
              const { runId } = await subagentRuntime.run({
                sessionKey,
                message: [
                  `You are an assistant that summarizes texts concisely while keeping the most important information.`,
                  `Summarize the text to approximately ${summaryMaxChars} characters.`,
                  `Maintain the original tone and style. Reply only with the summary, without additional explanations.`,
                  ``,
                  `<text_to_summarize>`,
                  finalText,
                  `</text_to_summarize>`,
                ].join('\n'),
                deliver: false,
              })
              const result = await subagentRuntime.waitForRun({ runId, timeoutMs: 30_000 })
              if (result.status === 'ok') {
                const { messages } = await subagentRuntime.getSessionMessages({ sessionKey, limit: 1 })
                const lastMsg = messages[messages.length - 1] as { content?: string; text?: string } | undefined
                const summaryText = lastMsg?.content ?? lastMsg?.text
                if (summaryText) finalText = summaryText
              }
              await subagentRuntime.deleteSession({ sessionKey }).catch(() => {})
            } catch (err) {
              log?.warn?.(`Summary failed, truncating: ${String(err)}`)
              finalText = `${finalText.slice(0, summaryMaxChars - 3)}...`
            }
          }

          if (finalText) {
            order++
            const outMsg: OutboundMessage = {
              msgId,
              identifier: 'chat_output',
              outParams: { content: finalText, recording_id, order, is_finished: false },
            }
            device.client.publish(outboundTopic, JSON.stringify(outMsg))
          }
        } finally {
          order++
          const finishMsg: OutboundMessage = {
            msgId,
            identifier: 'chat_output',
            outParams: { content: '', recording_id, order, is_finished: true },
          }
          device.client.publish(outboundTopic, JSON.stringify(finishMsg))
        }
      }

      // Subscribe each device to its inbound topic
      for (const device of devices) {
        const inboundTopic = buildInboundTopic(device.sn)
        device.client.subscribe(inboundTopic, (err) => {
          if (err) log?.error?.(`Failed to subscribe "${device.name}": ${err.message}`)
          else log?.info?.(`"${device.name}" subscribed to ${inboundTopic}`)
        })

        device.client.on('message', (_topic, payload) => {
          let msg: InboundMessage
          try {
            msg = JSON.parse(payload.toString()) as InboundMessage
          } catch {
            return
          }
          if (msg.identifier !== 'chat_input' || typeof msg.inputParams?.text !== 'string') return
          void handleMessage(device, msg)
        })
      }

      // Keep alive until aborted
      return new Promise<void>((resolve) => {
        abortSignal.addEventListener('abort', () => {
          accountDevices.delete(accountId)
          cancelPerformance(accountId)
          for (const device of devices) device.client.end()
          log?.info?.('All MQTT clients disconnected')
          resolve()
        })
      })
    },

    stopAccount: async (_ctx) => {
      // cleanup handled by abortSignal in startAccount
    },
  },

  outbound: {
    deliveryMode: 'direct',
    sendText: async ({ text, accountId }) => {
      const key = accountId ?? 'default'
      const devices = accountDevices.get(key)
      const device = devices?.[0]
      if (!device) throw new Error(`No active MQTT client for account "${key}"`)

      const outboundTopic = buildOutboundTopic(device.sn)
      const msgId = device.nextMsgId++
      const outMsg = {
        msgId,
        identifier: 'chat_output' as const,
        outParams: { content: text },
      }
      device.client.publish(outboundTopic, JSON.stringify(outMsg))
      return { channel: 'folotoy', messageId: String(msgId) }
    },
  },
}

export function sendNotification({ text, accountId }: { text: string; accountId?: string }) {
  const key = accountId ?? 'default'
  const devices = accountDevices.get(key)
  const device = devices?.[0]
  if (!device) throw new Error(`No active MQTT client for account "${key}"`)

  const notificationTopic = buildNotificationTopic(device.sn)
  const msgId = device.nextMsgId++
  const notifMsg: NotificationMessage = {
    msgId,
    identifier: 'send_notification',
    outParams: { text },
  }
  device.client.publish(notificationTopic, JSON.stringify(notifMsg))
  return { channel: 'folotoy', messageId: String(msgId) }
}

export default (api: OpenClawPluginApi) => {
  subagentRuntime = api.runtime.subagent
  api.registerChannel({ plugin: folotoyChannel })
}

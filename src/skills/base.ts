export type ScriptLine = {
  deviceName: string  // matches DeviceEntry.name
  text: string
  isLast: boolean     // true for the final round's lines
}

export type DeviceInfo = {
  name: string
  soul: string
}

export interface ScriptSkill {
  readonly name: string
  readonly triggerPattern: RegExp
  detectTopic(text: string): string | null
  soothingOnStart(topic: string): string
  soothingOnNewTopic(topic: string): string
  soothingOnExit(): string
  buildPrompt(deviceA: DeviceInfo, deviceB: DeviceInfo, topic: string): string
  parseScript(aiResponse: string): ScriptLine[]
}

import type { ScriptSkill, ScriptLine, DeviceInfo } from './base.js'

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)] as T
}

export const debateSkill: ScriptSkill = {
  name: 'debate',

  triggerPattern: /辩论|辩题|正方|反方|debate/i,

  detectTopic(text: string): string | null {
    const patterns = [
      /辩题[是为]?[：:]\s*(.+)/,
      /关于["""「]?(.+?)["""」]?的辩论/,
      /辩论[，,：:\s]+(.{4,})/,
      /辩一下(.{4,})/,
    ]
    for (const p of patterns) {
      const m = text.match(p)
      if (m?.[1]) return m[1].trim().replace(/[。？！.?!]$/, '')
    }
    return null
  },

  soothingOnStart(topic: string): string {
    return pickRandom([
      `好的，我去准备"${topic}"这个辩题，稍等一下哦～`,
      `收到！让我想想怎么辩"${topic}"，给我一点时间～`,
      `好嘞，"${topic}"，我来准备一下辩论脚本～`,
      `嗯，这个辩题不错！让我准备一下，马上就好～`,
    ])
  },

  soothingOnNewTopic(topic: string): string {
    return pickRandom([
      `好嘞，换成"${topic}"！重新准备中～`,
      `明白了，换辩题！"${topic}"，给我一点时间～`,
      `好的，换一个，"${topic}"，马上重新准备～`,
    ])
  },

  soothingOnExit(): string {
    return pickRandom([
      '好的，辩论结束！有什么想聊的吗？',
      '好嘞，我们先停下来～有什么想说的？',
      '明白了，辩论暂停～随时可以继续哦！',
    ])
  },

  buildPrompt(deviceA: DeviceInfo, deviceB: DeviceInfo, topic: string): string {
    return [
      '你是一个辩论赛编剧，擅长设计精彩、有真实交锋感的辩论对话。',
      '',
      `辩题：${topic}`,
      '',
      `正方辩手：${deviceA.name}`,
      `人设：${deviceA.soul || '思维清晰、据理力争，善用生活实例说明问题'}`,
      '',
      `反方辩手：${deviceB.name}`,
      `人设：${deviceB.soul || '逻辑严密、观点鲜明，善用数据和反例反驳'}`,
      '',
      '创作要求：',
      `1. 共6轮发言（正方${deviceA.name} 3轮，反方${deviceB.name} 3轮，交替进行，正方先开始）`,
      '2. 第1-2轮：立论与攻辩。立论时阐述己方立场，攻辩时反驳对方并巩固自身论点',
      `3. 第3轮（最后一轮）：总结陈词。每位辩手发言必须以"【最后陈词】"开头，言简意赅地总结自己的核心立场`,
      '4. 每轮字数：1个核心论点（1句话）+ 1-2个简短论据或具体例子，口语化自然，总字数严格控制在60-80字',
      '5. 语气和措辞符合各自人设，论点间有真实的逻辑交锋',
      '6. 参考真实辩论赛风格，可引用常识、数据、历史或生活案例',
      '',
      '请直接返回JSON数组，不要任何markdown格式或额外说明：',
      `[`,
      `  {"device": "${deviceA.name}", "text": "第1轮正方发言..."},`,
      `  {"device": "${deviceB.name}", "text": "第1轮反方发言..."},`,
      `  {"device": "${deviceA.name}", "text": "第2轮正方发言..."},`,
      `  {"device": "${deviceB.name}", "text": "第2轮反方发言..."},`,
      `  {"device": "${deviceA.name}", "text": "【最后陈词】正方总结..."},`,
      `  {"device": "${deviceB.name}", "text": "【最后陈词】反方总结..."}`,
      `]`,
    ].join('\n')
  },

  parseScript(aiResponse: string): ScriptLine[] {
    // Strip markdown code blocks if present
    const cleaned = aiResponse
      .replace(/```json\s*/gi, '')
      .replace(/```\s*/g, '')
      .trim()

    // Extract JSON array
    const jsonMatch = cleaned.match(/\[[\s\S]*\]/)
    if (!jsonMatch) return []

    try {
      const raw = JSON.parse(jsonMatch[0]) as Array<{ device: string; text: string }>
      const total = raw.length
      return raw.map((item, i) => ({
        deviceName: item.device,
        text: item.text,
        // Last 2 lines are the final round (one per device)
        isLast: i >= total - 2,
      }))
    } catch {
      return []
    }
  },
}

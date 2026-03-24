import { debateSkill } from './debate.js'
import type { ScriptSkill } from './base.js'

// Register skills here to enable them. Add new skills (manzai, standup, theater...) in the future.
const REGISTERED_SKILLS: ScriptSkill[] = [
  debateSkill,
]

/** Returns the matching skill and extracted topic, or null if no skill triggered */
export function detectSkillIntent(text: string): { skill: ScriptSkill; topic: string } | null {
  for (const skill of REGISTERED_SKILLS) {
    if (skill.triggerPattern.test(text)) {
      const topic = skill.detectTopic(text)
      if (topic) return { skill, topic }
    }
  }
  return null
}

/**
 * Classify intent when a user speaks during an active performance.
 * Uses keyword matching for speed — no AI call needed.
 */
export function classifyInterruptIntent(text: string): 'new_topic' | 'exit' | 'chat' {
  if (/退出|结束|不要了|停一下|算了|不辩了|不要辩了|停止/.test(text)) return 'exit'
  if (/辩论|辩题/.test(text)) return 'new_topic'
  return 'chat'
}

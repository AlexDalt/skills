import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const skillPath = 'skills/productivity/catchup/SKILL.md'
const description = 'Catch up across projects on this OpenCode server (default 4h)'

test('OpenCode exposes a plan command with arguments kept out of shell templates', () => {
  const command = read('.opencode/commands/catchup.md')
  assert.ok(command.includes(`description: ${description}`))
  assert.match(command, /^agent: plan$/m)
  assert.match(command, /\bcatchup\b/)
  assert.match(command, /append/i)
  assert.ok(!command.includes('!`'))
})

test('catchup is published and discoverable as a user-invoked productivity skill', () => {
  const skill = read(skillPath)
  assert.match(skill, /^name: catchup$/m)
  assert.ok(skill.includes(`description: ${description}`))
  assert.match(skill, /^disable-model-invocation: true$/m)
  assert.match(read('skills/productivity/catchup/agents/openai.yaml'), /allow_implicit_invocation: false/)
  assert.ok(JSON.parse(read('.claude-plugin/plugin.json')).skills.includes('./skills/productivity/catchup'))
  assert.ok(read('README.md').includes(`(./${skillPath})`))
  assert.ok(read('skills/productivity/README.md').includes('(./catchup/SKILL.md)'))
  assert.match(read('skills/engineering/auto-route/SKILL.md'), /`\/catchup`/)
  const docs = read('docs/productivity/catchup.md')
  for (const heading of ['What it does', 'When to reach for it', 'Common questions', "It's working if", 'Where it fits']) {
    assert.ok(docs.includes(`## ${heading}\n`), heading)
  }
})

test('the briefing prompt specifies read-only collection and reporting boundaries', () => {
  const skill = read(skillPath)
  for (const literal of [
    'since last',
    'opencode api',
    '/api/session?parentID=null&order=desc&limit=50',
    '/api/session/active',
    'cursor.next',
    '/api/form',
    '/api/permission/request',
    'location[directory]',
    '/api/session/{sessionID}/message?order=desc&limit=8',
    'type=user',
  ]) assert.ok(skill.includes(literal), literal)
  const groups = ['Needs you', 'Failed or interrupted', 'Ready to review', 'Running', 'Unclear']
  let last = -1
  for (const group of groups) {
    const index = skill.indexOf(group)
    assert.ok(index > last, group)
    last = index
  }
})

test('an old inactive session can still have a pending request', () => {
  const skill = read(skillPath)
  assert.match(skill, /every discovered directory/i)
  assert.match(skill, /even if.*no (recent|candidate|in-window)/i)
  assert.match(skill, /pending.*include.*regardless of age/i)
  assert.match(skill, /unchecked.*incomplete coverage/i)
})

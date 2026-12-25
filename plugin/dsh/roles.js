/** Host handoff aliases. Durable reviewer storage stays in task_state.py. */
export function handoffRole(role) {
  if (role === 'developer') return 'implementer'
  if (role === 'code-reviewer') return 'implementation-reviewer'
  return role
}

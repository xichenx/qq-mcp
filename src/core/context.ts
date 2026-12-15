import { browserRoot, expectedAccount, profileName, type Profiles } from './profiles.js'
import type { Result } from './contracts.js'
import type { Bind } from './registry.js'

export type Exclusive = (profile: string | undefined, run: (id: string) => Promise<Result>) => Promise<Result>
const busy = new Set<string>()

// Shared by all servers in a process, including independent HTTP sessions and timer ticks.
export async function withAccountLock(run: () => Promise<Result>): Promise<Result> {
  const key = browserRoot()
  if (busy.has(key)) return { status: 'busy' }
  busy.add(key)
  try { return await run() } finally { busy.delete(key) }
}

export function accountContext(accounts: Profiles, pending?: () => Result | undefined) {
  function select(profile: string | undefined, run: () => Promise<Result>) {
    return accounts.run(profile, async () => {
      const result = await run()
      return accounts.multiple ? { ...result, profile: profileName() } : result
    })
  }
  const exclusive: Exclusive = (profile, run) => select(profile, async () => {
    const login = pending?.()
    if (login) return login
    const id = expectedAccount()
    return id ? withAccountLock(() => run(id)) : { status: 'account_required' }
  })
  // Local grants remain accessible during a running job so revocation can interrupt it.
  const selected: Bind = handler => args => {
    const { profile, ...rest } = args as typeof args & { profile?: string }
    return select(profile, () => handler(rest as typeof args))
  }
  return { exclusive, selected }
}

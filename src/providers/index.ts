import { runAlbum } from './playwright/albums.js'
import { prepareBlog } from './playwright/blog.js'
import { runFeed } from './playwright/feed.js'
import { runInteraction } from './playwright/interaction.js'
import { journal } from './android/journal.js'
import { publish } from '../publish.js'
import { withSession } from './playwright/qzone.js'
import { readRecent } from './playwright/recent.js'
import { runRepost } from './playwright/repost.js'

import type { Task, SessionHandler } from '../core/contracts.js'
import { currentLogin } from './playwright/scan.js'

export const providers = {
  runAlbum, runFeed, runInteraction, runRepost, readRecent, journal, publish,
  pendingLogin: () => currentLogin().pending ? currentLogin().status() : undefined,
  withSession: (run: SessionHandler) => withSession(run),
  publishBlog: (task: Task) => publish(task, { session: run => withSession(run, prepareBlog) })
}
export type Providers = typeof providers

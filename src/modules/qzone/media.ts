import type { Options } from '../../core/contracts.js'
import { realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, relative, resolve } from 'node:path'

export async function mediaFiles({ photos = [], video }: Options, root = process.env.QZONE_MEDIA_DIR) {
  if (!video && !photos.length) return []
  if (!root || !isAbsolute(root) || (video && photos.length) || photos.length > 9) {
    throw Error('invalid media configuration')
  }
  const dir = await realpath(root)
  const allowed = video ? ['.mp4', '.mov'] : ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']
  const files: string[] = []
  for (const name of video ? [video] : photos) {
    const file = await realpath(resolve(dir, name))
    const path = relative(dir, file)
    if (path.startsWith('..') || isAbsolute(path) || !allowed.includes(extname(file).toLowerCase())) {
      throw Error('invalid media path or extension')
    }
    const info = await stat(file)
    if (!info.isFile() || !info.size || files.includes(file)) throw Error('invalid media file')
    files.push(file)
  }
  return files
}

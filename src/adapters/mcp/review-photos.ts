import { createHash } from 'node:crypto'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { mediaFiles } from '../../modules/qzone/media.js'

export const selection = z.array(z.union([z.number().int().min(0).max(8),
  z.string().max(600000).regex(/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/)])).max(9)
export type Selection = z.infer<typeof selection>
export const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const decode = { limitInputPixels: 40_000_000, failOn: 'error' as const }

async function readPhoto(path: string) {
  const file = await open(path, 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw Error('invalid size')
    return await file.readFile()
  } finally { await file.close() }
}

// Keep paths and original bytes on the execution host. Preview only static images.
export async function previewPhotos(photos: string[] = [], root?: string) {
  const hashes: string[] = []
  const thumbnails: string[] = []
  for (const path of await mediaFiles({ photos }, root)) {
    const { default: sharp } = await import('sharp')
    const bytes = await readPhoto(path)
    const image = sharp(bytes, decode)
    const { format, pages } = await image.metadata()
    if (!['png', 'jpeg', 'webp'].includes(format) || (pages ?? 1) !== 1) throw Error('invalid format')
    const thumb = await image.rotate().resize(480, 480, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' }).jpeg({ quality: 78 }).toBuffer()
    thumbnails.push('data:image/jpeg;base64,' + thumb.toString('base64'))
    hashes.push(digest(bytes))
  }
  return { hashes, thumbnails }
}

// Publish from private snapshots so a changed file cannot replace a reviewed photo.
export async function stagePhotos(photos: string[], hashes: string[], order: Selection, root?: string) {
  if (new Set(order).size !== order.length || order.reduce<number>((n, x) => n + (typeof x === 'string' ? x.length : 0), 0) > 2000000) {
    throw Error('invalid selection')
  }
  const dir = await mkdtemp(join(tmpdir(), 'qq-review-'))
  const cleanup = () => rm(dir, { recursive: true, force: true })
  const names: string[] = []
  try {
    for (const item of order) {
      let bytes: Buffer
      let extension = 'jpg'
      if (typeof item === 'number') {
        if (!photos[item] || !hashes[item]) throw Error('invalid reference')
        const [path] = await mediaFiles({ photos: [photos[item]] }, root)
        bytes = await readPhoto(path)
        if (digest(bytes) !== hashes[item]) throw Error('image changed')
        extension = path.split('.').pop()!.toLowerCase()
      } else {
        const { default: sharp } = await import('sharp')
        const image = sharp(Buffer.from(item.split(',')[1], 'base64'), { ...decode, limitInputPixels: 1600 * 1600 })
        if ((await image.metadata()).format !== 'jpeg') throw Error('invalid upload')
        bytes = await image.rotate().jpeg({ quality: 92 }).toBuffer()
      }
      const name = names.length + '.' + extension
      await writeFile(join(dir, name), bytes, { flag: 'wx', mode: 0o600 })
      names.push(name)
    }
    return { dir, names, cleanup }
  } catch (error) { await cleanup(); throw error }
}

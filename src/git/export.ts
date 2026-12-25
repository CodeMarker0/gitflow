import { open, realpath } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import type { Git } from './cli'

// A save dialog may have been open for minutes while another application
// created the chosen file. Exclusive creation also refuses existing symlinks.
export async function savePatch(g: Git, path: string, contents: Buffer) {
  const destination = join(await realpath(dirname(path)), basename(path))
  const refuse = () => Error(g.t('Choose a new patch file. Existing files and Git metadata are protected.'))
  if (destination.split(sep).some((part) => /^\.git[. ]*$/i.test(part))) throw refuse()
  const file = await open(destination, 'wx', 0o600).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'EEXIST') throw refuse()
    throw e
  })
  try {
    await file.writeFile(contents)
  } finally {
    await file.close()
  }
}

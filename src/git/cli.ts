import { translate, type Locale, type Message } from '../i18n'
import { spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'

export class GitError extends Error {
  constructor(
    message: string,
    public code: number
  ) {
    super(message)
  }
}
export class TooLarge extends Error {}
let running = 0
const queue = new Set<() => void>()
async function slot(locale: Locale, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (running < 6) {
    running++
    return
  }
  if (queue.size > 100) throw Error(translate(locale, 'Git queue full'))
  await new Promise<void>((done, reject) => {
    const cancel = () => {
      queue.delete(begin)
      reject(signal?.reason)
    }
    const begin = () => {
      signal?.removeEventListener('abort', cancel)
      done()
    }
    queue.add(begin)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}
function release() {
  const next = queue.values().next().value
  if (next) {
    queue.delete(next)
    next()
  } else running--
}

type Options = {
  signal?: AbortSignal
  input?: string | Buffer
  max?: number
  ok?: number[]
  write?: boolean
  env?: NodeJS.ProcessEnv
}
export class Git {
  constructor(
    public cwd: string,
    public bin = 'git',
    public locale: Locale = 'en'
  ) {}
  t(message: Message, ...args: (string | number)[]) {
    return translate(this.locale, message, ...args)
  }
  async *stream(args: string[], opt: Options = {}) {
    await slot(this.locale, opt.signal)
    try {
      opt.signal?.throwIfAborted()
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_NO_LAZY_FETCH: '1',
        GIT_PAGER: 'cat',
        LC_ALL: 'C',
        ...opt.env,
      }
      for (const key of [
        'GIT_DIR',
        'GIT_INDEX_FILE',
        'GIT_WORK_TREE',
        'GIT_COMMON_DIR',
        'GIT_OBJECT_DIRECTORY',
      ])
        delete env[key]
      const child = spawn(
        this.bin,
        [
          '--no-pager',
          '--no-replace-objects',
          '--literal-pathspecs',
          ...(opt.write ? [] : ['--no-optional-locks', '-c', 'core.fsmonitor=false']),
          '-c',
          'color.ui=false',
          '-c',
          'log.showSignature=false',
          ...args,
        ],
        { cwd: this.cwd, env, windowsHide: true, shell: false, stdio: 'pipe' }
      )
      const cancel = () => {
        if (child.exitCode === null) child.kill()
      }
      opt.signal?.addEventListener('abort', cancel, { once: true })
      let stderr = '',
        error: Error | undefined
      child.stderr.setEncoding('utf8').on('data', (v) => {
        if (stderr.length < 4096) stderr += v
      })
      child.stdin.on('error', () => {}).end(opt.input)
      const result = new Promise<number>((done) => {
        child.on('error', (e) => {
          error = e
        })
        child.once('close', (code) => done(code ?? -1))
      })
      try {
        for await (const chunk of child.stdout) {
          opt.signal?.throwIfAborted()
          yield chunk as Buffer
        }
        const code = await result
        opt.signal?.throwIfAborted()
        if (error)
          throw Error(
            this.t('Cannot start Git. Check git.path and repository permissions.') + ' ' + error.message
          )
        if (code !== 0 && !opt.ok?.includes(code))
          throw new GitError(stderr.trim() || this.t('Git exited with code {0}', code), code)
      } finally {
        opt.signal?.removeEventListener('abort', cancel)
        cancel()
        await result
      }
    } finally {
      release()
    }
  }
  async bytes(args: string[], opt: Options = {}) {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of this.stream(args, opt)) {
      size += chunk.length
      if (size > (opt.max ?? 32 * 1024 * 1024))
        throw new TooLarge(this.t('Output exceeds the size limit. Narrow the selection.'))
      chunks.push(chunk)
    }
    return Buffer.concat(chunks, size)
  }
  async run(args: string[], opt: Options = {}) {
    return (await this.bytes(args, opt)).toString('utf8')
  }
  async line(args: string[], opt: Options = {}) {
    return (await this.run(args, opt)).replace(/\r?\n$/, '')
  }
  async checkRoot() {
    const root = await this.line(['rev-parse', '--show-toplevel'])
    if ((await realpath(resolve(root))) !== (await realpath(this.cwd)))
      throw Error(this.t('Repository root changed'))
  }
  async *records(args: string[], count: number, signal?: AbortSignal) {
    // Keep slices while a field spans chunks. Concatenating the entire previous
    // buffer for every read makes multi-megabyte messages quadratic.
    let fragments: Buffer[] = [],
      size = 0,
      fields: string[] = []
    for await (const chunk of this.stream(args, { signal })) {
      let start = 0
      while (start < chunk.length) {
        const end = chunk.indexOf(0, start)
        size += (end === -1 ? chunk.length : end) - start
        if (size > 16000000) throw new TooLarge(this.t('Git record exceeds 16 MB'))
        if (end === -1) {
          fragments.push(chunk.subarray(start))
          break
        }
        if (fragments.length) {
          fragments.push(chunk.subarray(start, end))
          fields.push(Buffer.concat(fragments, size).toString('utf8'))
          fragments = []
        } else fields.push(chunk.toString('utf8', start, end))
        size = 0
        start = end + 1
        if (fields.length === count) {
          signal?.throwIfAborted()
          yield fields
          fields = []
        }
      }
    }
    if (fields.length || size) throw Error(this.t('Incomplete Git record'))
  }
}

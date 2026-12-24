const v = require('vscode')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const dir = process.env.GITFLOW_TEST_DIR
const mark = (file, content = '') => fs.writeFileSync(path.join(dir, file), content)
async function waitFor(name) {
  for (let i = 0; i < 400; i++) {
    if (fs.existsSync(path.join(dir, name))) return
    await new Promise((res) => setTimeout(res, 150))
  }
  throw Error('Timed out waiting for ' + name)
}
exports.run = async () => {
  try {
    const ext = v.extensions.getExtension('codemarker0.gitflow-history-graph')
    assert.ok(ext)
    await ext.activate()
    const cmds = await v.commands.getCommands()
    for (const id of ['open', 'history', 'line', 'toggleBlame', 'recover'])
      assert.ok(cmds.includes('gitflow.' + id))
    const uri = v.Uri.joinPath(v.workspace.workspaceFolders[0].uri, 'src', 'demo.ts')
    const doc = await v.workspace.openTextDocument(uri)
    const ed = await v.window.showTextDocument(doc)
    ed.selection = new v.Selection(0, 1, 0, 1)
    await v.commands.executeCommand('gitflow.line')
    mark(
      'ready',
      JSON.stringify({
        version: v.version,
        trusted: v.workspace.isTrusted,
        extension: ext.extensionPath,
        heap: process.memoryUsage().heapUsed,
      })
    )
    await waitFor('next')
    await v.commands.executeCommand('gitflow.history', uri)
    mark('history')
    await waitFor('done')
    if (Number(process.env.GITFLOW_MEMORY)) {
      const heap = []
      for (let i = 0; i <= 10; i++) {
        await v.commands.executeCommand('workbench.action.closeActiveEditor')
        await new Promise((res) => setTimeout(res, 350))
        heap.push(process.memoryUsage().heapUsed)
        if (i === 10) break
        mark('opening' + i, String(Date.now()))
        await v.commands.executeCommand('gitflow.open')
        await waitFor('view' + i)
      }
      mark('heap', JSON.stringify(heap))
    }
    mark('pass')
  } catch (e) {
    mark('failed', String(e.stack))
    throw e
  }
}

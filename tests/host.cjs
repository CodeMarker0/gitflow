const v = require('vscode')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const dir = process.env.GIT_STAVE_TEST_DIR
const mark = (file, content = '') => fs.writeFileSync(path.join(dir, file), content)
async function waitFor(name) {
  for (let i = 0; i < 1200; i++) {
    if (fs.existsSync(path.join(dir, name))) return
    await new Promise((res) => setTimeout(res, 150))
  }
  throw Error('Timed out waiting for ' + name)
}
exports.run = async () => {
  try {
    const ext = v.extensions.getExtension('codemarker0.git-stave')
    assert.ok(ext)
    assert.equal(ext.packageJSON.displayName, 'Git Stave')
    assert.ok(ext.packageJSON.contributes.commands.every((c) => c.category === 'Git Stave'))
    await ext.activate()
    const cmds = await v.commands.getCommands()
    for (const id of ['open', 'history', 'line', 'toggleBlame', 'recover'])
      assert.ok(cmds.includes('gitStave.' + id))
    const uri = v.Uri.joinPath(v.workspace.workspaceFolders[0].uri, 'src', 'demo.ts')
    const doc = await v.workspace.openTextDocument(uri)
    const full = !!process.env.GIT_STAVE_FULL
    if (full) {
      await waitFor('close-graph')
      await v.commands.executeCommand('workbench.action.closeActiveEditor')
      await waitFor('status-checked')
      await v.commands.executeCommand('workbench.action.closeAllEditors')
      const root = v.workspace.workspaceFolders[0].uri
      const large = await v.workspace.openTextDocument(v.Uri.joinPath(root, 'large.txt'))
      const largeEd = await v.window.showTextDocument(large)
      await largeEd.edit((b) => b.insert(new v.Position(0, 0), 'unsaved'))
      assert.ok(large.isDirty)
      await new Promise((r) => setTimeout(r, 550))
      await v.commands.executeCommand('workbench.action.files.revert')
    }
    const ed = await v.window.showTextDocument(doc)
    ed.selection = new v.Selection(0, 1, 0, 1)
    if (full) {
      let lastHover
      const hasBlame = async () => {
        const hovers = await v.commands.executeCommand(
          'vscode.executeHoverProvider',
          doc.uri,
          new v.Position(0, 3)
        )
        lastHover = hovers
          .flatMap((h) => h.contents.map((c) => (typeof c === 'string' ? c : c.value)))
          .join('\n')
        return lastHover.includes('gitStave.line') || lastHover.includes('Show in commit graph')
      }
      const verifyBlame = async () => {
        for (let n = 0; n < 15; n++) {
          await new Promise((r) => setTimeout(r, 350))
          if (await hasBlame()) return
        }
        throw Error('Inline blame did not resume: ' + lastHover.slice(0, 500))
      }
      await verifyBlame()
      await v.commands.executeCommand('gitStave.toggleBlame')
      await new Promise((r) => setTimeout(r, 500))
      assert.ok(!(await hasBlame()))
      await v.commands.executeCommand('gitStave.toggleBlame')
      await verifyBlame()
      await ed.edit((b) => b.insert(new v.Position(0, 0), '// edited'))
      assert.equal(doc.isDirty, true)
      assert.ok(!(await hasBlame()))
      await v.commands.executeCommand('workbench.action.files.revert')
      ed.selection = new v.Selection(0, 1, 0, 1)
      await verifyBlame()
    }
    await v.commands.executeCommand('gitStave.line')
    mark(
      'ready',
      JSON.stringify({
        version: v.version,
        trusted: v.workspace.isTrusted,
        extension: ext.extensionPath,
        heap: process.memoryUsage().heapUsed,
      })
    )
    if (full) {
      let native
      for (let i = 0; i < 180 && !native; i++) {
        native = v.window.tabGroups.activeTabGroup.activeTab?.input
        if (native instanceof v.TabInputTextDiff) break
        native = undefined
        await new Promise((r) => setTimeout(r, 150))
      }
      assert.ok(native instanceof v.TabInputTextDiff)
      assert.ok(native.modified.path.endsWith('初 始.ts'))
      const oldDoc = await v.workspace.openTextDocument(native.original)
      const newDoc = await v.workspace.openTextDocument(native.modified)
      assert.equal(oldDoc.getText(), '')
      mark('native', newDoc.getText())
    }
    await waitFor('next')
    await v.commands.executeCommand('gitStave.history', uri)
    mark('history')
    if (full) {
      await waitFor('dirty-request')
      const edit = new v.WorkspaceEdit()
      edit.insert(uri, new v.Position(0, 0), '// unsaved in editor only\\n')
      assert.ok(await v.workspace.applyEdit(edit))
      const dirty = await v.workspace.openTextDocument(uri)
      assert.ok(dirty.isDirty)
      mark('dirty-ready')
      await waitFor('dirty-checked')
      assert.ok(dirty.isDirty && dirty.getText().startsWith('// unsaved in editor only'))
      await v.window.showTextDocument(dirty)
      await v.commands.executeCommand('workbench.action.files.revert')
      assert.ok(!dirty.isDirty)
      await v.commands.executeCommand('gitStave.history', uri)
      mark('clean-ready')
    }
    await waitFor('done')
    if (Number(process.env.GIT_STAVE_MEMORY)) {
      const cycles = Number(process.env.GIT_STAVE_CYCLES)
      const heap = [],
        rss = []
      for (let i = 0; i <= cycles; i++) {
        await v.commands.executeCommand('workbench.action.closeActiveEditor')
        await new Promise((res) => setTimeout(res, 350))
        const tabs = v.window.tabGroups.all.flatMap((group) => group.tabs)
        assert.ok(!tabs.some((tab) => tab.label === 'Git Stave'), 'Git Stave tab was retained after close')
        const sample = process.memoryUsage()
        heap.push(sample.heapUsed)
        rss.push(sample.rss)
        if (i === cycles) break
        mark('opening' + i, String(Date.now()))
        await v.commands.executeCommand('gitStave.open')
        await waitFor('view' + i)
      }
      mark('rss', JSON.stringify(rss))
      mark('heap', JSON.stringify(heap))
    }
    mark('pass')
  } catch (e) {
    mark('failed', String(e.stack))
    throw e
  }
}

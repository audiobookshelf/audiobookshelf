const { expect } = require('chai')
const sinon = require('sinon')

const fs = require('../../../server/libs/fsExtra')
const rra = require('../../../server/libs/recursiveReaddirAsync')
const Logger = require('../../../server/Logger')
const TaskManager = require('../../../server/managers/TaskManager')
const fileUtils = require('../../../server/utils/fileUtils')
const LibraryItemController = require('../../../server/controllers/LibraryItemController')
const LibraryItemScanner = require('../../../server/scanner/LibraryItemScanner')
const LibraryScan = require('../../../server/scanner/LibraryScan')
const LibraryScanner = require('../../../server/scanner/LibraryScanner')

describe('LibraryScanner transient I/O resilience', () => {
  beforeEach(() => {
    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'debug')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'error')
  })

  afterEach(() => {
    sinon.restore()
  })

  it('throws on transient EIO in scanFolder instead of returning an empty item list', async () => {
    const err = Object.assign(new Error('input/output error'), { code: 'EIO' })
    sinon.stub(fs, 'access').rejects(err)

    let caught = null
    try {
      await LibraryScanner.scanFolder({ id: 'lib-1', mediaType: 'book', settings: {} }, { id: 'folder-1', path: '/mnt/library' })
    } catch (e) {
      caught = e
    }
    expect(caught).to.equal(err)
  })

  it('returns an empty list on ENOENT in scanFolder', async () => {
    const err = Object.assign(new Error('no such file or directory'), { code: 'ENOENT' })
    sinon.stub(fs, 'access').rejects(err)

    const items = await LibraryScanner.scanFolder({ id: 'lib-1', mediaType: 'book', settings: {} }, { id: 'folder-1', path: '/mnt/missing' })
    expect(items).to.deep.equal([])
  })

  it('rethrows transient I/O errors from fileUtils.recurseFiles', async () => {
    const err = Object.assign(new Error('connection timed out'), { code: 'ETIMEDOUT' })
    sinon.stub(rra, 'list').resolves([{ fullname: '/mnt/library/BookA', error: err }])

    let caught = null
    try {
      await fileUtils.recurseFiles('/mnt/library')
    } catch (e) {
      caught = e
    }
    expect(caught).to.equal(err)
  })

  it('returns an empty array on ENOENT from fileUtils.recurseFiles root error', async () => {
    const err = Object.assign(new Error('no such file or directory'), { code: 'ENOENT' })
    sinon.stub(rra, 'list').resolves({ error: err })

    const files = await fileUtils.recurseFiles('/mnt/missing')
    expect(files).to.deep.equal([])
  })

  it('rethrows root EIO error from fileUtils.recurseFiles', async () => {
    const err = Object.assign(new Error('input/output error'), { code: 'EIO' })
    sinon.stub(rra, 'list').resolves({ error: err })

    let caught = null
    try {
      await fileUtils.recurseFiles('/mnt/library')
    } catch (e) {
      caught = e
    }
    expect(caught).to.equal(err)
  })

  it('releases librariesScanning lock and finishes task when scan fails on transient I/O error', async () => {
    sinon.stub(LibraryScan.prototype, 'saveLog').resolves()
    const err = Object.assign(new Error('transport endpoint not connected'), { code: 'ENOTCONN' })
    const fakeTask = { data: {}, setFailed: sinon.spy(), setFinished: sinon.spy() }
    sinon.stub(TaskManager, 'createAndAddTask').returns(fakeTask)
    sinon.stub(TaskManager, 'taskFinished')
    sinon.stub(LibraryScanner, 'scanFolder').rejects(err)

    const fakeLibrary = {
      id: 'lib-eio',
      name: 'Books',
      mediaType: 'book',
      libraryFolders: [{ id: 'f-1', path: '/mnt/library' }],
      settings: { metadataPrecedence: ['folderStructure'] },
      lastScanMetadataPrecedence: ['folderStructure'],
      isBook: true
    }

    LibraryScanner.librariesScanning = []
    await LibraryScanner.scan(fakeLibrary, false)

    expect(LibraryScanner.librariesScanning).to.not.include('lib-eio')
    expect(fakeTask.setFailed.calledOnce).to.be.true
    expect(TaskManager.taskFinished.calledOnceWith(fakeTask)).to.be.true
  })

  it('throws on transient EIO in getFileTimestampsWithIno only when throwOnTransientError is enabled', async () => {
    const eioErr = Object.assign(new Error('input/output error'), { code: 'EIO' })
    const statStub = sinon.stub(fs, 'stat').rejects(eioErr)

    expect(await fileUtils.getFileTimestampsWithIno('/mnt/library/book.m4b')).to.equal(false)

    let caught = null
    try {
      await fileUtils.getFileTimestampsWithIno('/mnt/library/book.m4b', { throwOnTransientError: true })
    } catch (e) {
      caught = e
    }
    expect(caught).to.equal(eioErr)

    const enoentErr = Object.assign(new Error('no such file or directory'), { code: 'ENOENT' })
    statStub.rejects(enoentErr)
    expect(await fileUtils.getFileTimestampsWithIno('/mnt/library/missing.m4b', { throwOnTransientError: true })).to.equal(false)
  })

  it('returns HTTP 500 with a generic message from LibraryItemController.scan on transient I/O errors', async () => {
    const eioErr = Object.assign(new Error('EIO: input/output error, stat /mnt/secret/book'), { code: 'EIO' })
    sinon.stub(LibraryItemScanner, 'scanLibraryItem').rejects(eioErr)

    const send = sinon.spy()
    const status = sinon.stub().returns({ send })
    const res = { status, sendStatus: sinon.spy(), json: sinon.spy() }
    const req = {
      user: { isAdminOrUp: true, username: 'admin' },
      libraryItem: { id: 'li-1', libraryId: 'lib-1', isFile: false }
    }

    await LibraryItemController.scan(req, res)

    expect(status.calledOnceWith(500)).to.be.true
    expect(send.calledOnceWith('Failed to scan library item')).to.be.true
    expect(Logger.error.calledOnce).to.be.true
  })
})

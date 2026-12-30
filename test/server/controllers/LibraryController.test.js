const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')
const os = require('os')
const path = require('path')

const Database = require('../../../server/Database')
const LibraryController = require('../../../server/controllers/LibraryController')
const PlaybackSessionManager = require('../../../server/managers/PlaybackSessionManager')
const Watcher = require('../../../server/Watcher')
const RssFeedManager = require('../../../server/managers/RssFeedManager')
const CacheManager = require('../../../server/managers/CacheManager')
const SocketAuthority = require('../../../server/SocketAuthority')
const DeviceInfo = require('../../../server/objects/DeviceInfo')
const zipHelpers = require('../../../server/utils/zipHelpers')
const Logger = require('../../../server/Logger')

describe('LibraryController.downloadMultiple', () => {
  let library
  let libraryFolder
  let allowedItemId
  let explicitItemId
  let taggedItemId
  let restrictedUser
  let libraryRecord

  beforeEach(async () => {
    global.ServerSettings = {}
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    library = await Database.libraryModel.create({ name: 'Test Library', mediaType: 'book' })
    libraryFolder = await Database.libraryFolderModel.create({ path: '/test-lib', libraryId: library.id })
    libraryRecord = await Database.libraryModel.findByIdWithFolders(library.id)

    const allowedBook = await Database.bookModel.create({
      title: 'Allowed Book',
      explicit: false,
      audioFiles: [],
      tags: ['allowed-tag'],
      narrators: [],
      genres: [],
      chapters: []
    })
    const allowedItem = await Database.libraryItemModel.create({
      path: '/test-lib/allowed',
      isFile: false,
      libraryFiles: [],
      mediaId: allowedBook.id,
      mediaType: 'book',
      libraryId: library.id,
      libraryFolderId: libraryFolder.id
    })
    allowedItemId = allowedItem.id

    const explicitBook = await Database.bookModel.create({
      title: 'Explicit Book',
      explicit: true,
      audioFiles: [],
      tags: [],
      narrators: [],
      genres: [],
      chapters: []
    })
    const explicitItem = await Database.libraryItemModel.create({
      path: '/test-lib/explicit',
      isFile: false,
      libraryFiles: [],
      mediaId: explicitBook.id,
      mediaType: 'book',
      libraryId: library.id,
      libraryFolderId: libraryFolder.id
    })
    explicitItemId = explicitItem.id

    const taggedBook = await Database.bookModel.create({
      title: 'Tagged Book',
      explicit: false,
      audioFiles: [],
      tags: ['restricted-tag'],
      narrators: [],
      genres: [],
      chapters: []
    })
    const taggedItem = await Database.libraryItemModel.create({
      path: '/test-lib/tagged',
      isFile: false,
      libraryFiles: [],
      mediaId: taggedBook.id,
      mediaType: 'book',
      libraryId: library.id,
      libraryFolderId: libraryFolder.id
    })
    taggedItemId = taggedItem.id

    const permissions = Database.userModel.getDefaultPermissionsForUserType('user')
    permissions.download = true
    permissions.accessExplicitContent = false
    permissions.accessAllLibraries = false
    permissions.accessAllTags = false
    permissions.librariesAccessible = [library.id]
    permissions.itemTagsSelected = ['allowed-tag']
    permissions.selectedTagsNotAccessible = false

    restrictedUser = await Database.userModel.create({
      username: 'restricted',
      pash: 'hash',
      token: 'token',
      type: 'user',
      isActive: true,
      permissions,
      bookmarks: [],
      extraData: {}
    })

    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'error')
    sinon.stub(zipHelpers, 'zipDirectoriesPipe').resolves()
  })

  afterEach(async () => {
    sinon.restore()
    await Database.sequelize.sync({ force: true })
  })

  function makeReq(ids) {
    return {
      query: { ids: ids.join(',') },
      user: restrictedUser,
      library: libraryRecord
    }
  }

  function makeRes() {
    return {
      sendStatus: sinon.spy(),
      status: sinon.stub().returnsThis(),
      send: sinon.spy()
    }
  }

  it('returns 403 for bulk download of an explicit item', async () => {
    const req = makeReq([explicitItemId])
    const res = makeRes()

    await LibraryController.downloadMultiple(req, res)

    expect(res.sendStatus.calledWith(403)).to.be.true
    expect(zipHelpers.zipDirectoriesPipe.called).to.be.false
  })

  it('returns 403 for bulk download of a tag-restricted item', async () => {
    const req = makeReq([taggedItemId])
    const res = makeRes()

    await LibraryController.downloadMultiple(req, res)

    expect(res.sendStatus.calledWith(403)).to.be.true
    expect(zipHelpers.zipDirectoriesPipe.called).to.be.false
  })

  it('returns 403 when bulk download includes both allowed and forbidden items', async () => {
    const req = makeReq([allowedItemId, explicitItemId])
    const res = makeRes()

    await LibraryController.downloadMultiple(req, res)

    expect(res.sendStatus.calledWith(403)).to.be.true
    expect(zipHelpers.zipDirectoriesPipe.called).to.be.false
  })

  it('starts zip download for allowed items only', async () => {
    const req = makeReq([allowedItemId])
    const res = makeRes()

    await LibraryController.downloadMultiple(req, res)

    expect(res.sendStatus.called).to.be.false
    expect(zipHelpers.zipDirectoriesPipe.calledOnce).to.be.true
    const pathObjects = zipHelpers.zipDirectoriesPipe.firstCall.args[0]
    expect(pathObjects).to.have.length(1)
    expect(pathObjects[0].path).to.equal('/test-lib/allowed')
  })
})

describe('LibraryController.delete', () => {
  let library
  let secondLibrary
  let firstItemRecord
  let secondItemRecord
  let adminUser
  let deviceInfo
  let libraryRecord
  let playbackSessionManager

  beforeEach(async () => {
    global.ServerSettings = {}
    global.MetadataPath = path.join(os.tmpdir(), 'abs-test-metadata')
    Database.libraryFilterData = {}
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.sequelize.query('PRAGMA foreign_keys = ON;')
    await Database.buildModels()

    library = await Database.libraryModel.create({ name: 'Library One', mediaType: 'book', displayOrder: 1 })
    const folderOne = await Database.libraryFolderModel.create({ path: '/lib-one', libraryId: library.id })
    libraryRecord = await Database.libraryModel.findByIdWithFolders(library.id)

    secondLibrary = await Database.libraryModel.create({ name: 'Library Two', mediaType: 'book', displayOrder: 2 })
    const folderTwo = await Database.libraryFolderModel.create({ path: '/lib-two', libraryId: secondLibrary.id })

    const bookOne = await Database.bookModel.create({
      title: 'Book One',
      explicit: false,
      audioFiles: [{ index: 1, ino: '1', metadata: { filename: 'one.mp3', ext: '.mp3', path: '/lib-one/one.mp3', relPath: 'one.mp3', size: 100 }, duration: 60, mimeType: 'audio/mpeg' }],
      tags: [],
      narrators: [],
      genres: [],
      chapters: []
    })
    const itemOne = await Database.libraryItemModel.create({
      path: '/lib-one/book',
      isFile: false,
      libraryFiles: [],
      mediaId: bookOne.id,
      mediaType: 'book',
      libraryId: library.id,
      libraryFolderId: folderOne.id
    })
    firstItemRecord = await Database.libraryItemModel.getExpandedById(itemOne.id)

    const bookTwo = await Database.bookModel.create({
      title: 'Book Two',
      explicit: false,
      audioFiles: [{ index: 1, ino: '2', metadata: { filename: 'two.mp3', ext: '.mp3', path: '/lib-two/two.mp3', relPath: 'two.mp3', size: 100 }, duration: 60, mimeType: 'audio/mpeg' }],
      tags: [],
      narrators: [],
      genres: [],
      chapters: []
    })
    const itemTwo = await Database.libraryItemModel.create({
      path: '/lib-two/book',
      isFile: false,
      libraryFiles: [],
      mediaId: bookTwo.id,
      mediaType: 'book',
      libraryId: secondLibrary.id,
      libraryFolderId: folderTwo.id
    })
    secondItemRecord = await Database.libraryItemModel.getExpandedById(itemTwo.id)

    adminUser = await Database.userModel.create({
      username: 'admin',
      pash: 'hash',
      token: 'token',
      type: 'root',
      isActive: true,
      permissions: Database.userModel.getDefaultPermissionsForUserType('root'),
      bookmarks: [],
      extraData: {}
    })

    deviceInfo = new DeviceInfo({ deviceId: 'device-1' })
    await Database.deviceModel.createFromOld(deviceInfo)

    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'debug')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'error')
    sinon.stub(Watcher, 'removeLibrary')
    sinon.stub(RssFeedManager, 'closeFeedForEntityId').resolves()
    sinon.stub(CacheManager, 'purgeCoverCache').resolves()
    sinon.stub(SocketAuthority, 'libraryEmitter')
    sinon.stub(SocketAuthority, 'adminEmitter')
    sinon.stub(SocketAuthority, 'clientEmitter')

    playbackSessionManager = new PlaybackSessionManager()
  })

  afterEach(async () => {
    sinon.restore()
    await Database.sequelize.sync({ force: true })
  })

  it('clears libraryId on open in-memory sessions so subsequent close does not fail FK constraints', async () => {
    const oldSession = await playbackSessionManager.startSession(adminUser, deviceInfo, firstItemRecord, null, {
      mediaPlayer: 'web',
      forceDirectPlay: true
    })
    oldSession.addListeningTime(15)

    const context = {
      playbackSessionManager,
      handleDeleteLibraryItem: sinon.stub().callsFake(async (libraryItemId) => {
        await Database.libraryItemModel.removeById(libraryItemId)
      })
    }
    const req = {
      user: adminUser,
      library: libraryRecord
    }
    const res = {
      json: sinon.spy(),
      sendStatus: sinon.spy()
    }

    await LibraryController.delete.call(context, req, res)

    expect(oldSession.libraryId).to.be.null

    const newSession = await playbackSessionManager.startSession(adminUser, deviceInfo, secondItemRecord, null, {
      mediaPlayer: 'web',
      forceDirectPlay: true
    })
    expect(newSession).to.exist

    const savedOldSession = await Database.playbackSessionModel.findByPk(oldSession.id)
    expect(savedOldSession).to.exist
    expect(savedOldSession.libraryId).to.be.null
  })
})

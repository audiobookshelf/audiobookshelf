const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')

const Database = require('../../../server/Database')
const Logger = require('../../../server/Logger')
const SocketAuthority = require('../../../server/SocketAuthority')
const PlaybackSessionManager = require('../../../server/managers/PlaybackSessionManager')
const PlaybackSession = require('../../../server/objects/PlaybackSession')

describe('PlaybackSessionManager LWW progress sync', () => {
  let prevServerSettings
  let prevMetadataPath
  let hasPrevServerSettings
  let hasPrevMetadataPath
  let library
  let book
  let libraryItem
  let user

  before(async () => {
    hasPrevServerSettings = Object.prototype.hasOwnProperty.call(global, 'ServerSettings')
    hasPrevMetadataPath = Object.prototype.hasOwnProperty.call(global, 'MetadataPath')
    prevServerSettings = global.ServerSettings
    prevMetadataPath = global.MetadataPath
    global.ServerSettings = {}
    global.MetadataPath = '/tmp/abs-test-metadata'
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()
  })

  after(async () => {
    if (Database.sequelize) {
      await Database.sequelize.close()
      Database.sequelize = null
    }
    if (hasPrevServerSettings) global.ServerSettings = prevServerSettings
    else delete global.ServerSettings
    if (hasPrevMetadataPath) global.MetadataPath = prevMetadataPath
    else delete global.MetadataPath
  })

  beforeEach(async () => {
    await Database.sequelize.sync({ force: true })
    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'debug')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'error')
    sinon.stub(SocketAuthority, 'clientEmitter')
    sinon.stub(SocketAuthority, 'adminEmitter')

    library = await Database.libraryModel.create({ name: 'Test Library', mediaType: 'book', settings: { markAsFinishedTimeRemaining: 10 } })
    book = await Database.bookModel.create({ title: 'Test Book', audioFiles: [], tags: [], narrators: [], genres: [], chapters: [] })
    const libraryFolder = await Database.libraryFolderModel.create({ path: '/audiobooks', libraryId: library.id })
    libraryItem = await Database.libraryItemModel.create({
      ino: '12345',
      path: '/audiobooks/test',
      relPath: 'test',
      mediaId: book.id,
      mediaType: 'book',
      libraryId: library.id,
      libraryFolderId: libraryFolder.id
    })
    user = await Database.userModel.create({ username: 'testuser', type: 'user', permissions: { accessAllLibraries: true, accessAllTags: true } })
    user.mediaProgresses = []
    user.bookmarks = []

    sinon.stub(Database.libraryItemModel, 'getExpandedById').resolves(libraryItem)
    sinon.stub(Database.libraryModel, 'findByPk').resolves(library)
  })

  afterEach(() => {
    sinon.restore()
  })

  const makeManager = () => {
    const manager = new PlaybackSessionManager()
    sinon.stub(manager, 'saveSession').resolves()
    return manager
  }

  const makeSession = (startedAt, currentTime = 100) =>
    new PlaybackSession({
      id: 'session-1',
      userId: user.id,
      libraryId: library.id,
      libraryItemId: libraryItem.id,
      bookId: book.id,
      mediaType: 'book',
      displayTitle: 'Test Book',
      duration: 1000,
      currentTime,
      timeListening: 0,
      startedAt,
      updatedAt: startedAt
    })

  it('keeps blocking stale syncSession ticks and closeSession even with a stale user cache', async () => {
    const now = Date.now()
    await Database.mediaProgressModel.create({
      userId: user.id,
      mediaItemId: book.id,
      mediaItemType: 'book',
      duration: 1000,
      currentTime: 600,
      isFinished: false,
      extraData: { libraryItemId: libraryItem.id, progress: 0.6, audioUpdatedAt: now - 1000 }
    })

    const manager = makeManager()
    const session = makeSession(now - 10000, 100)
    manager.sessions.push(session)

    await manager.syncSession(user, session, { currentTime: 110, timeListened: 10, duration: 1000 })
    await manager.syncSession(user, session, { currentTime: 120, timeListened: 10, duration: 1000 })
    await manager.closeSession(user, session, { currentTime: 130, timeListened: 10, duration: 1000 })

    const stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(600)
    expect(SocketAuthority.clientEmitter.calledWith(user.id, 'user_item_progress_updated')).to.be.false
  })

  it('allows fresh syncSession at equal timestamp boundary and does not block on ebook-only updates', async () => {
    const now = Date.now()
    const mp = await Database.mediaProgressModel.create({
      userId: user.id,
      mediaItemId: book.id,
      mediaItemType: 'book',
      duration: 1000,
      currentTime: 200,
      isFinished: false,
      extraData: { libraryItemId: libraryItem.id, progress: 0.2, audioUpdatedAt: now - 5000 }
    })
    // Ebook-only update should not advance audioUpdatedAt
    await mp.applyProgressUpdate({ ebookLocation: 'epubcfi(/6/4)', ebookProgress: 0.25 })

    const manager = makeManager()
    const session = makeSession(now - 5000, 200)
    await manager.syncSession(user, session, { currentTime: 250, timeListened: 50, duration: 1000 })

    const stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(250)
    expect(SocketAuthority.clientEmitter.calledWith(user.id, 'user_item_progress_updated')).to.be.true
  })

  it('serializes concurrent syncSession and closeSession on the same stale session', async () => {
    const now = Date.now()
    await Database.mediaProgressModel.create({
      userId: user.id,
      mediaItemId: book.id,
      mediaItemType: 'book',
      duration: 1000,
      currentTime: 700,
      isFinished: false,
      extraData: { libraryItemId: libraryItem.id, progress: 0.7, audioUpdatedAt: now - 1000 }
    })

    const manager = makeManager()
    const session = makeSession(now - 20000, 100)
    manager.sessions.push(session)

    await Promise.all([
      manager.syncSession(user, session, { currentTime: 115, timeListened: 15, duration: 1000 }),
      manager.closeSession(user, session, { currentTime: 120, timeListened: 5, duration: 1000 })
    ])

    const stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(700)
  })

  it('enforces LWW in syncLocalSession against DB even when user cache is empty and clamps future timestamps', async () => {
    const now = Date.now()
    await Database.mediaProgressModel.create({
      userId: user.id,
      mediaItemId: book.id,
      mediaItemType: 'book',
      duration: 1000,
      currentTime: 500,
      isFinished: false,
      extraData: { libraryItemId: libraryItem.id, progress: 0.5, audioUpdatedAt: now - 1000 }
    })
    sinon.stub(Database, 'getPlaybackSession').resolves(null)
    sinon.stub(Database, 'createPlaybackSession').resolves()
    sinon.stub(user, 'checkCanAccessLibraryItem').returns(true)
    libraryItem.media = book
    book.getPlaybackDuration = () => 1000
    book.oldMetadataToJSON = () => ({ title: 'Test Book' })

    const manager = makeManager()
    const res = await manager.syncLocalSession(
      user,
      {
        id: 'local-sess-1',
        userId: user.id,
        libraryId: library.id,
        libraryItemId: libraryItem.id,
        bookId: book.id,
        mediaType: 'book',
        duration: 1000,
        currentTime: 150,
        timeListening: 30,
        updatedAt: now - 10000
      },
      {}
    )

    expect(res.progressSynced).to.be.false
    const stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(500)

    const futureRes = await manager.syncLocalSession(
      user,
      {
        id: 'local-sess-future',
        userId: user.id,
        libraryId: library.id,
        libraryItemId: libraryItem.id,
        bookId: book.id,
        mediaType: 'book',
        duration: 1000,
        currentTime: 550,
        timeListening: 10,
        updatedAt: Date.now() + 600000
      },
      {}
    )
    expect(futureRes.progressSynced).to.be.true
    const afterFuture = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(afterFuture.extraData.audioUpdatedAt).to.be.at.most(Date.now())
  })

  it('re-accepts an implicit-timestamp session once active playback passes the saved position', async () => {
    const now = Date.now()
    await Database.mediaProgressModel.create({
      userId: user.id,
      mediaItemId: book.id,
      mediaItemType: 'book',
      duration: 1000,
      currentTime: 400,
      isFinished: false,
      extraData: { libraryItemId: libraryItem.id, progress: 0.4, audioUpdatedAt: now - 1000 }
    })

    const manager = makeManager()
    const session = makeSession(now - 10000, 100)
    manager.sessions.push(session)

    // Still behind 400 -> rejected
    await manager.syncSession(user, session, { currentTime: 110, timeListened: 10, duration: 1000 })
    let stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(400)
    expect(SocketAuthority.clientEmitter.calledWith(user.id, 'user_item_progress_updated')).to.be.false

    // Active playback passes 400 -> recovered, and subsequent ticks + close persist
    await manager.syncSession(user, session, { currentTime: 450, timeListened: 10, duration: 1000 })
    await manager.syncSession(user, session, { currentTime: 455, timeListened: 5, duration: 1000 })
    await manager.syncSession(user, session, { currentTime: 460, timeListened: 5, duration: 1000 })
    await manager.closeSession(user, session, { currentTime: 465, timeListened: 5, duration: 1000 })

    stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(465)
    expect(SocketAuthority.clientEmitter.calledWith(user.id, 'user_item_progress_updated')).to.be.true
  })

  it('does not recover a stale session over a finished item', async () => {
    const now = Date.now()
    await Database.mediaProgressModel.create({
      userId: user.id,
      mediaItemId: book.id,
      mediaItemType: 'book',
      duration: 1000,
      currentTime: 100,
      isFinished: true,
      finishedAt: new Date(now - 1000),
      extraData: { libraryItemId: libraryItem.id, progress: 1, audioUpdatedAt: now - 1000 }
    })

    const manager = makeManager()
    const session = makeSession(now - 10000, 90)
    await manager.syncSession(user, session, { currentTime: 150, timeListened: 60, duration: 1000 })

    const stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.isFinished).to.be.true
    expect(stored.currentTime).to.equal(100)
    expect(SocketAuthority.clientEmitter.calledWith(user.id, 'user_item_progress_updated')).to.be.false
  })

  it('does not recover a paused stale session closing without active progress after reset', async () => {
    const now = Date.now()
    const mp = await Database.mediaProgressModel.create({
      userId: user.id,
      mediaItemId: book.id,
      mediaItemType: 'book',
      duration: 1000,
      currentTime: 0,
      isFinished: false,
      extraData: { libraryItemId: libraryItem.id, progress: 0, audioUpdatedAt: now - 1000 }
    })

    const manager = makeManager()
    const pausedSession = makeSession(now - 10000, 350)
    manager.sessions.push(pausedSession)

    await manager.closeSession(user, pausedSession, { currentTime: 350, timeListened: 0, duration: 1000 })

    let stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(0)

    // Also verify after a rejected tick followed by a reset and a paused close at the same position
    await mp.applyProgressUpdate({ currentTime: 400, duration: 1000, progress: 0.4 })
    const session2 = makeSession(now - 20000, 100)
    session2.id = 'session-2'
    manager.sessions.push(session2)
    await manager.syncSession(user, session2, { currentTime: 110, timeListened: 10, duration: 1000 })
    await mp.applyProgressUpdate({ currentTime: 0, duration: 1000, progress: 0 })
    await manager.closeSession(user, session2, { currentTime: 110, timeListened: 0, duration: 1000 })

    stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(0)

    // Paused at 110 (last synced 100), another device rewinds to 50, then session closes with timeListened: 0
    await mp.applyProgressUpdate({ currentTime: 50, duration: 1000, progress: 0.05 })
    const session3 = makeSession(now - 20000, 100)
    session3.id = 'session-3'
    manager.sessions.push(session3)
    await manager.closeSession(user, session3, { currentTime: 110, timeListened: 0, duration: 1000 })

    stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(50)
  })

  it('keeps strict LWW when syncSession provides an explicit stale updatedAt', async () => {
    const now = Date.now()
    await Database.mediaProgressModel.create({
      userId: user.id,
      mediaItemId: book.id,
      mediaItemType: 'book',
      duration: 1000,
      currentTime: 400,
      isFinished: false,
      extraData: { libraryItemId: libraryItem.id, progress: 0.4, audioUpdatedAt: now - 1000 }
    })

    const manager = makeManager()
    const session = makeSession(now - 10000, 100)
    await manager.syncSession(user, session, { currentTime: 450, timeListened: 10, duration: 1000, updatedAt: now - 5000 })

    const stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(400)
    expect(SocketAuthority.clientEmitter.calledWith(user.id, 'user_item_progress_updated')).to.be.false
  })

  it('stores clamped client updatedAt in audioUpdatedAt so behind-clock syncSession clients do not self-block', async () => {
    const now = Date.now()
    const t1 = now - 60000
    const t2 = now - 50000
    const t3 = now - 45000

    const manager = makeManager()
    const session = makeSession(now - 70000, 0)
    manager.sessions.push(session)

    // Initial create + consecutive updates from a client whose clock is 60s behind the server
    await manager.syncSession(user, session, { currentTime: 100, timeListened: 10, duration: 1000, updatedAt: t1 })
    await manager.syncSession(user, session, { currentTime: 110, timeListened: 10, duration: 1000, updatedAt: t2 })
    await manager.closeSession(user, session, { currentTime: 115, timeListened: 5, duration: 1000, updatedAt: t3 })

    const stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(115)
    expect(stored.extraData.audioUpdatedAt).to.equal(t3)
  })

  it('resolves syncLocalSession LWW from DB even if user.mediaProgresses cache holds a stale newer entry', async () => {
    const now = Date.now()
    user.mediaProgresses = [
      {
        id: 'stale-cache-id',
        mediaItemId: book.id,
        currentTime: 900,
        updatedAt: new Date(now),
        extraData: { audioUpdatedAt: now }
      }
    ]
    sinon.stub(Database, 'getPlaybackSession').resolves(null)
    sinon.stub(Database, 'createPlaybackSession').resolves()
    sinon.stub(user, 'checkCanAccessLibraryItem').returns(true)
    libraryItem.media = book
    book.getPlaybackDuration = () => 1000
    book.oldMetadataToJSON = () => ({ title: 'Test Book' })

    const manager = makeManager()
    const res = await manager.syncLocalSession(
      user,
      {
        id: 'local-sess-db-auth',
        userId: user.id,
        libraryId: library.id,
        libraryItemId: libraryItem.id,
        bookId: book.id,
        mediaType: 'book',
        duration: 1000,
        currentTime: 220,
        timeListening: 20,
        updatedAt: now - 30000
      },
      {}
    )

    expect(res.progressSynced).to.be.true
    const stored = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: book.id } })
    expect(stored.currentTime).to.equal(220)
    expect(stored.extraData.audioUpdatedAt).to.equal(now - 30000)
  })
})

const { expect } = require('chai')
const sinon = require('sinon')

const Logger = require('../../../server/Logger')
const Database = require('../../../server/Database')
const AudioFile = require('../../../server/objects/files/AudioFile')
const AudioFileScanner = require('../../../server/scanner/AudioFileScanner')
const BookScanner = require('../../../server/scanner/BookScanner')
const PodcastScanner = require('../../../server/scanner/PodcastScanner')
const LibraryItemScanData = require('../../../server/scanner/LibraryItemScanData')

describe('Skip ffprobe re-scan on inode-only remount changes', () => {
  let prevServerSettings

  beforeEach(() => {
    prevServerSettings = global.ServerSettings
    sinon.stub(Database, 'serverSettings').value({ scannerFindCovers: false, storeMetadataWithItem: false, scannerParseSubtitle: false, scannerDisableWatcher: true })
    global.ServerSettings = {
      storeMetadataWithItem: false,
      scannerFindCovers: false,
      scannerParseSubtitle: false,
      scannerDisableWatcher: true
    }
    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'debug')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'error')
  })

  afterEach(() => {
    sinon.restore()
    global.ServerSettings = prevServerSettings
  })

  describe('LibraryItemScanData.isFileContentUnchanged', () => {
    const baseFile = {
      ino: '1001',
      metadata: {
        filename: 'book.m4b',
        ext: '.m4b',
        path: '/mnt/library/Author/Book/book.m4b',
        relPath: 'book.m4b',
        size: 52428800,
        mtimeMs: 1700000000000,
        ctimeMs: 1700000000000,
        birthtimeMs: 1700000000000
      }
    }

    it('returns true when path, size, and mtimeMs match despite inode and ctimeMs changing', () => {
      const remounted = {
        ino: '9999',
        metadata: {
          ...baseFile.metadata,
          ctimeMs: 1710000000000,
          birthtimeMs: 0
        }
      }
      expect(LibraryItemScanData.isFileContentUnchanged(baseFile, remounted)).to.be.true
    })

    it('returns false when size, mtimeMs, or path changes or stat values are zero', () => {
      expect(LibraryItemScanData.isFileContentUnchanged(baseFile, { ...baseFile, metadata: { ...baseFile.metadata, size: 52428801 } })).to.be.false
      expect(LibraryItemScanData.isFileContentUnchanged(baseFile, { ...baseFile, metadata: { ...baseFile.metadata, mtimeMs: 1700000001000 } })).to.be.false
      expect(LibraryItemScanData.isFileContentUnchanged(baseFile, { ...baseFile, metadata: { ...baseFile.metadata, path: '/mnt/library/Author/Book/renamed.m4b' } })).to.be.false
      expect(LibraryItemScanData.isFileContentUnchanged({ ...baseFile, metadata: { ...baseFile.metadata, size: 0 } }, { ...baseFile, metadata: { ...baseFile.metadata, size: 0 } })).to.be.false
      expect(LibraryItemScanData.isFileContentUnchanged({ ...baseFile, metadata: { ...baseFile.metadata, mtimeMs: 0 } }, { ...baseFile, metadata: { ...baseFile.metadata, mtimeMs: 0 } })).to.be.false
    })
  })

  describe('BookScanner.rescanExistingBookLibraryItem', () => {
    const makeScanFixtures = ({ newSize, newMtimeMs }) => {
      const oldLibFile = {
        ino: '1001',
        metadata: {
          filename: 'book.m4b',
          ext: '.m4b',
          path: '/mnt/library/Author/Book/book.m4b',
          relPath: 'book.m4b',
          size: 52428800,
          mtimeMs: 1700000000000,
          ctimeMs: 1700000000000,
          birthtimeMs: 1700000000000
        }
      }
      const newLibFile = {
        ino: '2002',
        metadata: {
          ...oldLibFile.metadata,
          size: newSize,
          mtimeMs: newMtimeMs,
          ctimeMs: 1710000000000
        }
      }

      const media = {
        id: 'book-1',
        title: 'Book',
        audioFiles: [
          {
            index: 1,
            ino: '1001',
            duration: 3600,
            metadata: { ...oldLibFile.metadata },
            metaTags: {},
            chapters: []
          }
        ],
        authors: [],
        series: [],
        ebookFile: null,
        coverPath: null,
        changed: sinon.spy(),
        save: sinon.stub().resolves()
      }

      const existingLibraryItem = {
        id: 'li-1',
        mediaType: 'book',
        relPath: 'Author/Book',
        path: '/mnt/library/Author/Book',
        isFile: false,
        isMissing: false,
        libraryFiles: [newLibFile],
        getMedia: sinon.stub().resolves(media),
        changed: sinon.spy(),
        save: sinon.stub().resolves()
      }

      const libraryItemData = new LibraryItemScanData({
        libraryFolderId: 'folder-1',
        libraryId: 'lib-1',
        mediaType: 'book',
        ino: '2000',
        path: '/mnt/library/Author/Book',
        relPath: 'Author/Book',
        libraryFiles: [newLibFile]
      })
      libraryItemData.libraryFilesModified = [{ old: oldLibFile, new: newLibFile }]

      const libraryScan = {
        addLog: sinon.spy(),
        seriesRemovedFromBooks: [],
        authorsRemovedFromBooks: [],
        authorsNumBooksChangedIds: new Set()
      }

      return { media, existingLibraryItem, libraryItemData, libraryScan, newLibFile }
    }

    it('skips ffprobe and syncs audioFile inode when only inode/ctime changed', async () => {
      const { media, existingLibraryItem, libraryItemData, libraryScan } = makeScanFixtures({
        newSize: 52428800,
        newMtimeMs: 1700000000000
      })

      const probeStub = sinon.stub(AudioFileScanner, 'executeMediaFileScans').resolves([])
      sinon.stub(AudioFileScanner, 'runSmartTrackOrder').callsFake((_relPath, files) => files)
      sinon.stub(BookScanner, 'getBookMetadataFromScanData').resolves({ title: 'Book', authors: [], series: [] })
      sinon.stub(BookScanner, 'saveMetadataFile').resolves()

      await BookScanner.rescanExistingBookLibraryItem(existingLibraryItem, libraryItemData, { audiobooksOnly: true, metadataPrecedence: ['folderStructure'] }, libraryScan)

      expect(probeStub.called).to.be.false
      expect(media.audioFiles[0].ino).to.equal('2002')
      expect(media.audioFiles[0].metadata.ctimeMs).to.equal(1710000000000)
      expect(media.audioFiles[0].duration).to.equal(3600)
      expect(media.save.calledOnce).to.be.true
    })

    it('runs ffprobe when file size or mtimeMs changed', async () => {
      const { media, existingLibraryItem, libraryItemData, libraryScan, newLibFile } = makeScanFixtures({
        newSize: 52429000,
        newMtimeMs: 1700000005000
      })

      const probedAudioFile = new AudioFile({
        index: 1,
        ino: '2002',
        duration: 3605,
        metadata: { ...newLibFile.metadata },
        metaTags: {},
        chapters: []
      })
      const probeStub = sinon.stub(AudioFileScanner, 'executeMediaFileScans').resolves([probedAudioFile])
      sinon.stub(AudioFileScanner, 'runSmartTrackOrder').callsFake((_relPath, files) => files)
      sinon.stub(BookScanner, 'getBookMetadataFromScanData').resolves({ title: 'Book', authors: [], series: [] })
      sinon.stub(BookScanner, 'saveMetadataFile').resolves()

      await BookScanner.rescanExistingBookLibraryItem(existingLibraryItem, libraryItemData, { audiobooksOnly: true, metadataPrecedence: ['folderStructure'] }, libraryScan)

      expect(probeStub.calledOnce).to.be.true
      expect(media.audioFiles[0].ino).to.equal('2002')
      expect(media.audioFiles[0].duration).to.equal(3605)
      expect(media.save.calledOnce).to.be.true
    })

    it('matches multi-file books strictly by path when old inodes collide', async () => {
      const makeMeta = (name, size, ctimeMs) => ({
        filename: name,
        ext: '.m4b',
        path: `/mnt/library/Author/Book/${name}`,
        relPath: name,
        size,
        mtimeMs: 1700000000000,
        ctimeMs,
        birthtimeMs: 1700000000000
      })

      const old1 = { ino: '0', metadata: makeMeta('01.m4b', 1000, 1700000000000) }
      const old2 = { ino: '0', metadata: makeMeta('02.m4b', 2000, 1700000000000) }
      const new1 = { ino: '501', metadata: makeMeta('01.m4b', 1000, 1710000000000) }
      const new2 = { ino: '502', metadata: makeMeta('02.m4b', 2000, 1710000000000) }

      const media = {
        id: 'book-2',
        title: 'Multi-file Book',
        audioFiles: [
          { index: 1, ino: '0', duration: 100, metadata: { ...old1.metadata }, metaTags: {}, chapters: [] },
          { index: 2, ino: '0', duration: 200, metadata: { ...old2.metadata }, metaTags: {}, chapters: [] }
        ],
        authors: [],
        series: [],
        ebookFile: null,
        coverPath: null,
        changed: sinon.spy(),
        save: sinon.stub().resolves()
      }
      const existingLibraryItem = {
        id: 'li-2',
        mediaType: 'book',
        relPath: 'Author/Book',
        path: '/mnt/library/Author/Book',
        isFile: false,
        isMissing: false,
        libraryFiles: [new1, new2],
        getMedia: sinon.stub().resolves(media),
        changed: sinon.spy(),
        save: sinon.stub().resolves()
      }
      const libraryItemData = new LibraryItemScanData({
        libraryFolderId: 'folder-1',
        libraryId: 'lib-1',
        mediaType: 'book',
        ino: '2000',
        path: '/mnt/library/Author/Book',
        relPath: 'Author/Book',
        libraryFiles: [new1, new2]
      })
      libraryItemData.libraryFilesModified = [
        { old: old1, new: new1 },
        { old: old2, new: new2 }
      ]
      const libraryScan = {
        addLog: sinon.spy(),
        seriesRemovedFromBooks: [],
        authorsRemovedFromBooks: [],
        authorsNumBooksChangedIds: new Set()
      }

      const probeStub = sinon.stub(AudioFileScanner, 'executeMediaFileScans').resolves([])
      sinon.stub(AudioFileScanner, 'runSmartTrackOrder').callsFake((_relPath, files) => files)
      sinon.stub(BookScanner, 'getBookMetadataFromScanData').resolves({ title: 'Multi-file Book', authors: [], series: [] })
      sinon.stub(BookScanner, 'saveMetadataFile').resolves()

      await BookScanner.rescanExistingBookLibraryItem(existingLibraryItem, libraryItemData, { audiobooksOnly: true, metadataPrecedence: ['folderStructure'] }, libraryScan)

      expect(probeStub.called).to.be.false
      expect(media.audioFiles[0].ino).to.equal('501')
      expect(media.audioFiles[0].metadata.path).to.equal('/mnt/library/Author/Book/01.m4b')
      expect(media.audioFiles[1].ino).to.equal('502')
      expect(media.audioFiles[1].metadata.path).to.equal('/mnt/library/Author/Book/02.m4b')
    })
  })

  describe('PodcastScanner.rescanExistingPodcastLibraryItem', () => {
    it('skips ffprobe and updates episode audioFile ino when only inode/ctime changed', async () => {
      const oldMeta = {
        filename: 'ep01.mp3',
        ext: '.mp3',
        path: '/mnt/podcasts/Show/ep01.mp3',
        relPath: 'ep01.mp3',
        size: 1234567,
        mtimeMs: 1700000000000,
        ctimeMs: 1700000000000,
        birthtimeMs: 1700000000000
      }
      const oldLibFile = { ino: '101', metadata: oldMeta }
      const newLibFile = { ino: '909', metadata: { ...oldMeta, ctimeMs: 1710000000000 } }

      const episode = {
        id: 'ep-1',
        title: 'Episode 1',
        audioFile: { ino: '101', duration: 1800, metadata: { ...oldMeta }, metaTags: {}, chapters: [] },
        changed: sinon.spy(),
        save: sinon.stub().resolves()
      }
      const media = {
        id: 'pod-1',
        title: 'Show',
        numEpisodes: 1,
        podcastEpisodes: [episode],
        coverPath: '/mnt/podcasts/Show/cover.jpg',
        changed: sinon.spy(),
        save: sinon.stub().resolves()
      }
      const existingLibraryItem = {
        id: 'li-pod-1',
        mediaType: 'podcast',
        relPath: 'Show',
        path: '/mnt/podcasts/Show',
        isFile: false,
        isMissing: false,
        libraryFiles: [newLibFile],
        getMedia: sinon.stub().resolves(media),
        changed: sinon.spy(),
        save: sinon.stub().resolves()
      }
      const libraryItemData = new LibraryItemScanData({
        libraryFolderId: 'folder-1',
        libraryId: 'lib-1',
        mediaType: 'podcast',
        ino: '900',
        path: '/mnt/podcasts/Show',
        relPath: 'Show',
        libraryFiles: [newLibFile]
      })
      libraryItemData.libraryFilesModified = [{ old: oldLibFile, new: newLibFile }]
      const libraryScan = { addLog: sinon.spy() }

      const probeStub = sinon.stub(AudioFileScanner, 'executeMediaFileScans').resolves([])
      sinon.stub(PodcastScanner, 'getPodcastMetadataFromScanData').resolves({ title: 'Show' })
      sinon.stub(PodcastScanner, 'saveMetadataFile').resolves()

      const result = await PodcastScanner.rescanExistingPodcastLibraryItem(existingLibraryItem, libraryItemData, { metadataPrecedence: ['folderStructure'] }, libraryScan)

      expect(result.wasUpdated).to.be.true
      expect(probeStub.called).to.be.false
      expect(episode.audioFile.ino).to.equal('909')
      expect(episode.audioFile.metadata.ctimeMs).to.equal(1710000000000)
      expect(episode.audioFile.duration).to.equal(1800)
      expect(episode.changed.calledWith('audioFile', true)).to.be.true
      expect(episode.save.calledOnce).to.be.true
    })
  })
})

const { expect } = require('chai')
const sinon = require('sinon')

const Database = require('../../server/Database')
const jwt = require('../../server/libs/jsonwebtoken')
const SocketAuthority = require('../../server/SocketAuthority')
const { makeUser, connectUsers } = require('./socketTestUtils')

describe('SocketAuthority', () => {
  let sockets

  afterEach(() => {
    sockets?.restore()
    sockets = null
  })

  describe('libraryEmitter', () => {
    it('sends only to users who can access the library', () => {
      const admin = makeUser('admin', 'admin')
      const allLibraries = makeUser('all', 'user')
      const libraryA = makeUser('a', 'user', { accessAllLibraries: false, librariesAccessible: ['lib-a'] })
      const libraryB = makeUser('b', 'user', { accessAllLibraries: false, librariesAccessible: ['lib-b'] })
      sockets = connectUsers([admin, allLibraries, libraryA, libraryB])

      SocketAuthority.libraryEmitter('author_updated', { id: 'author-1', libraryId: 'lib-b' }, 'lib-b')

      expect(sockets.received('admin', 'author_updated')).to.have.length(1)
      expect(sockets.received('all', 'author_updated')).to.have.length(1)
      expect(sockets.received('b', 'author_updated')).to.deep.equal([{ id: 'author-1', libraryId: 'lib-b' }])
      expect(sockets.received('a', 'author_updated')).to.have.length(0)
    })
  })
})

// Reload both modules together so the TokenManager class whose secret we set is the one SocketAuthority uses.
// restoreModules puts the shared instances back for the other tests.
function loadSocketAuthority() {
  const paths = [require.resolve('../../server/SocketAuthority'), require.resolve('../../server/auth/TokenManager')]
  const originals = paths.map((path) => require.cache[path])
  paths.forEach((path) => delete require.cache[path])
  const [SocketAuthority, TokenManager] = paths.map((path) => require(path))
  const restoreModules = () => {
    paths.forEach((path, i) => {
      if (originals[i]) require.cache[path] = originals[i]
      else delete require.cache[path]
    })
  }
  return { SocketAuthority, TokenManager, restoreModules }
}

describe('SocketAuthority socket authentication', () => {
  const secret = 'test-jwt-secret'
  const userId = 'user-uuid-1'

  let SocketAuthority
  let TokenManager
  let restoreModules
  let tokenManager
  let socket
  let user
  let userModel

  beforeEach(() => {
    ;({ SocketAuthority, TokenManager, restoreModules } = loadSocketAuthority())
    TokenManager.TokenSecret = secret
    tokenManager = new TokenManager()

    socket = { id: 'socket-1', emit: sinon.spy() }
    SocketAuthority.clients[socket.id] = { id: socket.id, socket, connected_at: Date.now() }
    SocketAuthority.Server = { playbackSessionManager: { sessions: [] } }
    sinon.stub(SocketAuthority, 'adminEmitter')

    user = {
      id: userId,
      username: 'testuser',
      isActive: true,
      isAdminOrUp: false,
      toJSONForPublic: () => ({ id: userId }),
      save: sinon.stub().resolves()
    }
    userModel = {
      getUserById: sinon.stub().resolves(user),
      getUserByIdOrOldId: sinon.stub().resolves(user)
    }
    sinon.stub(Database, 'userModel').get(() => userModel)
  })

  afterEach(() => {
    sinon.restore()
    restoreModules()
  })

  describe('authenticateSocket', () => {
    it('authenticates a socket with a socket ticket', async () => {
      await SocketAuthority.authenticateSocket(socket, tokenManager.generateSocketTicket(user))

      expect(SocketAuthority.clients[socket.id].user).to.equal(user)
      expect(socket.emit.calledWith('init', { userId, username: 'testuser' })).to.be.true
      expect(socket.emit.calledWith('auth_failed')).to.be.false
    })

    it('rejects an expired socket ticket', async () => {
      const expired = jwt.sign({ userId, type: 'socket', exp: Math.floor(Date.now() / 1000) - 10 }, secret)

      await SocketAuthority.authenticateSocket(socket, expired)

      expect(socket.emit.calledWith('auth_failed', { message: 'Token expired' })).to.be.true
      expect(SocketAuthority.clients[socket.id].user).to.be.undefined
    })

    it('rejects a socket ticket signed with another secret', async () => {
      const forged = jwt.sign({ userId, type: 'socket' }, 'other-secret', { expiresIn: 60 })

      await SocketAuthority.authenticateSocket(socket, forged)

      expect(socket.emit.calledWith('auth_failed', { message: 'Invalid token' })).to.be.true
      expect(SocketAuthority.clients[socket.id].user).to.be.undefined
    })

    it('rejects a socket ticket for a missing user', async () => {
      userModel.getUserById.resolves(null)

      await SocketAuthority.authenticateSocket(socket, tokenManager.generateSocketTicket(user))

      expect(socket.emit.calledWith('auth_failed', { message: 'Invalid token' })).to.be.true
    })

    it('rejects a socket ticket for an inactive user', async () => {
      user.isActive = false

      await SocketAuthority.authenticateSocket(socket, tokenManager.generateSocketTicket(user))

      expect(socket.emit.calledWith('auth_failed', { message: 'Invalid user' })).to.be.true
      expect(SocketAuthority.clients[socket.id].user).to.be.undefined
    })

    it('still authenticates with an access token', async () => {
      await SocketAuthority.authenticateSocket(socket, tokenManager.generateTempAccessToken(user))

      expect(SocketAuthority.clients[socket.id].user).to.equal(user)
      expect(socket.emit.calledWith('init')).to.be.true
    })

    it('rejects a refresh token', async () => {
      await SocketAuthority.authenticateSocket(socket, tokenManager.generateRefreshToken(user))

      expect(socket.emit.calledWith('auth_failed', { message: 'Invalid token' })).to.be.true
      expect(SocketAuthority.clients[socket.id].user).to.be.undefined
    })
  })
})

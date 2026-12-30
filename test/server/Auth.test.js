const { expect } = require('chai')
const sinon = require('sinon')
const passport = require('passport')

const Auth = require('../../server/Auth')
const Logger = require('../../server/Logger')

describe('Auth', () => {
  const user = { id: 'user-1', username: 'testuser' }

  let originalRouterBasePath
  let auth
  let routes

  beforeEach(() => {
    originalRouterBasePath = global.RouterBasePath
    global.RouterBasePath = '/audiobookshelf'
    for (const level of ['debug', 'info', 'warn', 'error']) sinon.stub(Logger, level)

    auth = new Auth()
    sinon.stub(auth, 'getUserLoginResponsePayload').callsFake(async (user) => ({ user: { id: user.id } }))

    routes = {}
    const addRoute =
      (method) =>
      (path, ...handlers) => {
        routes[`${method} ${path}`] = handlers
      }
    auth.initAuthRoutes({ get: addRoute('GET'), post: addRoute('POST') })
  })

  afterEach(() => {
    sinon.restore()
    global.RouterBasePath = originalRouterBasePath
  })

  function createRes() {
    const res = { statusCode: 200, cookies: {} }
    res.status = sinon.stub().callsFake((code) => {
      res.statusCode = code
      return res
    })
    res.json = sinon.spy()
    res.send = sinon.spy()
    res.cookie = sinon.stub().callsFake((name, value) => {
      res.cookies[name] = value
    })
    res.redirect = sinon.spy()
    return res
  }

  const redirectUrl = (res) => res.redirect.firstCall.args.at(-1)

  describe('POST /auth/refresh', () => {
    let handleRefreshToken

    beforeEach(() => {
      handleRefreshToken = sinon.stub(auth.tokenManager, 'handleRefreshToken').resolves({ accessToken: 'new-access', refreshToken: 'new-refresh', user })
    })

    async function refresh(req) {
      const res = createRes()
      await routes['POST /auth/refresh'][0]({ cookies: {}, headers: {}, ...req }, res)
      return res
    }

    it('rejects a request that only has the refresh token cookie', async () => {
      const res = await refresh({ cookies: { refresh_token: 'cookie-token' } })

      expect(res.statusCode).to.equal(401)
      expect(res.json.calledOnceWith({ error: 'No refresh token provided' })).to.be.true
      expect(handleRefreshToken.called).to.be.false
    })

    it('returns both tokens for a refresh token in the header', async () => {
      const res = await refresh({ headers: { 'x-refresh-token': 'header-token' } })

      expect(res.statusCode).to.equal(200)
      expect(res.json.firstCall.args[0].user).to.deep.equal({ id: user.id, accessToken: 'new-access', refreshToken: 'new-refresh' })
    })

    it('uses the header when the cookie is also present', async () => {
      await refresh({ cookies: { refresh_token: 'cookie-token' }, headers: { 'x-refresh-token': 'header-token' } })

      expect(handleRefreshToken.calledOnce).to.be.true
      expect(handleRefreshToken.firstCall.args[0]).to.equal('header-token')
    })

    it('responds 401 when the refresh token is not valid', async () => {
      handleRefreshToken.resolves({ error: 'Invalid refresh token' })

      const res = await refresh({ headers: { 'x-refresh-token': 'header-token' } })

      expect(res.statusCode).to.equal(401)
      expect(res.json.calledOnceWith({ error: 'Invalid refresh token' })).to.be.true
    })
  })

  describe('GET /auth/openid/callback', () => {
    const sessionKey = 'oidc:example.com'
    const callbackUrl = 'https://books.example.com/audiobookshelf/login'

    beforeEach(() => {
      sinon.stub(auth.oidcAuthStrategy, 'getStrategy').returns({ _key: sessionKey })
      sinon.stub(auth.tokenManager, 'createTokensAndSession').resolves({ accessToken: 'new-access', refreshToken: 'new-refresh' })
      sinon.stub(auth.tokenManager, 'setRefreshTokenCookie').callsFake((req, res, token) => res.cookie('refresh_token', token))
      // Like the real strategy, remove the session entry before calling back
      sinon.stub(passport, 'authenticate').callsFake((name, options, callback) => (req) => {
        delete req.session[sessionKey]
        callback(null, user)
      })
    })

    async function openIdCallback({ session, cookies = {}, query = {} }) {
      const [authenticate, onSuccess] = routes['GET /auth/openid/callback']
      const res = createRes()
      const req = { cookies, query, session: session ? { [sessionKey]: session } : {}, logIn: (user, done) => done() }
      req.user = user
      let succeeded = false
      authenticate(req, res, () => {
        succeeded = true
      })
      if (succeeded) await onSuccess(req, res)
      return res
    }

    it('redirects a web login without tokens in the URL and sets the refresh token cookie', async () => {
      const res = await openIdCallback({ session: { state: 's' }, cookies: { auth_method: 'openid', auth_cb: callbackUrl } })

      expect(redirectUrl(res)).to.equal(callbackUrl)
      expect(res.cookies.refresh_token).to.equal('new-refresh')
      expect(res.json.called).to.be.false
    })

    it('adds the state to a callback URL with and without a query', async () => {
      const withoutQuery = await openIdCallback({ session: { state: 's' }, cookies: { auth_cb: callbackUrl, auth_state: 'a&b' } })
      const withQuery = await openIdCallback({ session: { state: 's' }, cookies: { auth_cb: `${callbackUrl}?redirect=%2Flibrary`, auth_state: 'a&b' } })

      expect(redirectUrl(withoutQuery)).to.equal(`${callbackUrl}?state=a%26b`)
      expect(redirectUrl(withQuery)).to.equal(`${callbackUrl}?redirect=%2Flibrary&state=a%26b`)
    })

    it('does not return tokens for a web login when the auth_method cookie says it is a mobile login', async () => {
      const res = await openIdCallback({ session: { state: 's' }, cookies: { auth_method: 'openid-mobile', auth_cb: callbackUrl } })

      expect(redirectUrl(res)).to.equal(callbackUrl)
      expect(res.json.called).to.be.false
    })

    it('returns both tokens for a mobile login', async () => {
      const res = await openIdCallback({ session: { state: 's', mobile: 'audiobookshelf://oauth' }, query: { code_verifier: 'verifier' } })

      expect(res.json.firstCall.args[0].user).to.deep.equal({ id: user.id, accessToken: 'new-access', refreshToken: 'new-refresh' })
      expect(res.redirect.called).to.be.false
    })

    it('redirects to the login page when there is no session, whatever the auth_method cookie says', async () => {
      const res = await openIdCallback({ cookies: { auth_method: 'openid-mobile' }, query: { code: 'secret-code' } })

      expect(redirectUrl(res)).to.match(/^\/audiobookshelf\/login\?error=.*#$/)
      expect(redirectUrl(res)).to.not.include('secret-code')
      expect(res.send.called).to.be.false
    })

    it('redirects a failed web login to the login page, replacing any fragment', async () => {
      passport.authenticate.callsFake((name, options, callback) => () => callback(null, null, 'Unauthorized'))

      const res = await openIdCallback({ session: { state: 's' }, query: { code: 'secret-code' } })

      expect(redirectUrl(res)).to.equal('/audiobookshelf/login?error=Unauthorized&autoLaunch=0#')
    })

    it('responds with a status when a mobile client has no session', async () => {
      const res = await openIdCallback({ query: { code: 'secret-code', code_verifier: 'verifier' } })

      expect(res.statusCode).to.equal(400)
      expect(res.send.calledOnceWith('No session')).to.be.true
    })
  })

  describe('GET /auth/openid/mobile-redirect', () => {
    function mobileRedirect(query) {
      const res = createRes()
      routes['GET /auth/openid/mobile-redirect'][0]({ query }, res)
      return res
    }

    it('redirects to the app once for a known state', () => {
      auth.oidcAuthStrategy.openIdAuthSession.set('state-1', { mobile_redirect_uri: 'audiobookshelf://oauth' })

      expect(redirectUrl(mobileRedirect({ state: 'state-1', code: 'secret-code' }))).to.equal('audiobookshelf://oauth?code=secret-code&state=state-1')
      expect(redirectUrl(mobileRedirect({ state: 'state-1', code: 'secret-code' }))).to.match(/^\/audiobookshelf\/login\?error=/)
    })

    it('redirects errors to the login page without the code, replacing any fragment', () => {
      auth.oidcAuthStrategy.openIdAuthSession.set('state-2', {})

      for (const query of [{ state: 'unknown', code: 'secret-code' }, { code: 'secret-code' }, { state: 'state-2', code: 'secret-code' }]) {
        const res = mobileRedirect(query)

        expect(redirectUrl(res)).to.match(/^\/audiobookshelf\/login\?error=.*&autoLaunch=0#$/)
        expect(redirectUrl(res)).to.not.include('secret-code')
        expect(res.send.called).to.be.false
      }
    })
  })
})

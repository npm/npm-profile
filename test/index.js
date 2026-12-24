const { test } = require('node:test')
const assert = require('node:assert/strict')
const tnock = require('./fixtures/tnock.js')
const profile = require('..')

const registry = 'https://registry.npmjs.org/'

test('get', async t => {
  const srv = tnock(t, registry)
  const getUrl = '/-/npm/v1/user'
  srv.get(getUrl).reply(function () {
    const auth = this.req.headers.authorization
    assert.ok(!auth, 'no authorization info sent')
    return [auth ? 200 : 401, '', {}]
  })
  await assert.rejects(profile.get(), { code: 'E401' })

  srv.get(getUrl).reply(function () {
    const auth = this.req.headers.authorization
    assert.deepEqual(auth, ['Bearer deadbeef'], 'got auth header')
    return [auth ? 200 : 401, { auth: 'bearer' }, {}]
  })
  assert.deepEqual(await profile.get({
    '//registry.npmjs.org/:_authToken': 'deadbeef',
  }), { auth: 'bearer' })

  srv.get(getUrl).reply(function () {
    const auth = this.req.headers.authorization
    assert.match(auth[0], /^Basic /, 'got basic auth')
    const [username, password] = Buffer.from(
      auth[0].match(/^Basic (.*)$/)[1], 'base64'
    ).toString('utf8').split(':')
    assert.equal(username, 'abc', 'got username')
    assert.equal(password, '123', 'got password')
    return [auth ? 200 : 401, { auth: 'basic' }, {}]
  })
  assert.deepEqual(await profile.get({
    '//registry.npmjs.org/:username': 'abc',
    // npm-related consumers expect passwords stored in base64 form.
    '//registry.npmjs.org/:_password': Buffer.from('123', 'utf8').toString('base64'),
  }), { auth: 'basic' })

  srv.get(getUrl).reply(function () {
    const auth = this.req.headers.authorization
    const otp = this.req.headers['npm-otp']
    assert.deepEqual(auth, ['Bearer deadbeef'], 'got auth header')
    assert.deepEqual(otp, ['1234'], 'got otp token')
    return [auth ? 200 : 401, { auth: 'bearer', otp: !!otp }, {}]
  })
  assert.deepEqual(await profile.get({
    otp: '1234',
    '//registry.npmjs.org/:_authToken': 'deadbeef',
  }), { auth: 'bearer', otp: true })
})

test('set', async t => {
  const prof = { user: 'zkat', github: 'zkat' }
  tnock(t, registry).post('/-/npm/v1/user', {
    github: 'zkat',
    email: null,
  }).reply(200, prof)
  assert.deepEqual(await profile.set({
    github: 'zkat',
    email: '',
  }), prof, 'got the profile data in return')
})

test('listTokens', async t => {
  const tokens = [
    { key: 'sha512-hahaha', token: 'blah' },
    { key: 'sha512-meh', token: 'bleh' },
  ]
  tnock(t, registry).get('/-/npm/v1/tokens').reply(200, {
    objects: tokens,
    total: 2,
    urls: {},
  })
  assert.deepEqual(await profile.listTokens(), tokens)
})

test('loginCouch happy path', async t => {
  tnock(t, registry)
    .put('/-/user/org.couchdb.user:blerp')
    .reply(201, { ok: true })
  assert.deepEqual(await profile.loginCouch('blerp', 'password'), {
    ok: true,
    username: 'blerp',
  })
})

test('login fallback to couch', async t => {
  tnock(t, registry)
    .put('/-/user/org.couchdb.user:blerp')
    .reply(201, { ok: true })
    .post('/-/v1/login')
    .reply(404, { error: 'not found' })
  const opener = url => assert.fail(`called opener: ${url}`)
  const prompter = async () => ({
    username: 'blerp',
    password: 'prelb',
    email: 'blerp@blerp.blerp',
  })
  assert.deepEqual(await profile.login(opener, prompter), {
    ok: true,
    username: 'blerp',
  })
})

test('login fallback to couch when web login fails cancels opener promise', async t => {
  const loginUrl = 'https://www.npmjs.com/login?next=/login/cli/123'
  tnock(t, registry)
    .put('/-/user/org.couchdb.user:blerp')
    .reply(201, { ok: true })
    .post('/-/v1/login')
    .reply(200, {
      loginUrl,
      doneUrl: 'https://registry.npmjs.org:443/-/v1/done?sessionId=123',
    })
    .get('/-/v1/done?sessionId=123')
    .reply(404, { error: 'Not found' })

  let cancelled = false
  const opener = async (url, { signal }) => {
    assert.equal(url, loginUrl)
    signal.addEventListener('abort', () => {
      cancelled = true
    })
  }
  const prompter = async () => ({
    username: 'blerp',
    password: 'prelb',
    email: 'blerp@blerp.blerp',
  })
  assert.deepEqual(await profile.login(opener, prompter), {
    ok: true,
    username: 'blerp',
  })
  assert.equal(cancelled, true)
})

test('web login done-check follows the configured registry origin and port', async t => {
  const mirror = 'https://mirror.example.com:8443/'
  const loginUrl = 'https://www.npmjs.com/login?next=/login/cli/123'
  tnock(t, mirror)
    .post('/-/v1/login')
    .reply(200, {
      loginUrl,
      doneUrl: 'https://registry.npmjs.org/-/v1/done?sessionId=123',
    })
    .get('/-/v1/done?sessionId=123')
    .reply(200, { token: 'success' })
  const opener = async url => {
    assert.equal(url, loginUrl, 'browser still opens the canonical login url')
  }
  assert.deepEqual(await profile.loginWeb(opener, { registry: mirror }), {
    token: 'success',
  })
})

test('web login done-check preserves the registry path prefix', async t => {
  const proxy = 'https://corp.example.com/npm-proxy/'
  const loginUrl = 'https://www.npmjs.com/login?next=/login/cli/456'
  tnock(t, 'https://corp.example.com')
    .post('/npm-proxy/-/v1/login')
    .reply(200, {
      loginUrl,
      doneUrl: 'https://registry.npmjs.org/-/v1/done?sessionId=456',
    })
    .get('/npm-proxy/-/v1/done?sessionId=456')
    .reply(200, { token: 'prefixed' })
  assert.deepEqual(await profile.loginWeb(async () => {}, { registry: proxy }), {
    token: 'prefixed',
  })
})

test('web login done-check does not double the registry path prefix', async t => {
  const proxy = 'https://corp.example.com/npm-proxy/'
  const loginUrl = 'https://www.npmjs.com/login?next=/login/cli/654'
  tnock(t, 'https://corp.example.com')
    .post('/npm-proxy/-/v1/login')
    .reply(200, {
      loginUrl,
      doneUrl: 'https://registry.npmjs.org/npm-proxy/-/v1/done?sessionId=654',
    })
    .get('/npm-proxy/-/v1/done?sessionId=654')
    .reply(200, { token: 'not-doubled' })
  assert.deepEqual(await profile.loginWeb(async () => {}, { registry: proxy }), {
    token: 'not-doubled',
  })
})

test('web login through a mirror succeeds without falling back to couch', async t => {
  const mirror = 'https://mirror.example.com/'
  const loginUrl = 'https://www.npmjs.com/login?next=/login/cli/789'
  tnock(t, mirror)
    .post('/-/v1/login')
    .reply(200, {
      loginUrl,
      doneUrl: 'https://registry.npmjs.org/-/v1/done?sessionId=789',
    })
    .get('/-/v1/done?sessionId=789')
    .reply(200, { token: 'success' })
  const prompter = () => assert.fail('should not fall back to couch prompter')
  assert.deepEqual(await profile.login(async () => {}, prompter, { registry: mirror }), {
    token: 'success',
  })
})

test('web login leaves a non-canonical done host untouched', async t => {
  const mirror = 'https://mirror.example.com/'
  const loginUrl = 'https://www.npmjs.com/login?next=/login/cli/abc'
  tnock(t, mirror)
    .post('/-/v1/login')
    .reply(200, {
      loginUrl,
      doneUrl: 'https://auth.example.com/-/v1/done?sessionId=abc',
    })
  tnock(t, 'https://auth.example.com')
    .get('/-/v1/done?sessionId=abc')
    .reply(200, { token: 'custom-host' })
  assert.deepEqual(await profile.loginWeb(async () => {}, { registry: mirror }), {
    token: 'custom-host',
  })
})

test('loginWeb fail, just testing default opts setting', t => {
  tnock(t, registry)
    .post('/-/v1/login')
    .reply(404, { error: 'not found' })
  const opener = url => assert.fail(`called opener: ${url}`)
  return assert.rejects(profile.loginWeb(opener), {
    message: 'Web login not supported',
  })
})

test('listTokens multipage', async t => {
  const tokens1 = [
    { key: 'sha512-hahaha', token: 'blah' },
    { key: 'sha512-meh', token: 'bleh' },
  ]
  const tokens2 = [
    { key: 'sha512-ugh', token: 'blih' },
    { key: 'sha512-ohno', token: 'bloh' },
  ]
  const tokens3 = [{ key: 'sha512-stahp', token: 'bluh' }]
  const srv = tnock(t, registry)
  srv.get('/-/npm/v1/tokens').reply(200, {
    objects: tokens1,
    total: 2,
    urls: { next: '/idk/some/other/one' },
  })
  srv.get('/idk/some/other/one').reply(200, {
    objects: tokens2,
    total: 2,
    urls: { next: '/-/npm/last/one-i-swear' },
  })
  srv.get('/-/npm/last/one-i-swear').reply(200, {
    objects: tokens3,
    total: 1,
    urls: {},
  })
  assert.deepEqual(
    await profile.listTokens(),
    tokens1.concat(tokens2, tokens3),
    'supports multi-URL token requests and concats them'
  )
})

test('removeToken', async t => {
  tnock(t, registry).delete('/-/npm/v1/tokens/token/deadbeef').reply(200)
  assert.equal(await profile.removeToken('deadbeef'), null, 'null return value on success')
})

test('createToken', async t => {
  const base = {
    password: 'secretPassw0rd!',
    readonly: true,
    cidr_whitelist: ['8.8.8.8/32', '127.0.0.1', '192.168.1.1'],
  }
  const obj = {
    token: 'deadbeef',
    key: 'sha512-badc0ffee',
    created: new Date().toString(),
  }
  tnock(t, registry).post('/-/npm/v1/tokens', base).reply(200, obj)
  assert.deepEqual(await profile.createToken(
    base.password,
    base.readonly,
    base.cidr_whitelist
  ), obj, 'got the right return value')
})

const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const profile = require('..')
const http = require('node:http')
const timers = require('node:timers/promises')
const PORT = +process.env.PORT || 0

let reg

// track requests made so that any change is noticed
const requests = []

let retryTimer = null
let retryAgain = 0

const server = http.createServer((q, s) => {
  // Retries are nondeterministic
  // We should get SOME retrying, but can't know the amount
  const reqLog = `${q.method} ${q.url}`
  if (reqLog !== requests[requests.length - 1] ||
      reqLog !== requests[requests.length - 2] ||
      reqLog.indexOf(' /retry') === -1) {
    requests.push(reqLog)
  }
  let body = ''
  q.on('data', c => {
    body += c
  })
  q.on('end', () => {
    try {
      body = JSON.parse(body)
    } catch (er) {
      body = undefined
    }
    switch (q.url) {
      case '/weblogin/-/v1/login':
        return respond(s, 200, {
          loginUrl: 'http://example.com/blerg',
          doneUrl: reg + '/weblogin/-/v1/login/blerg',
        })

      case '/weblogin/-/v1/login/blerg':
        return respond(s, 200, { token: 'blerg' })

      case '/couchdb/-/user/org.couchdb.user:user':
        if (body && body.name === 'user' && body.password === 'pass') {
          body.token = 'blerg'
          return respond(s, 201, body)
        } else {
          return respond(s, 403, { error: 'nope' })
        }

      case '/couchdb/-/user/org.couchdb.user:nemo':
        return respond(s, 400, { error: 'invalid request' })

      case '/couchdb/-/user/org.couchdb.user:exists':
        return respond(s, 409, { error: 'conflict' })

      case '/couchdb/-/user/org.couchdb.user:exists?write=true':
        return respond(s, 200, {
          name: 'exists',
          _rev: 'goodbloodmoon',
          roles: ['yabba', 'dabba', 'doo'],
          email: 'i@izs.me',
        })

      case '/couchdb/-/user/org.couchdb.user:exists/-rev/goodbloodmoon':
        // make sure we got the stuff we wanted.
        if (body && body.roles &&
            body.roles.join(',') === 'yabba,dabba,doo' &&
            body.email === 'i@izs.me' &&
            body.password === 'pass' &&
            body._rev === 'goodbloodmoon') {
          return respond(s, 201, { ok: 'created', token: 'blerg' })
        } else {
          return respond(s, 403, {
            error: 'what are you even doing?',
            sentBody: body,
          })
        }

      case '/501/-/v1/login':
      case '/501/-/v1/login/blerg':
      case '/501/-/user/org.couchdb.user:user':
        return respond(s, 501, { pwn: 'witaf idk lol' })

      case '/notoken/-/v1/login':
        return respond(s, 200, {
          loginUrl: 'http://example.com/blerg',
          doneUrl: reg + '/notoken/-/v1/login/blerg',
        })
      case '/notoken/-/v1/login/blerg':
        return respond(s, 200, { oh: 'no' })

      case '/retry-after/-/v1/login':
        return respond(s, 200, {
          loginUrl: 'http://www.example.com/blerg',
          doneUrl: reg + '/retry-after/-/v1/login/blerg',
        })

      case '/retry-after/-/v1/login/blerg':
        if (!retryTimer) {
          retryTimer = Date.now() + 250
        }

        if (retryTimer > Date.now()) {
          const newRTA = (retryTimer - Date.now()) / 1000
          s.setHeader('retry-after', newRTA)
          return respond(s, 202, {})
        } else {
          retryTimer = null
          return respond(s, 200, { token: 'blerg' })
        }

      case '/retry-again/-/v1/login':
        return respond(s, 200, {
          loginUrl: 'http://www.example.com/blerg',
          doneUrl: reg + '/retry-again/-/v1/login/blerg',
        })

      case '/retry-again/-/v1/login/blerg':
        retryAgain++

        if (retryAgain < 5) {
          return respond(s, 202, {})
        } else {
          retryAgain = 0
          return respond(s, 200, { token: 'blerg' })
        }

      case '/retry-long-time/-/v1/login':
        return respond(s, 200, {
          loginUrl: 'http://www.example.com/loooooong',
          doneUrl: reg + '/retry-long-time/-/v1/login/loooooong',
        })

      case '/retry-long-time/-/v1/login/loooooong': {
        s.setHeader('retry-after', 60 * 1000)
        return respond(s, 202, {})
      }

      case '/invalid-login/-/v1/login':
        return respond(s, 200, { salt: 'im helping' })

      case '/invalid-login-url/-/v1/login':
        return respond(s, 200, {
          loginUrl: 'ftp://this.is/not-a-webpage/now/is/it?',
          doneUrl: reg + '/invalid-done/-/v1/login',
        })

      case '/invalid-done/-/v1/login':
        return respond(s, 200, {
          loginUrl: 'http://www.example.com/blerg',
          doneUrl: reg + '/invalid-done/-/v1/login/blerg',
        })
      case '/invalid-done/-/v1/login/blerg':
        return respond(s, 299, { salt: 'im helping' })

      default:
        return respond(s, 404, { error: 'not found' })
    }
  })
})

const respond = (s, code, body) => {
  s.statusCode = code || 200
  s.setHeader('connection', 'close')
  s.end(JSON.stringify(body || {}))
}

before(async () => {
  server.listen(PORT)
  await once(server, 'listening')
  reg = 'http://localhost:' + server.address().port
})

after(async () => {
  await new Promise((resolve, reject) => {
    server.close(err => err ? reject(err) : resolve())
  })
})

test('login web', async () => {
  let calledOpener = false
  const opener = async () => new Promise(resolve => {
    calledOpener = true
    resolve()
  })

  assert.partialDeepStrictEqual(await profile.loginWeb(opener, {
    registry: reg + '/weblogin/',
  }), { token: 'blerg' })

  assert.equal(calledOpener, true)
})

test('webAuthCheckLogin', async () => {
  assert.partialDeepStrictEqual(await profile.webAuthCheckLogin(reg + '/weblogin/-/v1/login/blerg', {
    registry: reg + '/weblogin/',
  }), { token: 'blerg' })
})

test('login web by default', async () => {
  let calledOpener = false

  const opener = () => new Promise(resolve => {
    calledOpener = true
    resolve()
  })

  const prompter = () => {
    throw new Error('should not do this')
  }

  assert.partialDeepStrictEqual(await profile.login(opener, prompter, {
    registry: reg + '/weblogin/',
  }), { token: 'blerg' })

  assert.equal(calledOpener, true)
})

test('login couch', async t => {
  const registry = reg + '/couchdb/'
  const expect = { token: 'blerg' }
  await t.test('login as new user', async () =>
    assert.partialDeepStrictEqual(await profile.loginCouch('user', 'pass', { registry }), expect))

  await t.test('login as existing user', async () =>
    assert.partialDeepStrictEqual(await profile.loginCouch('exists', 'pass', { registry }), expect))

  const expectedErr = {
    code: 'E400',
    statusCode: 400,
    method: 'PUT',
    message: 'There is no user with the username "nemo".',
  }
  await t.test('unknown user', () =>
    assert.rejects(profile.loginCouch('nemo', 'pass', { registry }), expectedErr))
})

test('login fallback to couch', async () => {
  let calledPrompter = false

  const opener = () => new Promise(() => {
    throw new Error('should not call opener')
  })

  const prompter = () => {
    return new Promise((resolve) => {
      calledPrompter = true
      resolve({
        username: 'user',
        password: 'pass',
        email: 'i@izs.me',
      })
    })
  }

  assert.partialDeepStrictEqual(await profile.login(opener, prompter, {
    registry: reg + '/couchdb/',
  }), { token: 'blerg' })

  assert.equal(calledPrompter, true)
})

test('501s', async t => {
  const opener = () => {
    throw new Error('poop')
  }
  const prompter = () => new Promise(resolve => resolve({
    username: 'user',
    password: 'pass',
    email: 'i@izs.me',
  }))

  const registry = reg + '/501/'

  const expectErr = {
    code: 'E501',
    body: {
      pwn: 'witaf idk lol',
    },
  }

  await t.test('login', () =>
    assert.rejects(profile.login(opener, prompter, { registry }), expectErr))

  await t.test('loginWeb', () =>
    assert.rejects(profile.loginWeb(opener, { registry }), expectErr))

  await t.test('loginCouch', () =>
    assert.rejects(profile.loginCouch('user', 'pass', { registry }), expectErr))
})

test('fail at login step', async () => {
  const registry = reg + '/invalid-login/'
  const opener = () => new Promise(resolve => resolve())
  const prompter = () => {
    throw new Error('should not do this')
  }
  const expectedErr = {
    statusCode: 200,
    code: 'E200',
    method: 'POST',
    uri: reg + '/invalid-login/-/v1/login',
    body: {
      salt: 'im helping',
    },
    message: 'Invalid response from web login endpoint',
  }
  await assert.rejects(profile.login(opener, prompter, { registry }), expectedErr)
})

test('fail at login step by having an invalid url', async () => {
  const registry = reg + '/invalid-login-url/'
  const opener = () => new Promise(resolve => resolve())
  const prompter = () => {
    throw new Error('should not do this')
  }
  const expectedErr = {
    statusCode: 200,
    code: 'E200',
    method: 'POST',
    uri: reg + '/invalid-login-url/-/v1/login',
    body: {
      loginUrl: 'ftp://this.is/not-a-webpage/now/is/it?',
      doneUrl: reg + '/invalid-done/-/v1/login',
    },
    message: 'Invalid response from web login endpoint',
  }
  await assert.rejects(profile.login(opener, prompter, { registry }), expectedErr)
})

test('fail at the done step', async () => {
  const registry = reg + '/invalid-done/'
  const opener = () => new Promise(resolve => resolve())
  const prompter = () => {
    throw new Error('should not do this')
  }
  const expectedErr = {
    statusCode: 299,
    code: 'E299',
    method: 'GET',
    uri: reg + '/invalid-done/-/v1/login/blerg',
    body: {
      salt: 'im helping',
    },
    message: 'Invalid response from web login endpoint',
  }
  await assert.rejects(profile.login(opener, prompter, { registry }), expectedErr)
})

test('notoken response from login endpoint (status 200, bad data)', async t => {
  const registry = reg + '/notoken/'

  const opener = () => new Promise(resolve => resolve())
  const prompter = () => {
    throw new Error('should not do this')
  }

  const expectedErr = {
    code: 'E200',
    statusCode: 200,
    method: 'GET',
    uri: registry + '-/v1/login/blerg',
    body: {
      oh: 'no',
    },
    message: 'Invalid response from web login endpoint',
  }

  await t.test('loginWeb', () =>
    assert.rejects(profile.loginWeb(opener, { registry }), expectedErr))

  await t.test('login with fallback', () =>
    assert.rejects(profile.login(opener, prompter, { registry }), expectedErr))
})

test('retry-after 202 response', async t => {
  const registry = reg + '/retry-after/'

  const opener = () => new Promise(resolve => resolve())
  const prompter = () => {
    throw new Error('should not do this')
  }

  const expect = { token: 'blerg' }

  await t.test('loginWeb', async () =>
    assert.partialDeepStrictEqual(await profile.loginWeb(opener, { registry }), expect))
  await t.test('login', async () =>
    assert.partialDeepStrictEqual(await profile.login(opener, prompter, { registry }), expect))
})

test('no retry-after 202 response', async t => {
  const registry = reg + '/retry-again/'

  const opener = () => new Promise(resolve => resolve())
  const prompter = () => {
    throw new Error('should not do this')
  }

  const expect = { token: 'blerg' }

  await t.test('loginWeb', async () =>
    assert.partialDeepStrictEqual(await profile.loginWeb(opener, { registry }), expect))
  await t.test('login', async () =>
    assert.partialDeepStrictEqual(await profile.login(opener, prompter, { registry }), expect))
})

test('opener error with long 202 response', async t => {
  const registry = reg + '/retry-long-time/'

  const err = new Error('opener error')
  const throwOpener = async () => {
    await timers.setTimeout(100)
    throw err
  }
  const abortOpener = async () => {
    await timers.setTimeout(100, null, { signal: AbortSignal.timeout(10) })
  }
  const prompter = () => {
    throw new Error('should not do this')
  }

  await t.test('loginWeb', async () => {
    await assert.rejects(profile.loginWeb(throwOpener, { registry }), err)
    await assert.rejects(profile.loginWeb(abortOpener, { registry }), { name: 'AbortError' })
  })
  await t.test('login', async () => {
    await assert.rejects(profile.login(throwOpener, prompter, { registry }), err)
    await assert.rejects(profile.login(abortOpener, prompter, { registry }), { name: 'AbortError' })
  })
})

test('got expected requests', t => {
  t.assert.snapshot(requests)
})

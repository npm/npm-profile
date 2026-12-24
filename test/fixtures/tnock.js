'use strict'

const nock = require('nock')

module.exports = tnock
function tnock (t, host) {
  const server = nock(host)
  t.after(function () {
    server.done()
  })
  return server
}

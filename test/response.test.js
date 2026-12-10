'use strict'

const { test } = require('node:test')

const inject = require('../index')
const Response = require('../lib/response')

test('multiple calls to res.destroy should not be called', (t, done) => {
  t.plan(2)

  const mockReq = {}
  const res = new Response(mockReq, (err) => {
    t.assert.ok(err)
    t.assert.strictEqual(err.code, 'LIGHT_ECONNRESET')
    done()
  })

  res.destroy()
  res.destroy()
})

test('isLightMyRequest should be true', (t, done) => {
  t.plan(1)

  const res = new Response({}, () => {
    done()
  })
  t.assert.strictEqual(res.isLightMyRequest, true)
  res.destroy()
})

test('written chunks are not kept by the socket', (t, done) => {
  t.plan(3)

  const dispatch = function (_req, res) {
    res.writeHead(200)
    for (let i = 0; i < 100; i++) {
      res.write('hello')
    }
    res.end()
  }

  inject(dispatch, { method: 'GET', url: 'http://example.com:8080/hello' }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.payload, 'hello'.repeat(100))
    t.assert.strictEqual(res.raw.res.socket.writableLength, 0)
    done()
  })
})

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

for (const payloadAsStream of [false, true]) {
  const mode = payloadAsStream ? 'stream' : 'buffered'

  const readPayload = async (res) => {
    if (!payloadAsStream) return res.payload
    let payload = ''
    for await (const chunk of res.stream()) {
      payload += chunk
    }
    return payload
  }

  test(`${mode} mode - the body is not written to the socket`, async (t) => {
    t.plan(4)

    const written = []
    const dispatch = function (_req, res) {
      const write = res.socket.write
      res.socket.write = function (chunk) {
        written.push(chunk.toString())
        return write.apply(this, arguments)
      }
      t.assert.strictEqual(res.headersSent, false)
      res.write('hello')
      t.assert.strictEqual(res.headersSent, true)
      res.write(Buffer.from('world'))
      res.end()
    }

    const res = await inject(dispatch, { method: 'GET', url: 'http://example.com:8080/hello', payloadAsStream })
    t.assert.strictEqual(await readPayload(res), 'helloworld')
    t.assert.strictEqual(written.join('').includes('hello'), false)
  })

  test(`${mode} mode - write callbacks are called`, async (t) => {
    t.plan(4)

    const calls = []
    const dispatch = function (_req, res) {
      res.write('a', () => { calls.push('a') })
      res.write('b', 'utf8', () => { calls.push('b') })
      res.write(Buffer.from('c'), () => {
        calls.push('c')
        res.end()
      })
      t.assert.deepStrictEqual(calls, [])
    }

    const res = await inject(dispatch, { method: 'GET', url: 'http://example.com:8080/hello', payloadAsStream })
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.strictEqual(await readPayload(res), 'abc')
    t.assert.deepStrictEqual(calls, ['a', 'b', 'c'])
  })

  test(`${mode} mode - invalid writes are reported by http`, async (t) => {
    t.plan(3)

    const dispatch = function (_req, res) {
      t.assert.throws(() => res.write(42), { code: 'ERR_INVALID_ARG_TYPE' })

      // http counts the body to compare it with the content-length
      res.strictContentLength = true
      res.setHeader('content-length', 2)
      res.write('ok')
      res.end()
    }

    const res = await inject(dispatch, { method: 'GET', url: 'http://example.com:8080/hello', payloadAsStream })
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.strictEqual(await readPayload(res), 'ok')
  })
}

test('a write after the end is reported by http', async (t) => {
  t.plan(2)

  const dispatch = function (_req, res) {
    res.end('ok')
    res.write('late', (err) => {
      t.assert.strictEqual(err.code, 'ERR_STREAM_WRITE_AFTER_END')
    })
  }

  const res = await inject(dispatch, { method: 'GET', url: 'http://example.com:8080/hello' })
  t.assert.strictEqual(res.statusCode, 200)
})

test('a write in the callback of end is reported by http', async (t) => {
  t.plan(2)

  const dispatch = function (_req, res) {
    // Depending on the version of Node.js, this callback runs before or after
    // the response is destroyed
    res.end('ok', () => {
      res.write('late', (err) => {
        t.assert.strictEqual(err.code, 'ERR_STREAM_WRITE_AFTER_END')
      })
    })
  }

  const res = await inject(dispatch, { method: 'GET', url: 'http://example.com:8080/hello' })
  t.assert.strictEqual(res.payload, 'ok')
})

test('a write after destroy is reported by http', (t, done) => {
  t.plan(2)

  const dispatch = function (_req, res) {
    res.destroy()
    res.write('late', (err) => {
      t.assert.strictEqual(err.code, 'ERR_STREAM_DESTROYED')
      done()
    })
  }

  inject(dispatch, { method: 'GET', url: 'http://example.com:8080/hello' }, (err) => {
    t.assert.strictEqual(err.code, 'LIGHT_ECONNRESET')
  })
})

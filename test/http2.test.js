'use strict'

const { test } = require('node:test')
const inject = require('..')

test('injects an HTTP/2-only route without generating HTTP/1 connection headers', async t => {
  const dispatch = (req, res) => {
    if (req.httpVersionMajor !== 2) {
      res.statusCode = 505
      res.end()
      return
    }
    res.setHeader('x-test', 'ok')
    res.write(req.httpVersion)
    res.end()
  }
  const legacy = await inject(dispatch, { url: '/' })
  t.assert.strictEqual(legacy.statusCode, 505)
  t.assert.strictEqual(legacy.raw.req.httpVersion, '1.1')
  t.assert.ok(legacy.headers.connection)

  const result = await inject(dispatch, { http2: true, url: 'https://example.com/hello?q=1' })
  t.assert.strictEqual(result.statusCode, 200)
  t.assert.strictEqual(result.payload, '2.0')
  t.assert.strictEqual(result.raw.req.httpVersionMinor, 0)
  t.assert.strictEqual(result.raw.req.headers[':authority'], 'example.com')
  t.assert.strictEqual(result.raw.req.headers[':method'], 'GET')
  t.assert.strictEqual(result.raw.req.headers[':scheme'], 'https')
  t.assert.strictEqual(result.raw.req.headers[':path'], '/hello?q=1')
  t.assert.strictEqual(result.headers.connection, undefined)
  t.assert.strictEqual(result.headers['transfer-encoding'], undefined)
  t.assert.strictEqual(result.headers['x-test'], 'ok')
})

test('does not send HTTP/1 chunk framing on HTTP/2 form data', async t => {
  const form = new FormData()
  form.set('lesson', 'biology')
  const result = await inject((req, res) => {
    req.resume()
    req.on('end', () => res.end())
  }, { url: '/', method: 'POST', http2: true, authority: 'teacher.test', payload: form })
  const { headers, rawHeaders } = result.raw.req
  t.assert.match(headers['content-type'], /^multipart\/form-data; boundary=/)
  t.assert.strictEqual(headers['transfer-encoding'], undefined)
  t.assert.strictEqual(rawHeaders.includes('transfer-encoding'), false)
  t.assert.strictEqual(headers[':authority'], 'teacher.test')
})

test('uses the supplied authority and omits path and scheme for a classic HTTP/2 CONNECT', async t => {
  const result = await inject((req, res) => res.end(), {
    http2: true,
    method: 'CONNECT',
    url: '/',
    headers: { ':authority': 'service.example:443' }
  })
  const { headers } = result.raw.req
  t.assert.strictEqual(headers[':authority'], 'service.example:443')
  t.assert.strictEqual(headers[':method'], 'CONNECT')
  t.assert.strictEqual(headers[':scheme'], undefined)
  t.assert.strictEqual(headers[':path'], undefined)
})

test('supports the existing host header as HTTP/2 authority and rejects invalid protocol options', async t => {
  const dispatch = (req, res) => res.end()
  const result = await inject(dispatch, { http2: true, url: '/', headers: { Host: 'school.test' } })
  t.assert.strictEqual(result.raw.req.headers[':authority'], 'school.test')
  t.assert.strictEqual(result.raw.req.headers[':scheme'], 'http')
  await t.assert.rejects(inject(dispatch, { http2: 'invalid', url: '/' }), /must be boolean/)
})

test('validates HTTP/2 pseudo-headers and emits the generated fields before regular raw headers', async t => {
  const dispatch = (req, res) => res.end()
  const options = { url: '/route', http2: true }
  const result = await inject(dispatch, { ...options, headers: { 'x-first': 'kept', ':authority': 'class.test' } })
  const fields = result.raw.req.rawHeaders.filter((_, index) => index % 2 === 0)
  t.assert.ok(fields.indexOf(':method') < fields.indexOf('x-first'))
  t.assert.ok(fields.indexOf(':path') < fields.indexOf('x-first'))
  for (const [header, value] of [[':method', ['DELETE', 'PUT']], [':path', '/wrong'], [':scheme', 'https'], [':authority', ['a', 'b']]]) {
    await t.assert.rejects(inject(dispatch, { ...options, headers: { [header]: value } }), /HTTP\/2 pseudo-header/)
  }
  await t.assert.rejects(inject(dispatch, { ...options, headers: { ':Authority': 'one', ':authority': 'two' } }), /HTTP\/2 pseudo-header/)
  await t.assert.rejects(inject(dispatch, { ...options, method: 'CONNECT', headers: { ':path': '/ignored' } }), /HTTP\/2 pseudo-header/)
})

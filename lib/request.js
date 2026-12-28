'use strict'

/* eslint no-prototype-builtins: 0 */

const { Readable, addAbortSignal } = require('node:stream')
const util = require('node:util')
const assert = require('node:assert')
const { createDeprecation } = require('process-warning')

const { encodeCookies } = require('./cookies')
const parseURL = require('./parse-url')
const { isFormDataLike, formDataToStream } = require('./form-data')
const { EventEmitter } = require('node:events')

// request.connectin deprecation https://nodejs.org/api/http.html#http_request_connection
const FST_LIGHTMYREQUEST_DEP01 = createDeprecation({
  name: 'FastifyDeprecationLightMyRequest',
  code: 'FST_LIGHTMYREQUEST_DEP01',
  message: 'You are accessing "request.connection", use "request.socket" instead.'
})

/**
 * Get hostname:port
 *
 * @param {URL} parsedURL
 * @return {String}
 */
function hostHeaderFromURL (parsedURL) {
  return parsedURL.port
    ? parsedURL.host
    : parsedURL.hostname + (parsedURL.protocol === 'https:' ? ':443' : ':80')
}

// Header field names for which Node's HTTP parser discards duplicate
// values, keeping only the first occurrence. Mirrors the aggregation
// performed by `http.IncomingMessage`, see the `message.headers` docs:
// https://nodejs.org/api/http.html#messageheaders
const SINGLE_VALUE_HEADERS = new Set([
  'age', 'authorization', 'content-length', 'content-type', 'etag',
  'expires', 'from', 'host', 'if-modified-since', 'if-unmodified-since',
  'last-modified', 'location', 'max-forwards', 'proxy-authorization',
  'referer', 'retry-after', 'server', 'user-agent'
])

/**
 * Aggregate an array of header values the same way Node's HTTP server
 * combines multiple occurrences of a header line into `request.headers`.
 *
 * @param {String} field the lower-cased header field name
 * @param {String[]} values the individual header values
 * @return {(String|String[])}
 */
function joinHeaderValues (field, values) {
  if (field === 'set-cookie') {
    // `set-cookie` is always exposed as an array of its individual values.
    return values.slice()
  }
  if (SINGLE_VALUE_HEADERS.has(field)) {
    // Duplicates are discarded, only the first value is kept.
    return values[0]
  }
  // `cookie` duplicates are joined with '; ', everything else with ', '.
  return values.join(field === 'cookie' ? '; ' : ', ')
}

/**
 * Mock socket object used to fake access to a socket for a request
 *
 * @constructor
 * @param {String} remoteAddress the fake address to show consumers of the socket
 */
class MockSocket extends EventEmitter {
  constructor (remoteAddress) {
    super()
    this.remoteAddress = remoteAddress
  }
}

/**
 * CustomRequest
 *
 * @constructor
 * @param {Object} options
 * @param {(Object|String)} options.url || options.path
 * @param {String} [options.method='GET']
 * @param {String} [options.remoteAddress]
 * @param {Object} [options.cookies]
 * @param {Object} [options.headers]
 * @param {Object} [options.query]
 * @param {Object} [options.Request]
 * @param {any} [options.payload]
 */
function CustomRequest (options) {
  return new _CustomLMRRequest(this)

  function _CustomLMRRequest (obj) {
    Request.call(obj, {
      ...options,
      Request: undefined
    })
    Object.assign(this, obj)

    for (const fn of Object.keys(Request.prototype)) {
      this.constructor.prototype[fn] = Request.prototype[fn]
    }

    util.inherits(this.constructor, options.Request)
    return this
  }
}

/**
 * Request
 *
 * @constructor
 * @param {Object} options
 * @param {(Object|String)} options.url || options.path
 * @param {String} [options.method='GET']
 * @param {String} [options.remoteAddress]
 * @param {Object} [options.cookies]
 * @param {Object} [options.headers]
 * @param {Object} [options.query]
 * @param {any} [options.payload]
 */
function Request (options) {
  Readable.call(this, {
    autoDestroy: false
  })

  const parsedURL = parseURL(options.url || options.path, options.query)

  this.url = parsedURL.pathname + parsedURL.search

  this.aborted = false
  this.httpVersionMajor = 1
  this.httpVersionMinor = 1
  this.httpVersion = '1.1'
  this.method = options.method ? options.method.toUpperCase() : 'GET'

  this.headers = {}
  this.rawHeaders = []
  this.isLightMyRequest = true

  const headers = options.headers || {}

  // Records the individual values of headers supplied as an array, so the
  // raw occurrences can be reflected back in `rawHeaders`.
  const multiValueHeaders = new Map()

  for (const field in headers) {
    const fieldLowerCase = field.toLowerCase()
    const value = headers[field]
    if ((fieldLowerCase === 'user-agent' || fieldLowerCase === 'content-type') && value === undefined) {
      this.headers[fieldLowerCase] = undefined
      continue
    }
    if (Array.isArray(value)) {
      // An array represents the same header sent multiple times. Aggregate
      // the values the way Node's HTTP server exposes them on the request.
      const rawValues = []
      for (const item of value) {
        assert(
          item !== undefined,
          'invalid value "undefined" for header ' + field
        )
        rawValues.push('' + item)
      }
      multiValueHeaders.set(fieldLowerCase, rawValues)
      this.headers[fieldLowerCase] = joinHeaderValues(fieldLowerCase, rawValues)
      continue
    }
    assert(
      value !== undefined,
      'invalid value "undefined" for header ' + field
    )
    this.headers[fieldLowerCase] = '' + value
  }

  if ('user-agent' in this.headers === false) {
    this.headers['user-agent'] = 'lightMyRequest'
  }
  this.headers.host =
    this.headers.host || options.authority || hostHeaderFromURL(parsedURL)

  if (options.cookies) {
    const cookieValues = encodeCookies(options.cookies, parsedURL.pathname)
    if (this.headers.cookie) {
      cookieValues.unshift(this.headers.cookie)
    }
    this.headers.cookie = cookieValues.join('; ')
    // The cookie header has been rebuilt, so its raw per-value breakdown is
    // no longer accurate.
    multiValueHeaders.delete('cookie')
  }

  this.socket = new MockSocket(options.remoteAddress || '127.0.0.1')

  // we keep both payload and body for compatibility reasons
  let payload = options.payload || options.body || null
  let payloadResume = payload && typeof payload.resume === 'function'

  if (isFormDataLike(payload)) {
    const stream = formDataToStream(payload)
    payload = stream.stream
    payloadResume = true
    // we override the content-type
    this.headers['content-type'] = stream.contentType
    this.headers['transfer-encoding'] = 'chunked'
  }

  if (payload && typeof payload !== 'string' && !payloadResume && !Buffer.isBuffer(payload)) {
    payload = JSON.stringify(payload)

    if ('content-type' in this.headers === false) {
      this.headers['content-type'] = 'application/json'
    }
  }

  // Set the content-length for the corresponding payload if none set
  if (
    payload &&
    !payloadResume &&
    !Object.hasOwn(this.headers, 'content-length')
  ) {
    this.headers['content-length'] = (
      Buffer.isBuffer(payload) ? payload.length : Buffer.byteLength(payload)
    ).toString()
  }

  for (const header of Object.keys(this.headers)) {
    const rawValues = multiValueHeaders.get(header)
    if (rawValues !== undefined) {
      // Expand back to one raw entry per supplied value, as Node does.
      for (const value of rawValues) {
        this.rawHeaders.push(header, value)
      }
    } else {
      this.rawHeaders.push(header, this.headers[header])
    }
  }

  // Use _lightMyRequest namespace to avoid collision with Node
  this._lightMyRequest = {
    payload,
    isDone: false,
    simulate: options.simulate || {},
    payloadAsStream: options.payloadAsStream,
    signal: options.signal
  }

  const signal = options.signal
  /* c8 ignore next 3 */
  if (signal) {
    addAbortSignal(signal, this)
  }

  {
    const payload = this._lightMyRequest.payload
    if (payload?._readableState) { // does quack like a modern stream
      this._read = readStream

      payload.on('error', (err) => {
        this.destroy(err)
      })

      payload.on('end', () => {
        this.push(null)
      })
    } else {
      // Stream v1 are handled in index.js synchronously
      this._read = readEverythingElse
    }
  }

  return this
}

function readStream () {
  const payload = this._lightMyRequest.payload

  let more = true
  let pushed = false
  let chunk
  while (more && (chunk = payload.read())) {
    pushed = true
    more = this.push(chunk)
  }

  // We set up a recursive 'readable' event only if we didn't read anything.
  // Otheriwse, the stream machinery will call _read() for us.
  if (more && !pushed) {
    this._lightMyRequest.payload.once('readable', this._read.bind(this))
  }
}

function readEverythingElse () {
  const simulate = this._lightMyRequest.simulate
  if (!this._lightMyRequest.isDone && (simulate.split || simulate.error || simulate.close)) {
    // The simulated events keep being delivered from the event loop, so that
    // listeners added after the body started to be read still get them. So
    // does a split payload: from Node.js 26 two chunks pushed within read()
    // are handed out one per read() call, and a consumer reading once per
    // 'readable' event would never get the second one.
    setImmediate(deliverEverythingElse, this)
    return
  }

  deliverEverythingElse(this)
}

function deliverEverythingElse (request) {
  if (request._lightMyRequest.isDone) {
    // 'end' defaults to true
    if (request._lightMyRequest.simulate.end !== false) {
      request.push(null)
    }
    return
  }

  request._lightMyRequest.isDone = true

  if (request._lightMyRequest.payload) {
    if (request._lightMyRequest.simulate.split) {
      request.push(request._lightMyRequest.payload.slice(0, 1))
      request.push(request._lightMyRequest.payload.slice(1))
    } else {
      request.push(request._lightMyRequest.payload)
    }
  }

  if (request._lightMyRequest.simulate.error) {
    request.emit('error', new Error('Simulated'))
  }

  if (request._lightMyRequest.simulate.close) {
    request.emit('close')
  }

  // 'end' defaults to true
  if (request._lightMyRequest.simulate.end !== false) {
    request.push(null)
  }
}

util.inherits(Request, Readable)
util.inherits(CustomRequest, Request)

// Defined once on the prototype rather than on every instance. It must stay
// non-enumerable: CustomRequest copies the enumerable keys of
// Request.prototype onto the custom request, which never had this getter.
Object.defineProperty(Request.prototype, 'connection', {
  get () {
    FST_LIGHTMYREQUEST_DEP01()
    return this.socket
  },
  configurable: true
})

Request.prototype.destroy = function (error) {
  if (this.destroyed) return

  // Once a non-stream body has been consumed up to its end there is nothing
  // left to abort. Until then, having handed the body out is not enough: the
  // handler might read it and destroy the request in the same tick.
  const { isDone, simulate } = this._lightMyRequest
  if (isDone && (this.readableEnded || simulate.end === false)) return

  this.destroyed = true

  if (error) {
    this._error = true
    process.nextTick(() => this.emit('error', error))
  }

  process.nextTick(() => this.emit('close'))
}

module.exports = Request
module.exports.Request = Request
module.exports.CustomRequest = CustomRequest

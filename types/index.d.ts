import * as http from 'node:http'
import { Readable } from 'node:stream'

type HTTPMethods = 'DELETE' | 'delete' |
  'GET' | 'get' |
  'HEAD' | 'head' |
  'PATCH' | 'patch' |
  'POST' | 'post' |
  'PUT' | 'put' |
  'OPTIONS' | 'options' |
  'QUERY' | 'query' |
  (string & {})

type Inject = typeof inject

declare namespace inject {

  export type DispatchFunc = http.RequestListener

  export type CallbackFunc = (err: Error | undefined, response: Response | undefined) => void

  export type InjectPayload = string | object | Buffer | NodeJS.ReadableStream

  export function isInjection (obj: http.IncomingMessage | http.ServerResponse): boolean

  export interface AbortSignal {
    readonly aborted: boolean;
  }

  export interface InjectOptions {
    url?: string | {
      pathname: string
      protocol?: string
      hostname?: string
      port?: string | number
      query?: string | { [k: string]: string | string[] }
    }
    path?: string | {
      pathname: string
      protocol?: string
      hostname?: string
      port?: string | number
      query?: string | { [k: string]: string | string[] }
    }
    headers?: http.IncomingHttpHeaders | http.OutgoingHttpHeaders
    query?: string | { [k: string]: string | string[] }
    simulate?: {
      end: boolean,
      split: boolean,
      error: boolean,
      close: boolean
    }
    http2?: boolean
    authority?: string
    remoteAddress?: string
    method?: HTTPMethods
    validate?: boolean
    payload?: InjectPayload
    body?: InjectPayload
    server?: http.Server
    autoStart?: boolean
    cookies?: { [k: string]: string | Omit<Cookie, 'name'> } | Cookie[],
    signal?: AbortSignal,
    Request?: object,
    payloadAsStream?: boolean
  }

  /**
   * https://github.com/nfriedly/set-cookie-parser/blob/3eab8b7d5d12c8ed87832532861c1a35520cf5b3/lib/set-cookie.js#L41
   */
  export interface Cookie {
    name: string;
    value: string;
    path?: string;
    domain?: string;
    expires?: Date;
    maxAge?: number;
    secure?: boolean;
    httpOnly?: boolean;
    sameSite?: string;
    [name: string]: unknown
  }

  export interface Response {
    raw: {
      res: http.ServerResponse,
      req: http.IncomingMessage
    }
    rawPayload: Buffer
    headers: http.OutgoingHttpHeaders
    statusCode: number
    statusMessage: string
    trailers: { [key: string]: string }
    payload: string
    body: string
    json: <T = any>() => T
    stream: () => Readable
    cookies: Array<Cookie>
    isLightMyRequest: true
  }

  export interface Chain extends Promise<Response> {
    delete: (url: string) => Chain
    get: (url: string) => Chain
    head: (url: string) => Chain
    options: (url: string) => Chain
    patch: (url: string) => Chain
    post: (url: string) => Chain
    put: (url: string) => Chain
    trace: (url: string) => Chain
    body: (body: InjectPayload) => Chain
    headers: (headers: http.IncomingHttpHeaders | http.OutgoingHttpHeaders) => Chain
    payload: (payload: InjectPayload) => Chain
    query: (query: string | { [k: string]: string | string[] }) => Chain
    cookies: (cookies: InjectOptions['cookies']) => Chain
    end(): Promise<Response>
    end(callback: CallbackFunc): void
  }

  export interface BoundInjectFunction {
    (options?: string | InjectOptions): Chain
    (options: string | InjectOptions, callback: CallbackFunc): void
  }

  export function bindInject (
    dispatchFunc: DispatchFunc,
    defaults: InjectOptions
  ): BoundInjectFunction

  export const inject: Inject
  export { inject as default }
}

declare function inject (
  dispatchFunc: inject.DispatchFunc,
  options?: string | inject.InjectOptions
): inject.Chain
declare function inject (
  dispatchFunc: inject.DispatchFunc,
  options: string | inject.InjectOptions,
  callback: inject.CallbackFunc
): void

export = inject

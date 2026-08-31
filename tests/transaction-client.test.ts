import { PrismaPg } from '@prisma/adapter-pg'
// @ts-ignore
import { readReplicas } from '..'

/**
 * These cases need no database. What is under test is the shape Prisma gives the client it
 * hands to a `$transaction` callback, and which client `$primary()` and `$replica()` then
 * answer with — none of which requires a connection, so this file runs anywhere the rest
 * of the suite needs docker-compose.
 *
 * `_createItxClient` is how Prisma builds that transaction client. Reaching for an
 * internal is deliberate: it is the only way to hold the real one without a database. If a
 * Prisma release renames it, these fail loudly, which is the outcome worth having.
 */
type ItxClientFactory = {
  _createItxClient: (transaction: unknown, scopeId: string, scopeState: unknown) => Record<string, unknown>
}

type Extensions = { $primary: () => unknown; $replica: () => unknown }

function createExtendedClient() {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const clientModule = require('./generated/prisma')

  const client = new clientModule.PrismaClient({
    adapter: new PrismaPg({ connectionString: 'postgresql://user:pass@127.0.0.1:6432/test' }),
  })

  const replica = new clientModule.PrismaClient({
    adapter: new PrismaPg({ connectionString: 'postgresql://user:pass@127.0.0.1:7432/test' }),
  })

  return client.$extends(readReplicas({ replicas: [replica] }))
}

function createTransactionClient(db: unknown) {
  return (db as ItxClientFactory)._createItxClient({ kind: 'itx', id: 'test-transaction', payload: {} }, 'test-scope', {
    stack: ['test-scope'],
  })
}

/**
 * `$extends` rather than `$transaction`. Both were on `itxClientDenyList` once, but Prisma
 * 7.5.0 stopped stripping `$transaction` so a transaction client could open a nested
 * transaction of its own (prisma/prisma#21678) — from that release on, a transaction client
 * carries it and reading it recognises no transaction at all. `$extends` has stayed on the
 * list across the whole `^7.0.0` range this package supports, so these cases hold on any
 * client version a consumer might pair it with.
 */
test('a transaction client is missing $extends, and a full client is not', () => {
  const db = createExtendedClient()

  expect(typeof (db as Record<string, unknown>).$extends).toBe('function')
  expect(createTransactionClient(db).$extends).toBeUndefined()
})

test('$primary() answers with the transaction client when called inside a transaction', () => {
  const tx = createTransactionClient(createExtendedClient())

  expect((tx as unknown as Extensions).$primary()).toBe(tx)
})

test('$replica() refuses to answer inside a transaction', () => {
  const tx = createTransactionClient(createExtendedClient())

  expect(() => (tx as unknown as Extensions).$replica()).toThrow('Cannot use $replica inside of a transaction')
})

test('$primary() answers with a client of its own outside a transaction', () => {
  const db = createExtendedClient()

  expect((db as Extensions).$primary()).not.toBe(db)
})

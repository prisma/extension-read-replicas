import { Prisma, PrismaClient } from '@prisma/client/extension.js'

import { ReplicaManager } from './ReplicaManager'

export type ReplicasOptions = {
  replicas: PrismaClient[]
}

const readOperations = [
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'findUnique',
  'findUniqueOrThrow',
  'groupBy',
  'aggregate',
  'count',
  'findRaw',
  'aggregateRaw',
]

/**
 * Whether this is the client Prisma hands to a `$transaction` callback, rather than a full
 * one. That client is a normal client with `itxClientDenyList` stripped off it, so the
 * check is for a property on that list.
 *
 * `$extends` and not `$transaction`: both were on the list once, but Prisma 7.5.0 stopped
 * stripping `$transaction` so that a transaction client could open a nested transaction of
 * its own (prisma/prisma#21678). From that release on a transaction client carries it, so
 * reading it recognises no transaction — `$primary()` answers with a client outside the
 * transaction, and `$replica()` stops throwing inside one. `$extends` has been on the list
 * across the whole `^7.0.0` range this package supports.
 */
const isTransactionClient = (context: object) => typeof (context as { $extends?: unknown }).$extends !== 'function'

export const readReplicas = (options: ReplicasOptions) =>
  Prisma.defineExtension((client) => {
    if (!options.replicas || options.replicas.length === 0) {
      throw new Error(`At least one replica must be specified`)
    }

    const replicaManager = new ReplicaManager({
      replicas: options.replicas,
    })

    return client.$extends({
      client: {
        $primary<T extends object>(this: T): Omit<T, '$primary' | '$replica'> {
          const context = Prisma.getExtensionContext(this)
          // If we're in a transaction, the current client is connected to the
          // primary.
          if (isTransactionClient(context)) {
            return context
          }

          return client as unknown as Omit<T, '$primary' | '$replica'>
        },

        $replica<T extends object>(this: T): Omit<T, '$primary' | '$replica'> {
          const context = Prisma.getExtensionContext(this)
          // If we're in a transaction, the current client is connected to the
          // primary.
          if (isTransactionClient(context)) {
            throw new Error(`Cannot use $replica inside of a transaction`)
          }

          return replicaManager.pickReplica() as unknown as Omit<T, '$primary' | '$replica'>
        },

        async $connect() {
          await Promise.all([(client as any).$connect(), replicaManager.connectAll()])
        },

        async $disconnect() {
          await Promise.all([(client as any).$disconnect(), replicaManager.disconnectAll()])
        },
      },

      query: {
        $allOperations({
          args,
          model,
          operation,
          query,
          // @ts-expect-error
          __internalParams: { transaction },
        }) {
          if (transaction) {
            return query(args)
          }
          if (readOperations.includes(operation)) {
            const replica = replicaManager.pickReplica()
            if (model) {
              return replica[model][operation](args)
            }
            return replica[operation](args)
          }

          return query(args)
        },
      },
    })
  })

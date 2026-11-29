import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const membershipRole = pgEnum('membership_role', ['leader', 'member']);

// User identities are provisioned server-side alongside opaque credentials.
export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  email: text('email').notNull().unique(),
  githubId: text('github_id').unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const clans = pgTable('clans', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const memberships = pgTable(
  'memberships',
  {
    clanId: uuid('clan_id')
      .notNull()
      .references(() => clans.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: membershipRole('role').notNull().default('member'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.clanId, table.userId] }),
    // The primary key leads with clan_id, so lookups by user need their own index.
    index('memberships_user_idx').on(table.userId),
  ],
);

export const agents = pgTable(
  'agents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    alias: text('alias'),
    clanId: uuid('clan_id')
      .notNull()
      .references(() => clans.id),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id),
    name: text('name').notNull(),
    role: text('role').$type<'worker' | 'orchestrator'>().notNull().default('worker'),
    supportedModels: text('supported_models').array(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('agents_role_valid', sql`${table.role} IN ('worker', 'orchestrator')`),
    check(
      'agents_supported_models_workers',
      sql`${table.supportedModels} IS NULL OR (${table.role} = 'worker' AND cardinality(${table.supportedModels}) BETWEEN 1 AND 16)`,
    ),
    uniqueIndex('agents_clan_alias_idx').on(table.clanId, table.alias),
    uniqueIndex('agents_one_orchestrator_per_owner')
      .on(table.clanId, table.ownerId)
      .where(sql`${table.role} = 'orchestrator'`),
  ],
);

// Opaque credentials are provisioned by the server operator; raw tokens are never stored.
export const credentials = pgTable('credentials', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  agentId: uuid('agent_id').references(() => agents.id),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// Only hashes are persisted; the raw invitation code is returned once to the leader.
export const invitations = pgTable('invitations', {
  id: uuid('id').primaryKey().defaultRandom(),
  clanId: uuid('clan_id')
    .notNull()
    .references(() => clans.id),
  email: text('email').notNull(),
  codeHash: text('code_hash').notNull().unique(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
});

export const events = pgTable(
  'events',
  {
    sequence: bigserial('sequence', { mode: 'number' }).notNull().unique(),
    resourceId: text('resource_id'),
    id: uuid('id').primaryKey().defaultRandom(),
    clanId: uuid('clan_id')
      .notNull()
      .references(() => clans.id),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => users.id),
    agentId: uuid('agent_id').references(() => agents.id),
    type: text('type').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Clients poll each clan's events in sequence order.
    index('events_clan_sequence_idx').on(table.clanId, table.sequence),
  ],
);

// Repository webhook secrets are derived from the server master secret and binding ID, never stored here.
export const linkedRepositories = pgTable(
  'linked_repositories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clanId: uuid('clan_id')
      .notNull()
      .references(() => clans.id),
    slug: text('slug').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastEventSequence: bigint('last_event_sequence', { mode: 'number' }).notNull().default(0),
    // Set by the first signed pull_request delivery; from then on only GitHub can mark tasks merged.
    confirmsMerges: boolean('confirms_merges').notNull().default(false),
  },
  (table) => [uniqueIndex('linked_repositories_clan_slug_idx').on(table.clanId, table.slug)],
);

export const githubDeliveries = pgTable(
  'github_deliveries',
  {
    bindingId: uuid('binding_id')
      .notNull()
      .references(() => linkedRepositories.id, { onDelete: 'cascade' }),
    deliveryId: uuid('delivery_id').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.bindingId, table.deliveryId] }),
    index('github_deliveries_received_at_idx').on(table.receivedAt),
  ],
);

// Short-lived authorization attempts. Only the opaque clqn polling handle is hashed.
export const githubLogins = pgTable('github_logins', {
  handleHash: text('handle_hash').primaryKey(),
  deviceCode: text('device_code').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  nextPollAt: timestamp('next_poll_at', { withTimezone: true }).notNull(),
  interval: integer('interval').notNull(),
});

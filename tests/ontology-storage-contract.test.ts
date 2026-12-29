import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {Client} from 'pg';
import {privateTempDir} from './helpers/private-temp.js';
import {record} from '../src/errors.js';
import {OntologyStore} from '../src/ontology/store.js';
import {PostgreSQLKnowledge, sharedUnavailableTools} from '../src/ontology/postgres-host.js';
import {bootstrapTenant, installOntology, postgresOntology} from '../src/ontology/postgres.js';

// One contract, two backends. The local SQLite store and the shared
// PostgreSQL store implement the same agent-facing tool surface; every case
// below runs unchanged against both. Setup (seeding, granting, revoking)
// differs per backend and lives in the adapters; assertions do not.
//
// Known intentional divergences, asserted explicitly rather than hidden:
// - collab_* tools exist only on the local host. Shared mode rejects them
//   with ontology_collab_unavailable_shared; a local grant without the
//   collab flag rejects with ontology_access_denied.
// - propose_page returns a draft id whose shape differs (local draft uuid,
//   shared urn:...:L2:Page:<uuid>); only idempotence is contractual.
// - Decided decisions are searchable locally and absent in shared mode;
//   that case is local-only and lives in the graph tests, not here.

type Agent = {token: string};
type Backend = {
  name: string;
  collabError: RegExp;
  tool: (agent: Agent, tool: string, input: Record<string, unknown>) => Promise<any>;
  grant: (propose: boolean) => Promise<Agent>;
  grantExpiring: () => Promise<{agent: Agent; expire: () => Promise<void>}>;
  revoke: (agent: Agent) => Promise<void>;
  seedPublished: (term: string, definition: string, readers: Agent[]) => Promise<string>;
};

const term = '活跃客户';
const definition = '本季度有回款的客户';

async function contract(t: TestContext, backend: Backend) {
  const agent = await backend.grant(true);
  const reader = await backend.grant(false);
  const call = (who: Agent, tool: string, input: Record<string, unknown> = {}) => backend.tool(who, tool, input);

  await t.test('search starts empty and unknown tools are denied', async () => {
    assert.deepEqual(await call(agent, 'ontology_search', {query: term}), {items: [], total: 0});
    await assert.rejects(call(agent, 'ontology_execute', {}), /ontology_access_denied/);
  });

  await t.test('propose_page is an idempotent draft, invisible to search', async () => {
    const proposal = {term: '建议页', definition: '待审核的建议'};
    const first = await call(agent, 'ontology_propose_page', proposal);
    assert.equal(first.status, 'draft');
    assert.ok(typeof first.id === 'string' && first.id.length > 0);
    assert.deepEqual(await call(agent, 'ontology_propose_page', proposal), first);
    assert.equal((await call(agent, 'ontology_search', {query: '建议页'})).total, 0);
    await assert.rejects(call(reader, 'ontology_propose_page', proposal), /ontology_access_denied/);
    await assert.rejects(call(agent, 'ontology_submit_feedback', {id: first.id, comment: 'x'}),
      /ontology_access_denied|ontology_not_found/);
  });

  const id = await backend.seedPublished(term, definition, [agent, reader]);

  await t.test('published concept is searchable, gettable and packed under a shared id shape', async () => {
    assert.match(id, /^urn:kteam:[^:]+:L2:Concept:[0-9a-f-]{36}$/);
    const found = await call(agent, 'ontology_search', {query: term});
    assert.equal(found.total, 1);
    assert.equal(found.items[0].id, id);
    assert.equal(found.items[0].definition, definition);
    assert.equal(found.items[0].status, 'published');
    const got = await call(reader, 'ontology_get_concept', {id});
    assert.equal(got.total, 1);
    assert.equal(got.items[0].term, term);
    await assert.rejects(call(agent, 'ontology_get_metric', {id}), /ontology_not_found/);
    const pack = await call(agent, 'ontology_context_pack', {query: term});
    assert.ok(pack.items.some((item: any) => item.id === id));
    assert.equal((await call(agent, 'ontology_search', {query: term, asOf: 1})).total, 0);
  });

  await t.test('feedback on formal knowledge is accepted once per comment', async () => {
    assert.deepEqual(await call(agent, 'ontology_submit_feedback', {id, comment: '请复核'}), {id});
    assert.deepEqual(await call(agent, 'ontology_submit_feedback', {id, comment: '请复核'}), {id});
    await assert.rejects(call(reader, 'ontology_submit_feedback', {id, comment: '只读'}),
      /ontology_access_denied/);
  });

  await t.test('collab tools are unavailable without a local collab grant', async () => {
    for (const tool of sharedUnavailableTools)
      await assert.rejects(call(agent, tool, {id}), backend.collabError);
  });

  await t.test('an expired grant stops working', async () => {
    const {agent: expiring, expire} = await backend.grantExpiring();
    assert.equal((await call(expiring, 'ontology_search', {query: term})).total, 1);
    await expire();
    await assert.rejects(call(expiring, 'ontology_search', {query: term}), /ontology_access_denied/);
  });

  await t.test('a revoked grant stops working', async () => {
    const revoked = await backend.grant(false);
    await backend.revoke(revoked);
    await assert.rejects(call(revoked, 'ontology_search', {query: term}), /ontology_access_denied/);
  });
}

function localBackend(t: TestContext): Backend {
  const root = privateTempDir(join(tmpdir(), 'kt-contract-local-'));
  let at = Date.now();
  const store = new OntologyStore(root, () => at);
  t.after(() => { store.close(); rmSync(root, {recursive: true, force: true}); });
  const admin = (action: string, input: Record<string, unknown> = {}): any =>
    store.admin({action, domain: 'sales', ...input});
  admin('create');
  const ids = new Map<string, string>();
  const grant = async (propose: boolean, expiresAt?: number) => {
    const issued = admin('grant', {propose, ...(expiresAt ? {expiresAt} : {})});
    ids.set(issued.token, issued.id);
    return {token: issued.token as string};
  };
  return {
    name: 'local sqlite',
    collabError: /ontology_access_denied/,
    tool: async (agent, tool, input) => store.tool(agent.token, {tool, input}),
    grant: propose => grant(propose),
    grantExpiring: async () => {
      const agent = await grant(false, at + 1000);
      return {agent, expire: async () => { at += 2000; }};
    },
    revoke: async agent => { admin('revoke', {id: ids.get(agent.token)}); },
    seedPublished: async (seedTerm, seedDefinition) => {
      const draft = admin('draft', {term: seedTerm, kind: 'Concept', definition: seedDefinition});
      const review = admin('submit', {id: draft.id, revision: draft.revision});
      return admin('publish', {id: review.id, revision: review.revision, reason: '契约测试'}).concept;
    },
  };
}

const pgSocket = process.env.KTEAM_TEST_PG_SOCKET;

async function postgresBackend(t: TestContext): Promise<Backend> {
  const suffix = randomUUID().replaceAll('-', '');
  const database = 'ontology_contract_' + suffix;
  const login = 'limited_' + suffix;
  const config = {host: pgSocket!, port: 5432, user: 'postgres', database, ssl: false};
  const provision = new Client({...config, database: 'postgres'});
  const owner = new Client(config);
  const app = new Client({...config, user: login});
  await provision.connect();
  await provision.query('CREATE DATABASE ' + database);
  await provision.query('CREATE ROLE ' + login + ' LOGIN');
  await owner.connect();
  await installOntology(owner, login);
  const admin = String((await bootstrapTenant(owner, 'alpha', 'sales')).token);
  await app.connect();
  t.after(async () => {
    await Promise.all([owner.end(), app.end()]);
    try {
      await provision.query('DROP DATABASE IF EXISTS ' + database);
      await provision.query('DROP ROLE IF EXISTS ' + login);
    } finally { await provision.end(); }
  });
  const call = (token: string, op: string, input: Record<string, unknown> = {}) =>
    postgresOntology(app, token, 'alpha', 'sales', op, input);
  const issue = async (role: string, level: number, expiresAt?: number) =>
    record(await call(admin, 'grant', {role, level, ...(expiresAt ? {expiresAt} : {})}));
  const editor = String((await issue('editor', 1)).token);
  const steward = String((await issue('domain_steward', 2)).token);
  const host = new PostgreSQLKnowledge({
    tenant: 'alpha', domain: 'sales', token: steward,
    connection: {...config, user: login},
  });
  let seeded: {id: string; revision: number} | undefined;
  const principals = new Map<string, unknown>();
  const capabilities = new Map<string, unknown>();
  const grant = async (propose: boolean, expiresAt?: number) => {
    const issued = await issue('agent', propose ? 1 : 0, expiresAt);
    principals.set(String(issued.token), issued.principal);
    capabilities.set(String(issued.token), issued.capability);
    // Grants issued after seeding (expiry/revoke cases) need the same
    // per-principal consent the seed readers received.
    if (seeded) await call(admin, 'consent',
      {id: seeded.id, revision: seeded.revision, principal: issued.principal, allowed: true});
    return {token: String(issued.token)};
  };
  return {
    name: 'shared postgresql',
    collabError: /ontology_collab_unavailable_shared/,
    tool: (agent, tool, input) => host.tool(agent.token, tool, input),
    grant: propose => grant(propose),
    grantExpiring: async () => {
      const agent = await grant(false, Date.now() + 1200);
      return {agent, expire: () => new Promise(resolve => setTimeout(resolve, 1400))};
    },
    revoke: async agent => { await call(admin, 'revoke', {capability: capabilities.get(agent.token)}); },
    seedPublished: async (seedTerm, seedDefinition, readers) => {
      const candidate = {
        id: 'contract-' + suffix, kind: 'Concept', source: 'document', term: seedTerm,
        excerpt: 'x', version: 'v1', sourceId: 'contract', confidence: 0.9,
        suggestion: seedDefinition, relation: 'defines',
      };
      const [id] = record(await call(editor, 'ingest', {candidates: [candidate]})).ids as string[];
      await call(editor, 'draft', {id, revision: 2});
      await call(editor, 'review', {id, revision: 3});
      await call(steward, 'publish', {id, revision: 4});
      for (const reader of readers)
        await call(admin, 'consent', {id, revision: 5, principal: principals.get(reader.token), allowed: true});
      seeded = {id: id!, revision: 5};
      return id!;
    },
  };
}

test('storage contract: local sqlite backend', async t => {
  await contract(t, localBackend(t));
});

test('storage contract: shared postgresql backend',
  {skip: !pgSocket && 'run scripts/ontology-postgres-test.sh'}, async t => {
    await contract(t, await postgresBackend(t));
  });

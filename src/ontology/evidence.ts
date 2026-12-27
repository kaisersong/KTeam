import {createHash, randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Candidate, Observation, Signal} from './types.js';
import {normalize} from './context.js';
import {entityKey, linkMentions} from './mentions.js';
import {extractEvidence} from './extract.js';

export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export type EvidenceInput = {
  source: Candidate['source'];
  sourceId: string;
  scope: string;
  actor?: string;
  occurredAt: number;
  version: string;
  signals: Signal[];
};

export function observations(records: Observation[], account: string): EvidenceInput[] {
  const rows = records.map(row => ({
    source: row.kind, sourceId: row.sourceId, scope: digest([account, row.scope]),
    actor: row.actor, occurredAt: row.occurredAt, version: row.version || digest(row.text),
    signals: extractEvidence(row),
  }));
  linkMentions(rows,records);
  return rows;
}

export const evidenceSchema = `
  CREATE TABLE IF NOT EXISTS sources(
    seq INTEGER PRIMARY KEY, domain TEXT NOT NULL, origin TEXT NOT NULL, version TEXT NOT NULL,
    recorded INTEGER NOT NULL, UNIQUE(domain,origin,version));
  CREATE INDEX IF NOT EXISTS latest_source ON sources(domain,origin,seq DESC);
  CREATE TABLE IF NOT EXISTS snippets(
    id TEXT PRIMARY KEY, source_seq INTEGER NOT NULL REFERENCES sources(seq), topic TEXT NOT NULL,
    source TEXT NOT NULL, source_id TEXT NOT NULL, occurred INTEGER NOT NULL, actor TEXT,
    relation TEXT NOT NULL, confidence REAL NOT NULL, content TEXT);
  CREATE UNIQUE INDEX IF NOT EXISTS source_links ON snippets(source_seq,topic);
  CREATE INDEX IF NOT EXISTS by_topic ON snippets(topic) WHERE content IS NOT NULL;
  CREATE VIEW IF NOT EXISTS current_snippets AS
    SELECT s.*, v.domain, v.version FROM snippets s JOIN sources v ON v.seq=s.source_seq
    WHERE NOT EXISTS(SELECT 1 FROM sources later
       WHERE later.domain=v.domain AND later.origin=v.origin AND later.seq>v.seq);
`;

export type Snippet = Signal & Omit<Candidate,'count'|'conflict'|'sources'>;
export function ingest(db: DatabaseSync, domain: string, rows: EvidenceInput[], now: number) {
  const add = db.prepare('INSERT OR IGNORE INTO sources(domain,origin,version,recorded) VALUES(?,?,?,?)');
  const insert = db.prepare('INSERT INTO snippets VALUES(?,?,?,?,?,?,?,?,?,?)');
  const latest = db.prepare('SELECT seq,version FROM sources WHERE domain=? AND origin=? ORDER BY seq DESC LIMIT 1');
  const prior = db.prepare('SELECT id FROM snippets WHERE source_seq=? AND topic=?');
  const snippets = new Map<string,Snippet>();
  let added = 0, duplicates = 0;
  for (const row of rows) {
    const origin = digest([domain, row.source, row.scope, row.sourceId]);
    const cloud = row.source === 'meeting' || row.source === 'message';
    // For external sources retain only the link. A fresh, authorized source read is
    // required to display even the title. Never reconstruct a conversation here.
    const result = add.run(domain, origin, row.version, now);
    if (!result.changes) duplicates++;
    const source = latest.get(domain,origin)!;
    if (source.version!==row.version) continue;
    const topics = new Set<string>();
    for (const signal of row.signals) {
      const topic = digest(entityKey(signal.term));
      if (topics.has(topic)) continue;
      topics.add(topic);
      let id: string;
      const found = prior.get(source.seq!,topic) ?? prior.get(source.seq!,digest(normalize(signal.term)));
      if (!found) {
        id = randomUUID();
        insert.run(id, source.seq!, topic, row.source, row.sourceId, row.occurredAt, row.actor ?? null,
          signal.relation, signal.confidence, cloud ? null : JSON.stringify(signal));
        added++;
      } else {
        id = String(found.id);
      }
      snippets.set(id, {...signal, id, source: row.source, sourceId: row.sourceId, occurredAt: row.occurredAt, version: row.version});
    }
  }
  return {added, duplicates, snippets: [...snippets.values()]};
}

export function storedSnippets(db: DatabaseSync, domain: string): Snippet[] {
  return db.prepare(`SELECT id, source, source_id, occurred, version, content FROM current_snippets
    WHERE domain=? AND content IS NOT NULL ORDER BY occurred DESC`).all(domain).map(row => ({
      ...JSON.parse(String(row.content)) as Signal, id: String(row.id), source: row.source as Candidate['source'],
      sourceId: String(row.source_id), occurredAt: Number(row.occurred), version: String(row.version),
    }));
}

export function candidates(snippets: Snippet[]) {
  const groups = new Map<string,Snippet[]>();
  for (const snippet of snippets) {
    const topic = entityKey(snippet.term);
    const group = groups.get(topic) ?? [];
    group.push(snippet);
    groups.set(topic,group);
  }
  const items: Candidate[] = [];
  for (const group of groups.values()) {
    group.sort((a,b) => b.confidence - a.confidence || b.occurredAt - a.occurredAt);
    const definitions = new Set(group.filter(s => s.relation === 'defines').map(s => normalize(s.excerpt)));
    const selected = [...new Map([...group].reverse().map(s=>[s.source,s])).values()];
    const examples = [...new Set([group[0]!,...selected,...group])].slice(0,3)
      .map(({source,occurredAt,relation,excerpt})=>({source,occurredAt,relation,excerpt}));
    // Draft only from attributed evidence. A mention or a meeting is not a decision.
    // Private suggestions live just as long as the authorized preview.
    const primary = group[0]!;
    // The draft revalidates a single source ID. Keep the other sources in
    // the preview only, so their text cannot be saved under that ID.
    const suggestion = definitions.size===1 && primary.relation==='defines' ? primary.excerpt :
      !definitions.size && group.length>1 ?
        (primary.source==='meeting'?'会议日程':primary.source==='message'?'群消息':'材料')+'记录了「'+primary.excerpt+'」' : undefined;
    items.push({...primary, ...(suggestion?{suggestion}:{}), examples, count: group.length, conflict: definitions.size > 1,
      sources: [...new Set(group.map(s => s.source))]});
  }
  return items.sort((a,b) => Number(b.conflict)-Number(a.conflict) || b.count-a.count || b.confidence-a.confidence);
}

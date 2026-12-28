import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {KTeamError} from '../errors.js';

// The operator associates a compiler run explicitly. A ZIP alone can never
// assert that it came from a particular local collection policy.
export function collectionReceipt(root:string, snapshot:unknown) {
  if (typeof snapshot!=='string' || !/^[a-f0-9]{64}$/.test(snapshot))
    throw new KTeamError('ontology_collection_invalid');
  let db:DatabaseSync|undefined;
  try {
    db=new DatabaseSync(join(root,'ontology-compiler.sqlite'),{readOnly:true});
    const row=db.prepare(`SELECT json_extract(detail,'$.version') AS version,
      json_extract(detail,'$.fingerprint') AS fingerprint
      FROM audit WHERE event='snapshot' AND json_extract(detail,'$.snapshot')=? ORDER BY at DESC LIMIT 1`).get(snapshot);
    if (row && typeof row.version==='string' && ['schema-only-v1','masked-shape-v1'].includes(row.version) &&
        typeof row.fingerprint==='string' && /^[a-f0-9]{64}$/.test(row.fingerprint)) {
      return {link:'operator' as const,snapshot,version:row.version,fingerprint:row.fingerprint};
    }
  } catch { /* Never return the local database path. */ }
  finally { db?.close(); }
  throw new KTeamError('ontology_collection_unverified',409);
}

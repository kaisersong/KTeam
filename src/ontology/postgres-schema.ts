import {definitionKinds,verifyLink} from './lifecycle.js';

// This module is also bundled into the CLI. The SQL is constant, with only
// trusted application enums interpolated. Connection data and input are bound.
const kinds = definitionKinds.map(k=>"'"+k+"'").join(',');
const relations:string[]=[];
for (const left of definitionKinds) for (const right of definitionKinds) {
  for (const relation of ['denotes','instance_of','describes','derived_from']) {
    try { verifyLink(left,relation,right); } catch { continue; }
    relations.push("('"+left+"','"+relation+"','"+right+"')");
  }
}

// Only the provisioning role owns schema objects. A separate, unprivileged
// login can run invoke() and has no access to tables or internal functions.
// Session variables, caller-provided principal IDs and search paths are not
// trusted to identify the tenant. Scope comes from the locked capability.
export const ontologySchema = `
CREATE SCHEMA kteam_ontology;
REVOKE ALL ON SCHEMA kteam_ontology FROM PUBLIC;
SET LOCAL search_path = pg_catalog, kteam_ontology, pg_temp;
CREATE TABLE kteam_ontology.tenants (
  tenant text PRIMARY KEY CHECK (tenant ~ '^[a-z][a-z0-9-]{0,47}$')
);
CREATE TABLE kteam_ontology.policies (
  name text PRIMARY KEY, max_level int NOT NULL CHECK(max_level BETWEEN 0 AND 3)
);
-- 0 read / 1 propose / 2 publish / 3 execute (requires a separate gateway).
INSERT INTO policies VALUES ('tenant_admin',3),('domain_steward',2),('editor',1),('viewer',0),('agent',1);
CREATE TABLE kteam_ontology.principals (
  tenant text REFERENCES tenants, id uuid DEFAULT gen_random_uuid(),
  role text NOT NULL REFERENCES policies, PRIMARY KEY(tenant,id)
);
CREATE TABLE kteam_ontology.capabilities (
  tenant text NOT NULL, id uuid DEFAULT gen_random_uuid(), principal uuid NOT NULL,
  domain text NOT NULL CHECK (domain ~ '^[a-z][a-z0-9-]{0,47}$'),
  hash bytea UNIQUE NOT NULL, level int NOT NULL CHECK (level BETWEEN 0 AND 3),
  revoked_at timestamptz, expires_at timestamptz,
  PRIMARY KEY(tenant,id), FOREIGN KEY(tenant,principal) REFERENCES principals
);
CREATE TABLE kteam_ontology.audit (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, recorded_at timestamptz DEFAULT clock_timestamp(),
  tenant text, domain text, principal uuid, capability uuid, action text, subjects text[], result text NOT NULL, detail jsonb NOT NULL DEFAULT '{}',
  FOREIGN KEY(tenant,principal) REFERENCES principals, FOREIGN KEY(tenant,capability) REFERENCES capabilities
);
CREATE TABLE kteam_ontology.events (
  tenant text NOT NULL, domain text NOT NULL, seq bigint GENERATED ALWAYS AS IDENTITY,
  principal uuid NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  action text NOT NULL CHECK(action IN ('version','link','redirect','feedback')),
  id text NOT NULL, body jsonb NOT NULL, PRIMARY KEY(tenant,domain,seq),
  FOREIGN KEY(tenant,principal) REFERENCES principals
);
CREATE FUNCTION kteam_ontology.immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'append only' USING ERRCODE='42501'; END $$;
CREATE TRIGGER immutable_events BEFORE UPDATE OR DELETE OR TRUNCATE ON events FOR EACH STATEMENT EXECUTE FUNCTION immutable();
CREATE TRIGGER immutable_audit BEFORE UPDATE OR DELETE OR TRUNCATE ON audit FOR EACH STATEMENT EXECUTE FUNCTION immutable();

CREATE TABLE kteam_ontology.objects (
  tenant text NOT NULL, domain text NOT NULL, id text NOT NULL, kind text NOT NULL CHECK(kind IN (${kinds})),
  slug text NOT NULL, fingerprint text NOT NULL, author uuid NOT NULL, revision int NOT NULL,
  PRIMARY KEY(tenant,domain,id), UNIQUE(tenant,domain,author,fingerprint),
  FOREIGN KEY(tenant,author) REFERENCES principals,
  CHECK(id='urn:kteam:'||tenant||':L2:'||kind||':'||(split_part(id,':',6)::uuid)::text)
);
CREATE TABLE kteam_ontology.versions (
  tenant text NOT NULL, domain text NOT NULL, id text NOT NULL, revision int NOT NULL,
  valid_time int8range NOT NULL, recorded_time timestamptz NOT NULL, body jsonb NOT NULL,
  PRIMARY KEY(tenant,domain,id,revision), FOREIGN KEY(tenant,domain,id) REFERENCES objects
);
CREATE TABLE kteam_ontology.links (
  tenant text NOT NULL, domain text NOT NULL, id text NOT NULL, relation text NOT NULL, target text NOT NULL,
  origin uuid NOT NULL, recorded_at timestamptz NOT NULL,
  PRIMARY KEY(tenant,domain,id,relation,target),
  FOREIGN KEY(tenant,domain,id) REFERENCES objects, FOREIGN KEY(tenant,domain,target) REFERENCES objects
);
CREATE TABLE kteam_ontology.redirects (
  tenant text NOT NULL, domain text NOT NULL, id text NOT NULL, target text NOT NULL, recorded_at timestamptz NOT NULL,
  PRIMARY KEY(tenant,domain,id), FOREIGN KEY(tenant,domain,id) REFERENCES objects,
  FOREIGN KEY(tenant,domain,target) REFERENCES objects, CHECK(id<>target)
);
-- Consent is live authorization, not content. Replaying historical events
-- must never resurrect a withdrawn consent or a revoked token.
CREATE TABLE kteam_ontology.consents (
  tenant text NOT NULL, domain text NOT NULL, principal uuid NOT NULL, id text NOT NULL, allowed boolean NOT NULL,
  PRIMARY KEY(tenant,domain,principal,id), FOREIGN KEY(tenant,principal) REFERENCES principals
);
CREATE FUNCTION kteam_ontology.project(e events) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v jsonb := e.body; rev int := (v->>'revision')::int;
BEGIN
  IF e.action='version' THEN
    INSERT INTO objects VALUES(e.tenant,e.domain,e.id,v->>'kind',v->>'slug',v->>'fingerprint',e.principal,rev)
      ON CONFLICT(tenant,domain,id) DO UPDATE SET revision=excluded.revision,slug=excluded.slug;
    INSERT INTO versions VALUES(e.tenant,e.domain,e.id,rev,
      int8range((v->>'validFrom')::bigint,(v->>'validUntil')::bigint,'[)'),e.recorded_at,v);
  ELSIF e.action='link' THEN
    INSERT INTO links VALUES(e.tenant,e.domain,e.id,v->>'relation',v->>'target',e.principal,e.recorded_at);
  ELSIF e.action='redirect' THEN
    INSERT INTO redirects VALUES(e.tenant,e.domain,e.id,v->>'target',e.recorded_at);
  END IF;
END $$;

CREATE FUNCTION kteam_ontology.append_fact(c capabilities, op text, oid text, v jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e events;
BEGIN
  INSERT INTO events(tenant,domain,principal,action,id,body)
    VALUES(c.tenant,c.domain,c.principal,op,oid,v) RETURNING * INTO e;
  PERFORM project(e);
END $$;

CREATE FUNCTION kteam_ontology.issue(t text,d text,r text,l int,expires_ms bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE token text := replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''); p uuid; cap uuid;
BEGIN
  IF NOT EXISTS(SELECT FROM policies WHERE name=r AND l BETWEEN 0 AND max_level) THEN
    RAISE insufficient_privilege;
  END IF;
  IF expires_ms IS NOT NULL AND expires_ms<=floor(extract(epoch FROM clock_timestamp())*1000) THEN
    RAISE data_exception;
  END IF;
  INSERT INTO principals(tenant,role) VALUES(t,r) RETURNING id INTO p;
  INSERT INTO capabilities(tenant,principal,domain,hash,level,expires_at)
    VALUES(t,p,d,sha256(convert_to(token,'UTF8')),l,
      CASE WHEN expires_ms IS NULL THEN NULL ELSE to_timestamp(expires_ms/1000.0) END) RETURNING id INTO cap;
  RETURN jsonb_build_object('token',token,'capability',cap,'principal',p,'expiresAt',expires_ms);
END $$;
CREATE FUNCTION kteam_ontology.bootstrap(t text,d text) RETURNS jsonb
SET search_path=pg_catalog,kteam_ontology,pg_temp LANGUAGE plpgsql AS $$
DECLARE result jsonb;
BEGIN
  INSERT INTO tenants VALUES(t);
  result := issue(t,d,'tenant_admin',3);
  INSERT INTO audit(tenant,domain,principal,capability,action,result)
    VALUES(t,d,(result->>'principal')::uuid,(result->>'capability')::uuid,'bootstrap','ok');
  RETURN result;
END $$;

CREATE FUNCTION kteam_ontology.dispatch(c capabilities,r text,op text,b jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  t text := c.tenant; d text := c.domain; oid text := b->>'id'; o objects; target objects;
  v jsonb; e events; item jsonb; ids jsonb := '[]'; state text; dest text; result jsonb;
  by_id boolean := op IN ('ontology_get_metric','ontology_get_concept');
  formal boolean := op IN ('context','search','answer_context','ontology_search','ontology_context_pack') OR by_id;
  now_ms bigint := floor(extract(epoch FROM clock_timestamp())*1000); required int;
BEGIN
  -- Scope is locked until audit and content commit atomically. Replay and
  -- modifications serialize per domain, including competing revisions.
  IF op IN ('grant','revoke','consent','audit','rebuild') AND (r<>'tenant_admin' OR c.level<3) THEN
    RAISE insufficient_privilege;
  END IF;
  IF starts_with(op,'ontology_') AND r<>'agent' OR (op='search' AND r='agent') THEN RAISE insufficient_privilege; END IF;
  required := CASE WHEN formal OR op IN ('list','get','audit','trace') THEN 0
    WHEN op IN ('ingest','draft','review','ontology_propose_page','ontology_submit_feedback') THEN 1
    WHEN op IN ('publish','certify','rename','link','redirect','deprecate') THEN 2
    WHEN op IN ('grant','revoke','consent','rebuild') THEN 3 ELSE 4 END;
  IF c.level<required OR op IS NULL OR jsonb_typeof(b) IS DISTINCT FROM 'object' OR pg_column_size(b)>2097152 THEN
    RAISE insufficient_privilege;
  END IF;
  IF op='grant' THEN
    IF b->>'role'='tenant_admin' THEN RAISE insufficient_privilege; END IF;
    IF b?'expiresAt' AND jsonb_typeof(b->'expiresAt')<>'number' THEN RAISE data_exception; END IF;
    RETURN issue(t,d,b->>'role',(b->>'level')::int,(b->>'expiresAt')::bigint);
  ELSIF op='revoke' THEN
    UPDATE capabilities SET revoked_at=coalesce(revoked_at,clock_timestamp())
      WHERE tenant=t AND domain=d AND id=(b->>'capability')::uuid AND id<>c.id;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    RETURN '{"revoked":true}'::jsonb;
  ELSIF op='audit' THEN
    SELECT jsonb_agg(a ORDER BY a.seq DESC) INTO result FROM
      (SELECT * FROM audit WHERE tenant=t AND domain=d ORDER BY seq DESC LIMIT 200) a;
    RETURN coalesce(result,'[]');
  ELSIF op='rebuild' THEN
    DELETE FROM links WHERE tenant=t AND domain=d;
    DELETE FROM redirects WHERE tenant=t AND domain=d;
    DELETE FROM versions WHERE tenant=t AND domain=d;
    DELETE FROM objects WHERE tenant=t AND domain=d;
    FOR e IN SELECT * FROM events WHERE tenant=t AND domain=d ORDER BY seq LOOP PERFORM project(e); END LOOP;
    RETURN jsonb_build_object('objects',(SELECT count(*) FROM objects WHERE tenant=t AND domain=d));
  ELSIF op='ontology_propose_page' THEN
    IF (length(trim(b->>'term')) BETWEEN 1 AND 80 AND length(trim(b->>'definition')) BETWEEN 1 AND 2000) IS NOT TRUE
      THEN RAISE data_exception; END IF;
    -- One atomic proposal, with stable identity on duplicate requests. It never
    -- creates a public version and it does not claim to have external evidence.
    dest := encode(sha256(convert_to(jsonb_build_array('proposal',b->>'term',b->>'definition')::text,'UTF8')),'hex');
    SELECT id INTO oid FROM objects WHERE tenant=t AND domain=d AND author=c.principal AND fingerprint=dest;
    IF FOUND THEN
      v := dispatch(c,r,'get',jsonb_build_object('id',oid));
      IF v->>'status' NOT IN ('draft','review') OR v->>'source'<>'proposal' THEN RAISE serialization_failure; END IF;
    ELSE
      oid := 'urn:kteam:'||t||':L2:Page:'||gen_random_uuid();
      v := jsonb_build_object('id',oid,'kind','Page','slug',b->>'term','matchKey',b->>'matchKey',
        'definition',b->>'definition','source','proposal','status','draft','confidence',0,'revision',1,
        'fingerprint',dest,'validFrom',now_ms);
      PERFORM append_fact(c,'version',oid,v);
    END IF;
    RETURN jsonb_build_object('id',oid,'status',v->>'status');
  ELSIF op='ontology_submit_feedback' THEN
    IF length(trim(b->>'comment')) BETWEEN 1 AND 2000 IS NOT TRUE THEN RAISE data_exception; END IF;
    v := dispatch(c,r,'get',jsonb_build_object('id',oid));
    IF v->>'status' NOT IN ('published','certified') THEN RAISE insufficient_privilege; END IF;
    item := jsonb_build_object('revision',v->'revision','comment',b->>'comment');
    IF NOT EXISTS(SELECT FROM events x WHERE x.tenant=t AND x.domain=d AND x.principal=c.principal
      AND x.action='feedback' AND x.id=oid AND x.body=item) THEN
      PERFORM append_fact(c,'feedback',oid,item);
    END IF;
    RETURN jsonb_build_object('id',oid);
  ELSIF op='ingest' THEN
    IF jsonb_array_length(b->'candidates') BETWEEN 1 AND 500 IS NOT TRUE THEN RAISE data_exception; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(b->'candidates') LOOP
      IF (jsonb_typeof(item->'slug')='string' AND item->>'fingerprint' ~ '^[a-f0-9]{64}$' AND item->>'kind' IN (${kinds})
        AND length(item->>'slug') BETWEEN 1 AND 160 AND (item->>'confidence')::numeric BETWEEN 0 AND 1
        AND item->>'source' IN ('document','manual','message','meeting','ossie')) IS NOT TRUE THEN
        RAISE data_exception;
      END IF;
      IF item?'definition' AND (item->>'source' NOT IN ('document','ossie') OR
        jsonb_typeof(item->'definition')<>'string' OR length(trim(item->>'definition')) NOT BETWEEN 1 AND 2000)
        THEN RAISE data_exception; END IF;
      SELECT id INTO oid FROM objects WHERE tenant=t AND domain=d AND author=c.principal AND fingerprint=item->>'fingerprint';
      IF FOUND AND EXISTS(SELECT FROM consents z WHERE z.tenant=t AND z.domain=d AND z.id=oid AND z.principal=c.principal AND NOT z.allowed)
        THEN RAISE insufficient_privilege;
      ELSIF NOT FOUND THEN
        oid := 'urn:kteam:'||t||':L2:'||(item->>'kind')||':'||gen_random_uuid();
        v := jsonb_build_object('id',oid,'kind',item->>'kind','slug',item->>'slug','matchKey',item->>'matchKey','source',item->>'source',
          'definition',item->'definition','confidence',(item->>'confidence')::numeric,'fingerprint',item->>'fingerprint','validFrom',now_ms);
        PERFORM append_fact(c,'version',oid,v||'{"status":"snippet","revision":1}'::jsonb);
        PERFORM append_fact(c,'version',oid,v||'{"status":"candidate","revision":2}'::jsonb);
      END IF;
      ids := ids||jsonb_build_array(oid);
    END LOOP;
    RETURN jsonb_build_object('ids',ids);
  END IF;

  IF formal OR op IN ('get','list') THEN
    -- Check consent *before* selecting a version and check current consent
    -- even on historical reads. A retired version cannot reveal its predecessor.
    SELECT jsonb_agg(s.body ORDER BY s.id) INTO result FROM (
      SELECT a.id,w.body||jsonb_build_object('recordedAt',w.recorded_time)||
        CASE WHEN op='search' THEN jsonb_build_object('total',count(*) OVER ()) ELSE '{}'::jsonb END AS body
      FROM objects a JOIN LATERAL (
        SELECT x.* FROM versions x WHERE x.tenant=t AND x.domain=d AND x.id=a.id
          AND lower(x.valid_time)<=coalesce((b->>'asOf')::bigint,now_ms)
          AND x.recorded_time<=least(coalesce((b->>'recordedAt')::timestamptz,clock_timestamp()),clock_timestamp())
          ORDER BY x.revision DESC LIMIT 1
      ) w ON true
      WHERE a.tenant=t AND a.domain=d AND (NOT (op='get' OR by_id) OR a.id=oid)
        AND (NOT formal OR (w.body->>'status' IN ('published','certified') AND (
          by_id OR CASE WHEN op='answer_context' THEN
            encode(sha256(convert_to(w.body->>'matchKey','UTF8')),'hex')=b->>'matchDigest'
            ELSE position(b->>'matchKey' IN w.body->>'matchKey')>0 OR
                 position(lower(b->>'query') IN lower(w.body->>'slug'))>0 END)))
        AND w.valid_time @> coalesce((b->>'asOf')::bigint,now_ms)
        AND NOT EXISTS (SELECT FROM consents z WHERE z.tenant=t AND z.domain=d AND z.id=a.id AND z.principal=c.principal AND NOT z.allowed)
        AND (r IN ('tenant_admin','domain_steward') OR
          (a.author=c.principal AND w.body->>'status' IN ('snippet','candidate','draft','review')) OR
          (w.body->>'status' IN ('published','certified') AND EXISTS
            (SELECT FROM consents z WHERE z.tenant=t AND z.domain=d AND z.id=a.id AND z.principal=c.principal AND z.allowed)))
      ORDER BY a.id LIMIT CASE WHEN formal AND op<>'search' THEN 501 ELSE 500 END
    ) s;
    IF formal OR op='list' THEN RETURN coalesce(result,'[]'); END IF;
    IF result IS NULL THEN RAISE insufficient_privilege; END IF;
    RETURN result->0;
  END IF;

  SELECT * INTO o FROM objects WHERE tenant=t AND domain=d AND id=oid;
  IF NOT FOUND OR (r NOT IN ('tenant_admin','domain_steward') AND o.author<>c.principal) THEN RAISE insufficient_privilege; END IF;
  IF op<>'consent' AND EXISTS(SELECT FROM consents z WHERE z.tenant=t AND z.domain=d AND z.id=oid AND z.principal=c.principal AND NOT z.allowed)
    THEN RAISE insufficient_privilege; END IF;
  IF op='trace' THEN
    IF r NOT IN ('tenant_admin','domain_steward') THEN RAISE insufficient_privilege; END IF;
    RETURN jsonb_build_object(
      'feedback',coalesce((SELECT jsonb_agg(x.body||jsonb_build_object('principal',x.principal,'recordedAt',x.recorded_at) ORDER BY x.seq)
        FROM events x WHERE x.tenant=t AND x.domain=d AND x.id=oid AND x.action='feedback'),'[]'),
      'links',coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.recorded_at) FROM links l
        WHERE l.tenant=t AND l.domain=d AND (l.id=oid OR l.target=oid) AND NOT EXISTS
          (SELECT FROM consents z WHERE z.tenant=t AND z.domain=d AND z.id IN (l.id,l.target) AND z.principal=c.principal AND NOT z.allowed)),'[]'),
      'redirect',(SELECT z.target FROM redirects z WHERE z.tenant=t AND z.domain=d AND z.id=oid AND NOT EXISTS
          (SELECT FROM consents x WHERE x.tenant=t AND x.domain=d AND x.id=z.target AND x.principal=c.principal AND NOT x.allowed)));
  END IF;
  IF o.revision IS DISTINCT FROM (b->>'revision')::int THEN RAISE serialization_failure; END IF;
  SELECT body INTO v FROM versions WHERE tenant=t AND domain=d AND id=oid AND revision=o.revision;
  state := v->>'status';
  IF op='consent' THEN
    IF NOT EXISTS(SELECT FROM capabilities WHERE tenant=t AND domain=d AND principal=(b->>'principal')::uuid AND revoked_at IS NULL)
       OR jsonb_typeof(b->'allowed') IS DISTINCT FROM 'boolean' THEN RAISE insufficient_privilege; END IF;
    INSERT INTO consents VALUES(t,d,(b->>'principal')::uuid,oid,(b->>'allowed')::boolean)
      ON CONFLICT(tenant,domain,principal,id) DO UPDATE SET allowed=excluded.allowed;
    RETURN '{"updated":true}'::jsonb;
  END IF;
  IF op IN ('link','redirect') THEN
    SELECT * INTO target FROM objects WHERE tenant=t AND domain=d AND id=b->>'target';
    IF NOT FOUND OR target.id=oid OR EXISTS(SELECT FROM consents z WHERE z.tenant=t AND z.domain=d AND z.id=target.id AND z.principal=c.principal AND NOT z.allowed) THEN RAISE insufficient_privilege; END IF;
    IF target.revision IS DISTINCT FROM (b->>'targetRevision')::int THEN RAISE serialization_failure; END IF;
    IF op='redirect' THEN
      IF target.kind<>o.kind OR EXISTS(SELECT FROM redirects z WHERE z.tenant=t AND z.domain=d AND (z.id=target.id OR z.target=oid)) THEN
        RAISE data_exception;
      END IF;
    ELSIF ((o.kind,b->>'relation',target.kind) IN (${relations.join(',')})) IS NOT TRUE THEN RAISE data_exception;
    END IF;
    PERFORM append_fact(c,op,oid,jsonb_build_object('target',target.id,'relation',b->>'relation'));
    RETURN '{"updated":true}'::jsonb;
  END IF;
  IF op='rename' THEN
    IF length(trim(b->>'slug')) BETWEEN 1 AND 160 IS NOT TRUE THEN RAISE data_exception; END IF;
    v := v||jsonb_build_object('slug',b->>'slug','matchKey',b->>'matchKey');
  ELSIF op='draft' AND state='candidate' THEN
    IF v->>'source' IN ('message','meeting') THEN RAISE insufficient_privilege; END IF;
    IF b?'metric' AND (o.kind<>'Metric' OR jsonb_typeof(b->'metric')<>'object'
      OR (b->'metric')-ARRAY['formula','grain','timeBasis','filters','unit','owner']<>'{}'::jsonb) THEN RAISE data_exception; END IF;
    v := v||jsonb_build_object('status','draft','metric',b->'metric');
  ELSIF op='review' AND state='draft' THEN
    v := v||'{"status":"review"}'::jsonb;
  ELSIF op IN ('publish','certify') AND state='review' THEN
    IF (b?'validFrom' AND jsonb_typeof(b->'validFrom')<>'number') OR (b?'validUntil' AND jsonb_typeof(b->'validUntil')<>'number') OR
       (op='certify')<>(o.kind='Metric') THEN RAISE data_exception; END IF;
    IF op='certify' AND ((b->>'validFrom')::bigint>0 AND (b->>'validUntil')::bigint>(b->>'validFrom')::bigint
      AND NOT EXISTS(SELECT FROM unnest(ARRAY['formula','grain','timeBasis','filters','unit','owner']) k
        WHERE jsonb_typeof(v->'metric'->k) IS DISTINCT FROM 'string' OR trim(v->'metric'->>k)='')) IS NOT TRUE
      THEN RAISE data_exception; END IF;
    dest := CASE WHEN op='certify' THEN 'certified' ELSE 'published' END;
    v := v||jsonb_build_object('status',dest,'approvedBy',c.principal,'approvedRevision',o.revision+1,'validFrom',coalesce((b->>'validFrom')::bigint,now_ms),'validUntil',b->'validUntil');
    IF (v->>'validFrom')::bigint NOT BETWEEN 1 AND 8640000000000000 OR (v->>'validUntil')::bigint>8640000000000000 OR
       (v->>'validUntil')::bigint<=(v->>'validFrom')::bigint THEN RAISE data_exception; END IF;
  ELSIF op='deprecate' AND state IN ('published','certified') THEN
    v := v||jsonb_build_object('status','deprecated','validFrom',now_ms,'validUntil',null);
  ELSE RAISE serialization_failure;
  END IF;
  v := v||jsonb_build_object('revision',o.revision+1);
  PERFORM append_fact(c,'version',oid,v);
  RETURN v;
END $$;

CREATE FUNCTION kteam_ontology.invoke(token text,t text,d text,op text,b jsonb) RETURNS jsonb
SECURITY DEFINER SET search_path=pg_catalog,kteam_ontology,pg_temp LANGUAGE plpgsql AS $$
DECLARE c capabilities; r text; result jsonb; outcome text := 'ok'; subjects text[];
BEGIN
  BEGIN
    SELECT * INTO c FROM capabilities WHERE hash=sha256(convert_to(token,'UTF8'));
    IF NOT FOUND OR c.revoked_at IS NOT NULL OR (c.expires_at IS NOT NULL AND c.expires_at<=clock_timestamp())
      OR c.tenant IS DISTINCT FROM t THEN RAISE insufficient_privilege; END IF;
    SELECT role INTO r FROM principals WHERE tenant=t AND id=c.principal;
    IF r='tenant_admin' AND d ~ '^[a-z][a-z0-9-]{0,47}$' THEN c.domain:=d; END IF;
    IF c.domain IS DISTINCT FROM d THEN RAISE insufficient_privilege; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(t||':'||d,0));
    PERFORM 1 FROM capabilities x WHERE x.tenant=t AND x.id=c.id AND x.revoked_at IS NULL
      AND (x.expires_at IS NULL OR x.expires_at>clock_timestamp()) FOR SHARE;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    result := dispatch(c,r,op,b);
    IF op IN ('list','context','search','answer_context','ontology_search','ontology_context_pack') THEN SELECT array_agg(value->>'id') INTO subjects FROM jsonb_array_elements(result);
    ELSIF op='ingest' THEN SELECT array_agg(value) INTO subjects FROM jsonb_array_elements_text(result->'ids');
    ELSIF op='grant' THEN subjects:=ARRAY[result->>'capability'];
    ELSIF op='ontology_propose_page' THEN subjects:=ARRAY[result->>'id'];
    ELSE subjects:=array_remove(ARRAY[b->>'id',b->>'target',b->>'principal',b->>'capability'],NULL);
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN outcome:='denied';
    WHEN serialization_failure OR unique_violation THEN outcome:='conflict';
    WHEN data_exception OR integrity_constraint_violation THEN outcome:='invalid';
  END;
  -- Return a denial rather than aborting the transaction and losing its audit.
  INSERT INTO audit(tenant,domain,principal,capability,action,subjects,result,detail)
    VALUES(c.tenant,c.domain,c.principal,c.id,left(op,48),subjects,outcome,
      jsonb_strip_nulls(jsonb_build_object('role',r,'level',c.level,
        'issuedRole',CASE WHEN op='grant' AND outcome='ok' THEN b->>'role' END,
        'issuedLevel',CASE WHEN op='grant' AND outcome='ok' THEN (b->>'level')::int END,
        'allowed',CASE WHEN op='consent' AND outcome='ok' THEN (b->>'allowed')::boolean END)));
  IF outcome<>'ok' THEN RETURN jsonb_build_object('error',outcome); END IF;
  RETURN jsonb_build_object('result',result);
END $$;
-- A later broad GRANT must not make rows readable outside the owner gateway.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE principals ENABLE ROW LEVEL SECURITY;
ALTER TABLE capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE links ENABLE ROW LEVEL SECURITY;
ALTER TABLE redirects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA kteam_ontology FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA kteam_ontology FROM PUBLIC;
`;

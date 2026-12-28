import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from "node:module";

type Service = {
  entrypoint:string[];
  depends_on:Record<string,{condition:string}>;
  volumes:string[];
  environment:Record<string,string>;
};

test('编译器双迁移后必须初始化并核验向量列，服务重启也要复核',()=>{
  const source = readFileSync(new URL('../../deploy/ontology/compose.yaml',import.meta.url),'utf8');
  const {services} = createRequire(import.meta.url)("js-yaml").load(source) as {services:Record<string,Service>};
  const complete = (service:string,prerequisite:string)=>{
    assert.equal(services[service]!.depends_on[prerequisite]?.condition,'service_completed_successfully');
  };
  for (const migration of ['migrate','migrate-ui']) {
    complete(migration,'verify');
    complete('verify-storage',migration);
  }
  for (const [name,mode] of [
    ['verify-storage','prepare-storage'],['compiler','server'],['ingestion-service','ingestion_service'],
  ] as const) {
    const service = services[name]!;
    if (name!=='verify-storage') complete(name,'verify-storage');
    assert.equal(service.environment.EMBED_DIMENSIONS,'512');
    assert.ok(service.volumes.includes('./verify.py:/verify.py:ro'));
    assert.deepEqual(service.entrypoint.slice(-3),['python','/verify.py',mode]);
  }
});

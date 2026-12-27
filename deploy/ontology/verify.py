"""Refuse startup until local model, storage and field boundaries agree."""
import http.client
import importlib.metadata
import json
import math
import os
import re
import sys

from psycopg import connect, sql

env = os.environ


def check(condition, message):
    if not condition:
        raise SystemExit(message)


def request(host, route, payload=None):
    service = http.client.HTTPConnection(host, timeout=15)
    try:
        service.request("POST" if payload else "GET", route,
                        json.dumps(payload) if payload else None,
                        {"Content-Type": "application/json", "Cache-Control": "no-store"})
        response = service.getresponse()
        check(response.status == 200, "Unhealthy local model endpoint")
        return json.loads(response.read(65536))
    finally:
        service.close()


def preflight():
    check(env["APP_VERSION"] == "1.5.0", "Compiler version mismatch")
    check(not any(dist.name.lower().startswith("kumo") for dist in importlib.metadata.distributions()),
          "Unexpected optional package in compiler image")
    check(env["EMBED_DIMENSIONS"] == "512", "EMBED_DIMENSIONS must be 512")
    vector = request("vectors:8015", "/v1/embeddings", {"model": env["EMBED_MODEL"], "input": ["probe"]})
    values = vector["data"][0]["embedding"]
    check(len(values) == 512 and all(map(math.isfinite, values)), "Embedding output does not match EMBED_DIMENSIONS=512")
    scores = request("vectors:8015", "/v1/rerank", {"query": "probe", "documents": ["probe"]})
    check(math.isfinite(scores["results"][0]["relevance_score"]), "Reranking failed")
    models = request("inference:8123", "/v1/models")
    check(any(m["id"] == env["REASONING_MODEL"] for m in models["data"]), "Local chat model unavailable")


# The pinned compiler creates these two collections on first use, after migrations.
# Create empty collections through its public API. No sample row or model call is needed.
def prepare_storage():
    sys.path.insert(0, "/app")
    from auto_ontology.vdb import get_data_vdb, get_semantic_vdb
    for factory in (get_data_vdb, get_semantic_vdb):
        store = factory()
        try:
            store.create_index()
        finally:
            store.close()


def check_storage():
    check(env["EMBED_DIMENSIONS"] == "512", "EMBED_DIMENSIONS must be 512")
    with connect(host="postgres", user="catalog", dbname="catalog",
                 password=env["POSTGRES_PASSWORD"], connect_timeout=5) as db:
        columns = db.execute("""
            SELECT n.nspname,c.relname,a.attname,a.atttypmod FROM pg_catalog.pg_attribute a
            JOIN pg_catalog.pg_type t ON a.atttypid=t.oid
            JOIN pg_catalog.pg_class c ON a.attrelid=c.oid
            JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
            WHERE t.typname IN ('halfvec','vector') AND NOT a.attisdropped AND c.relkind IN ('r','p')
        """).fetchall()
    required = {("vdb", name, "embedding") for name in ("data_objects_layer", "semantic_layer")}
    check(required.issubset({row[:3] for row in columns}), "Missing required catalog or semantic embedding column")
    check(not any(row[3] != 512 for row in columns), "Stored vector size does not match EMBED_DIMENSIONS=512")


def start():
    mode = sys.argv[1:]
    if mode == ["prepare-storage"]:
        check(env["EMBED_DIMENSIONS"] == "512", "EMBED_DIMENSIONS must be 512")
        prepare_storage()
        check_storage()
        print("Catalog and semantic embedding columns verified at 512 dimensions")
    elif mode in (["server"], ["ingestion_service"]):
        # A service restart can occur independently of both one-shot jobs.
        check_storage()
        os.execv("/usr/local/bin/entrypoint.sh", ["/usr/local/bin/entrypoint.sh", mode[0]])
    elif mode == ["snapshot"]:
        preflight()
        with open("/schema.json", "rb") as stream:
            data = json.loads(stream.read(16 * 1024 * 1024))
        projection(data)
        print("Snapshot verified", data["version"], data["fingerprint"])
    else:
        raise SystemExit("Invalid compiler startup mode")


def identifier(value):
    check(re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]{0,62}", value), "Invalid identifier")
    return sql.Identifier(value)


def relation(obj):
    return sql.SQL("{}.{}").format(identifier(obj["schema"]), identifier(obj["table"]))


def projection(snapshot):
    check(snapshot["version"] in ("schema-only-v1", "masked-shape-v1") and
          re.fullmatch("[0-9a-f]{64}", snapshot["fingerprint"]), "Missing snapshot policy")
    check(0 < len(snapshot["tables"]) <= 256, "Snapshot size invalid")
    password = env["SNAPSHOT_PASSWORD"]
    check(re.fullmatch("[A-Za-z0-9_-]{20,128}", password) and
          len({password, env["POSTGRES_PASSWORD"], env["PROJECTION_PASSWORD"]}) == 3,
          "Snapshot credentials must be distinct, URL-safe and at least 20 characters")
    with connect(host="projection", user="snapshot_owner", dbname="snapshot",
                 password=env["PROJECTION_PASSWORD"], connect_timeout=5) as db:
        # A repeated run against an existing projection must fail, never merge two domains.
        db.execute(sql.SQL("CREATE ROLE snapshot_reader LOGIN PASSWORD {}").format(sql.Literal(password)))
        db.execute("ALTER ROLE snapshot_reader SET default_transaction_read_only = on")
        db.execute("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
        for table in snapshot["tables"]:
            namespace = identifier(table["schema"])
            db.execute(sql.SQL("CREATE SCHEMA IF NOT EXISTS {}").format(namespace))
            db.execute(sql.SQL("GRANT USAGE ON SCHEMA {} TO snapshot_reader").format(namespace))
            fields = []
            for column in table["columns"]:
                # No source SQL text, defaults, comments or field samples are executed/copied.
                kind = column["type"]
                check(kind in ("int2","int4","int8","float4","float8","numeric","bool","text","varchar",
                               "bpchar","timestamp","timestamptz","date","uuid","time"), "Unsupported column type")
                fields.append(sql.SQL("{} pg_catalog.{} {}").format(
                    identifier(column["name"]), identifier(kind), sql.SQL("NOT NULL" if column["required"] else "")))
            db.execute(sql.SQL("CREATE TABLE {} ({})").format(relation(table), sql.SQL(",").join(fields)))
            db.execute(sql.SQL("GRANT SELECT ON {} TO snapshot_reader").format(relation(table)))
        for key in snapshot["keys"]:
            kind = {"p": "PRIMARY KEY", "u": "UNIQUE", "f": "FOREIGN KEY"}[key["kind"]]
            stmt = sql.SQL("ALTER TABLE {} ADD {} ({})").format(
                relation(key), sql.SQL(kind), sql.SQL(",").join(map(identifier, key["columns"])))
            if key["kind"] == "f":
                target = key["target"]
                stmt += sql.SQL(" REFERENCES {} ({})").format(
                    relation(target), sql.SQL(",").join(map(identifier, target["columns"])))
            db.execute(stmt)


if __name__ == "__main__":
    try:
        start()
    except Exception:
        sys.exit("Compiler preflight failed. Check local services, credentials, vector tables and snapshot format.")

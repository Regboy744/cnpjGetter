# Embeds companies (Razão Social + Nome Fantasia + CNAE) using native PyTorch.
# This script automatically drops the HNSW vector index if there is a massive backlog (>1M rows).
# 
# IMPORTANT: If the script drops the index (e.g. during the initial 26M row backfill),
# you MUST recreate it manually in PostgreSQL once the script finishes so the website is fast:
# 
#     CREATE INDEX leads_vec_idx ON leads USING hnsw (vec vector_cosine_ops);
# 
# (For routine updates <1M rows, the script keeps the index active so you don't need to do anything).

import os
import sys
import json
import psycopg2
from psycopg2.extras import execute_values
from sentence_transformers import SentenceTransformer

# Setup Database Connection
DB_URL = os.environ.get("DATABASE_URL")
if not DB_URL:
    HOST = os.environ.get("PGHOST", "/var/run/postgresql")
    DB = os.environ.get("PGDATABASE", "cnpj")
    USER = os.environ.get("PGUSER", os.environ.get("USER"))
    DB_URL = f"dbname={DB} host={HOST} user={USER}"

try:
    conn = psycopg2.connect(DB_URL)
    conn.autocommit = True
    cursor = conn.cursor()
except Exception as e:
    print(f"Failed to connect to database: {e}")
    sys.exit(1)

# Ensure pgvector is setup
cursor.execute("CREATE EXTENSION IF NOT EXISTS vector")
cursor.execute("ALTER TABLE leads ADD COLUMN IF NOT EXISTS vec vector(1024)")

print("Creating partial index to speed up database scans... (this takes a few seconds)")
cursor.execute("CREATE INDEX IF NOT EXISTS leads_vec_null_idx ON leads (cnpj) WHERE vec IS NULL")

# Get pending count
cursor.execute("SELECT count(*) FROM leads WHERE vec IS NULL")
pending_count = cursor.fetchone()[0]

if pending_count > 1000000:
    print("Massive backlog detected (>1M). Dropping HNSW Vector Index to massively speed up DB writes...")
    print("(You will need to manually run 'CREATE INDEX leads_vec_idx ON leads USING hnsw (vec vector_cosine_ops);' when finished)")
    cursor.execute("DROP INDEX IF EXISTS leads_vec_idx")
else:
    print("Routine update detected. Keeping HNSW index active for real-time website search.")

if pending_count == 0:
    print("All leads are already embedded!")
    sys.exit(0)

print(f"Pending leads to embed: {pending_count}")
print("Loading BAAI/bge-m3 into GPU...")

# Load the model directly to GPU. 
model = SentenceTransformer("BAAI/bge-m3", device="cuda")

# CRITICAL FIX: The bge-m3 model allows up to 8192 tokens by default. 
# If even one company has a weirdly long description, PyTorch tries to allocate 
# a massive matrix and crashes the GPU. We cap it to 512 tokens (which is plenty 
# for a company name and CNAE). This completely prevents the quadratic memory explosion.
model.max_seq_length = 512

# We keep the DB pull size large to reduce database trips
BATCH_SIZE = 8192  
processed = 0

import time

print(f"Starting embedding process using PyTorch...")

while True:
    t0 = time.time()
    cursor.execute("""
        SELECT cnpj, razao_social, nome_fantasia, cnae_descricao 
        FROM leads 
        WHERE vec IS NULL 
        LIMIT %s
    """, (BATCH_SIZE,))
    
    batch = cursor.fetchall()
    t1 = time.time()
    
    if not batch:
        break
        
    cnpjs = []
    inputs = []
    
    for row in batch:
        cnpj, razao, fantasia, cnae = row
        cnpjs.append(cnpj)
        
        parts = []
        if razao: parts.append(razao)
        if fantasia: parts.append(f"Nome Fantasia: {fantasia}")
        if cnae: parts.append(f"Atividade: {cnae}")
        
        inputs.append(". ".join(parts))
    
    t2 = time.time()
    # Generate embeddings on the GPU
    # With max_seq_length capped, a batch size of 512 is incredibly stable and very fast.
    embeddings = model.encode(inputs, batch_size=512, convert_to_numpy=True, show_progress_bar=False)
    t3 = time.time()
    
    # Use extremely fast C-based JSON serialization instead of slow python loops
    embeddings_list = embeddings.tolist()
    update_data = [(cnpjs[i], json.dumps(embeddings_list[i])) for i in range(len(batch))]
    t4 = time.time()
    
    # Extremely fast bulk update
    execute_values(
        cursor,
        """
        UPDATE leads AS l
        SET vec = v.vec::vector
        FROM (VALUES %s) AS v(cnpj, vec)
        WHERE l.cnpj = v.cnpj
        """,
        update_data,
        page_size=BATCH_SIZE
    )
    t5 = time.time()
    
    processed += len(batch)
    print(f"Processed: {processed} / {pending_count} | DB Fetch: {t1-t0:.2f}s | Encode: {t3-t2:.2f}s | Format: {t4-t3:.2f}s | DB Write: {t5-t4:.2f}s")

print("Done!")
cursor.close()
conn.close()

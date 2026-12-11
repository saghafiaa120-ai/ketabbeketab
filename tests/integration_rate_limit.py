"""Opt-in MySQL integration test. Set TEST_RATE_LIMIT_DATABASE to a disposable database."""
import hashlib
import os
import subprocess
import sys
import uuid
from unittest.mock import patch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

name = os.environ.get('TEST_RATE_LIMIT_DATABASE')
if not name:
    raise SystemExit('Set TEST_RATE_LIMIT_DATABASE to a disposable MySQL database.')
os.environ.update(DB_NAME=name, SEED_DEMO_BOOKS='0', ENSURE_ADMIN='0',
                  SECRET_KEY='rate-limit-test', DB_STARTUP_ATTEMPTS='1')
os.environ.pop('DATABASE_URL', None)
os.environ.pop('DB_URL', None)
import app as app_module

if len(sys.argv) > 1 and sys.argv[1] == 'worker':
    bucket = sys.argv[2]
    results = [app_module.rate_limited(bucket, 5, 3600) for _ in range(5)]
    print('RESULT:' + ''.join('1' if item else '0' for item in results), flush=True)
    raise SystemExit(0)

bucket = 'integration-' + uuid.uuid4().hex
other = bucket + '-other'
keys = [hashlib.sha256(item.encode()).hexdigest() for item in (bucket, other)]
try:
    workers = [subprocess.Popen([sys.executable, __file__, 'worker', bucket],
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
               for _ in range(4)]
    results = []
    for worker in workers:
        out, err = worker.communicate(timeout=40)
        assert worker.returncode == 0, (out, err)
        result = next(line[7:] for line in out.splitlines() if line.startswith('RESULT:'))
        results.extend(result)
    assert results.count('0') == 5 and results.count('1') == 15, results
    assert app_module.rate_limited(other, 1, 3600) is False
    assert app_module.rate_limited(other, 1, 3600) is True
    with app_module.db_cursor() as (db, cur):
        cur.execute("UPDATE rate_limit_buckets SET events='[0]', expires_at=0 WHERE bucket_hash=%s", (keys[1],))
        db.commit()
    assert app_module.rate_limited(other, 1, 3600) is False
    with app_module.app.test_client() as client:
        token = client.get('/api/csrf').json['token']
        with patch.object(app_module, 'get_db', side_effect=app_module.MySQLError('unavailable')):
            response = client.post('/api/contact', headers={'X-CSRF-Token': token}, json={})
            assert response.status_code == 503, response.status_code
    print('PASS: 4 processes share one limit; separate buckets, expiration and database failure')
finally:
    with app_module.db_cursor() as (db, cur):
        cur.execute('DELETE FROM rate_limit_buckets WHERE bucket_hash IN (%s, %s)', keys)
        db.commit()

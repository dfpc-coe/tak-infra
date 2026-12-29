import { certificateRow } from '../AdminCert.js';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert';

test('AdminCert - certificateRow', async (t) => {
    const dir = await fsp.mkdtemp(join(tmpdir(), 'tak-admin-cert-'));
    t.after(() => fsp.rm(dir, { recursive: true, force: true }));

    execFileSync('openssl', [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
        '-keyout', join(dir, 'admin.key'), '-out', join(dir, 'admin.crt'),
        '-subj', '/C=US/ST=CO/O=COTAK/OU=TAK/CN=TAKServer-admin'
    ], { stdio: 'ignore' });

    const crt = await fsp.readFile(join(dir, 'admin.crt'), 'utf-8');
    const pem = `Bag Attributes\n    friendlyName: TAKServer-admin\n${crt}${crt}`;

    const row = certificateRow(pem, 'TAKServer-admin');

    const fingerprint = execFileSync('openssl', [
        'x509', '-in', join(dir, 'admin.crt'), '-noout', '-fingerprint', '-sha256'
    ]).toString().trim().split('=')[1];

    assert.strictEqual(row.hash, fingerprint);
    assert.strictEqual(row.subject_dn, 'CN=TAKServer-admin,OU=TAK,O=COTAK,ST=CO,C=US');
    assert.strictEqual(row.user_dn, 'TAKServer-admin');
    assert.strictEqual(row.creator_dn, 'tak-infra');
    assert.strictEqual(new X509Certificate(row.certificate).fingerprint256, fingerprint);
    assert.strictEqual(row.effective_date.getTime(), row.issuance_date.getTime());
    assert.ok(row.expiration_date > row.effective_date);

    assert.throws(() => certificateRow('not a certificate', 'TAKServer-admin'), /No certificate found/);
});

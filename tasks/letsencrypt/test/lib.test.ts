import test from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bundle, leafCertificate, renewalReason, rolloutPending } from '../lib.js';

function issue(domain: string, days: number, issuer = 'R11'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letsencrypt-'));

    try {
        execFileSync('openssl', [
            'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
            '-keyout', path.join(dir, 'ca.key'), '-out', path.join(dir, 'ca.pem'),
            '-days', '3650', '-subj', `/O=Lets Encrypt/CN=${issuer}`
        ], { stdio: 'ignore' });

        execFileSync('openssl', [
            'req', '-newkey', 'rsa:2048', '-nodes',
            '-keyout', path.join(dir, 'privkey.pem'), '-out', path.join(dir, 'csr.pem'),
            '-subj', `/CN=${domain}`, '-addext', `subjectAltName=DNS:${domain}`
        ], { stdio: 'ignore' });

        execFileSync('openssl', [
            'x509', '-req', '-in', path.join(dir, 'csr.pem'),
            '-CA', path.join(dir, 'ca.pem'), '-CAkey', path.join(dir, 'ca.key'), '-CAcreateserial',
            '-out', path.join(dir, 'cert.pem'), '-days', String(days), '-copy_extensions', 'copy'
        ], { stdio: 'ignore' });

        return bundle(
            fs.readFileSync(path.join(dir, 'privkey.pem'), 'utf8'),
            fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8') + fs.readFileSync(path.join(dir, 'ca.pem'), 'utf8')
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const opts = { domain: 'ops.example.com', production: true, renewDays: 30 };

test('renewalReason - nothing stored', () => {
    assert.strictEqual(renewalReason(undefined, opts), 'no certificate stored');
    assert.strictEqual(renewalReason('', opts), 'no certificate stored');
    assert.strictEqual(renewalReason('not a certificate', opts), 'stored certificate is unreadable');
});

test('renewalReason - current certificate', () => {
    const current = issue('ops.example.com', 90);

    assert.strictEqual(leafCertificate(current)?.subject, 'CN=ops.example.com');
    assert.strictEqual(renewalReason(current, opts), undefined);
});

test('renewalReason - expiring certificate', () => {
    const current = issue('ops.example.com', 90);

    assert.strictEqual(
        renewalReason(current, { ...opts, now: new Date(Date.now() + 61 * 86400000) }),
        'stored certificate expires in 28 days'
    );
    assert.strictEqual(renewalReason(issue('ops.example.com', 10), opts), 'stored certificate expires in 9 days');
});

test('renewalReason - domain change', () => {
    assert.strictEqual(
        renewalReason(issue('old.example.com', 90), opts),
        'stored certificate is not valid for ops.example.com'
    );
});

test('renewalReason - staging and production', () => {
    const staging = issue('ops.example.com', 90, '(STAGING) Pseudo Plum E5');
    const production = issue('ops.example.com', 90);

    assert.strictEqual(renewalReason(staging, opts), 'stored certificate is from staging, production requested');
    assert.strictEqual(renewalReason(staging, { ...opts, production: false }), undefined);
    assert.strictEqual(
        renewalReason(production, { ...opts, production: false }),
        'stored certificate is from production, staging requested'
    );
});

test('rolloutPending', () => {
    const storedAt = new Date('2027-01-10T09:00:00Z');
    const before = new Date('2027-01-09T09:00:00Z');
    const after = new Date('2027-01-10T09:00:05Z');

    assert.strictEqual(rolloutPending([{ status: 'PRIMARY', createdAt: before }], storedAt), true);
    assert.strictEqual(rolloutPending([{ status: 'PRIMARY', createdAt: after }], storedAt), false);
    assert.strictEqual(rolloutPending([{ status: 'ACTIVE', createdAt: after }, { status: 'PRIMARY', createdAt: before }], storedAt), true);
    assert.strictEqual(rolloutPending([{ status: 'ACTIVE', createdAt: after }], storedAt), true);
    assert.strictEqual(rolloutPending(undefined, storedAt), true);
});

import { X509Certificate, createHash } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import pg from 'pg';

export type CertificateRow = {
    creator_dn: string;
    subject_dn: string;
    user_dn: string;
    certificate: string;
    hash: string;
    issuance_date: Date;
    effective_date: Date;
    expiration_date: Date;
};

if (import.meta.url === `file://${process.argv[1]}`) {
    for (const env of ['PostgresUsername', 'PostgresPassword', 'PostgresURL']) {
        if (!process.env[env]) {
            console.error(`${env} Environment Variable not set`);
            process.exit(1);
        }
    }

    const path = process.argv[2];
    const user = process.argv[3];
    if (!path || !user) {
        console.error('usage: AdminCert.ts <certificate.pem> <username>');
        process.exit(1);
    }

    const row = certificateRow(await fsp.readFile(path, 'utf-8'), user);

    const inserted = await register(row, {
        url: process.env.PostgresURL!,
        username: process.env.PostgresUsername!,
        password: process.env.PostgresPassword!
    });

    console.log(`ok - TAK Server - Admin Client Certificate ${inserted ? 'registered' : 'already registered'} (${row.hash})`);
}

/**
 * Build the row TAK Server stores for a certificate it issued, from the first certificate in a PEM file
 */
export function certificateRow(pem: string, user: string): CertificateRow {
    const block = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
    if (!block) throw new Error('No certificate found in PEM');

    const cert = new X509Certificate(block[0]);

    const hash = createHash('sha256')
        .update(cert.raw)
        .digest('hex')
        .toUpperCase()
        .match(/.{2}/g)!
        .join(':');

    return {
        creator_dn: 'tak-infra',
        subject_dn: cert.subject.split('\n').filter(Boolean).reverse().join(','),
        user_dn: user,
        certificate: cert.toString(),
        hash,
        issuance_date: new Date(cert.validFrom),
        effective_date: new Date(cert.validFrom),
        expiration_date: new Date(cert.validTo)
    };
}

export async function register(
    row: CertificateRow,
    db: { url: string; username: string; password: string }
): Promise<boolean> {
    const client = await connect(db);

    try {
        const res = await client.query(`
            INSERT INTO certificate (
                creator_dn, subject_dn, user_dn, certificate, hash,
                issuance_date, effective_date, expiration_date
            )
            SELECT $1, $2, $3, $4, $5::varchar, $6, $7, $8
            WHERE NOT EXISTS (SELECT 1 FROM certificate WHERE hash = $5::varchar)
        `, [
            row.creator_dn, row.subject_dn, row.user_dn, row.certificate, row.hash,
            row.issuance_date, row.effective_date, row.expiration_date
        ]);

        return res.rowCount === 1;
    } finally {
        await client.end();
    }
}

async function connect(db: { url: string; username: string; password: string }): Promise<pg.Client> {
    const url = new URL(db.url);

    const config = {
        host: url.hostname,
        port: url.port ? Number(url.port) : 5432,
        database: decodeURIComponent(url.pathname.slice(1)),
        user: db.username,
        password: db.password
    };

    const secure = new pg.Client({ ...config, ssl: { rejectUnauthorized: false } });

    try {
        await secure.connect();
        return secure;
    } catch (err) {
        await secure.end().catch(() => {});
        if (!(err instanceof Error) || !err.message.includes('does not support SSL')) throw err;
    }

    const plain = new pg.Client(config);
    await plain.connect();
    return plain;
}

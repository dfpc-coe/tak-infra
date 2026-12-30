import { X509Certificate } from 'node:crypto';

const CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/;

export type RenewalOptions = {
    domain: string;
    production: boolean;
    renewDays: number;
    now?: Date;
};

export function leafCertificate(bundle: string): X509Certificate | undefined {
    const pem = CERTIFICATE.exec(bundle);
    if (!pem) return undefined;

    try {
        return new X509Certificate(pem[0]);
    } catch {
        return undefined;
    }
}

export function renewalReason(bundle: string | undefined, opts: RenewalOptions): string | undefined {
    if (!bundle) return 'no certificate stored';

    const cert = leafCertificate(bundle);
    if (!cert) return 'stored certificate is unreadable';

    if (!cert.checkHost(opts.domain)) return `stored certificate is not valid for ${opts.domain}`;

    const staging = cert.issuer.includes('STAGING');
    if (staging && opts.production) return 'stored certificate is from staging, production requested';
    if (!staging && !opts.production) return 'stored certificate is from production, staging requested';

    const now = opts.now ?? new Date();
    const remainingDays = (cert.validToDate.getTime() - now.getTime()) / 86400000;
    if (remainingDays < opts.renewDays) return `stored certificate expires in ${Math.floor(remainingDays)} days`;

    return undefined;
}

export type Deployment = {
    status?: string;
    createdAt?: Date;
};

export function rolloutPending(deployments: Deployment[] | undefined, storedAt: Date): boolean {
    const primary = deployments?.find((deployment) => deployment.status === 'PRIMARY');
    if (!primary?.createdAt) return true;

    return primary.createdAt.getTime() < storedAt.getTime();
}

export function bundle(privateKey: string, fullchain: string): string {
    return `${privateKey.trim()}\n${fullchain.trim()}\n`;
}

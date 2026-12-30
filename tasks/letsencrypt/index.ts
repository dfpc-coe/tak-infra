import { Client, crypto as acmeCrypto, directory } from 'acme-client';
import { DescribeServicesCommand, ECSClient, UpdateServiceCommand } from '@aws-sdk/client-ecs';
import { ChangeResourceRecordSetsCommand, Route53Client, waitUntilResourceRecordSetsChanged } from '@aws-sdk/client-route-53';
import { GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import type { CloudFormationCustomResourceEvent, Context } from 'aws-lambda';
import { bundle, renewalReason, rolloutPending } from './lib.js';

const RENEW_DAYS = 30;
const SERVICE_MISSING = ['ClusterNotFoundException', 'ServiceNotFoundException', 'ServiceNotActiveException'];

type Event = Partial<CloudFormationCustomResourceEvent> & {
    force?: boolean;
};

type Result = {
    domain: string;
    renewed: boolean;
    reason?: string;
    deployed?: boolean;
};

const route53 = new Route53Client({});
const secrets = new SecretsManagerClient({});
const ecs = new ECSClient({});

export async function handler(event: Event = {}, context?: Context): Promise<Result | void> {
    if (!event.RequestType || !event.ResponseURL) return await renew(event.force);

    let reason = 'ok';

    if (event.RequestType !== 'Delete') {
        const remaining = context ? context.getRemainingTimeInMillis() - 15000 : 600000;

        try {
            const result = await Promise.race([
                renew(),
                new Promise<never>((_resolve, reject) => {
                    setTimeout(() => reject(new Error('Timed out before the certificate was issued')), remaining).unref();
                })
            ]);

            reason = JSON.stringify(result);
        } catch (err) {
            console.error('not ok - LetsEncrypt - Initial issuance failed, the schedule will retry', err);
            reason = err instanceof Error ? err.message : String(err);
        }
    }

    await fetch(event.ResponseURL, {
        method: 'PUT',
        headers: { 'content-type': '' },
        body: JSON.stringify({
            Status: 'SUCCESS',
            Reason: reason.slice(0, 1024),
            PhysicalResourceId: ('PhysicalResourceId' in event && event.PhysicalResourceId) || event.LogicalResourceId,
            StackId: event.StackId,
            RequestId: event.RequestId,
            LogicalResourceId: event.LogicalResourceId
        })
    });
}

async function renew(force = false): Promise<Result> {
    const domain = env('HostedDomain');
    const production = process.env.LetsencryptProdCert === 'true';

    const stored = await getSecret(env('CertSecret'));

    const reason = force
        ? 'forced'
        : renewalReason(stored?.value, { domain, production, renewDays: RENEW_DAYS });

    if (!reason) {
        console.log(`ok - LetsEncrypt - Certificate for ${domain} is current`);
        return { domain, renewed: false, deployed: stored ? await deploy(stored.createdAt) : false };
    }

    console.log(`ok - LetsEncrypt - Requesting ${production ? 'production' : 'staging'} certificate for ${domain}: ${reason}`);

    const client = new Client({
        directoryUrl: production ? directory.letsencrypt.production : directory.letsencrypt.staging,
        accountKey: await accountKey()
    });

    const [privateKey, csr] = await acmeCrypto.createCsr({ commonName: domain });

    const fullchain = await client.auto({
        csr,
        email: env('HostedEmail'),
        termsOfServiceAgreed: true,
        challengePriority: ['dns-01'],
        skipChallengeVerification: true,
        challengeCreateFn: async (authz, _challenge, keyAuthorization) => {
            await challengeRecord('UPSERT', authz.identifier.value, keyAuthorization);
        },
        challengeRemoveFn: async (authz, _challenge, keyAuthorization) => {
            await challengeRecord('DELETE', authz.identifier.value, keyAuthorization);
        }
    });

    await secrets.send(new PutSecretValueCommand({
        SecretId: env('CertSecret'),
        SecretString: bundle(privateKey.toString(), fullchain)
    }));

    console.log(`ok - LetsEncrypt - Stored certificate for ${domain}`);

    return { domain, renewed: true, reason, deployed: await deploy(new Date()) };
}

async function accountKey(): Promise<string> {
    const existing = await getSecret(env('AccountSecret'));
    if (existing) return existing.value;

    const key = (await acmeCrypto.createPrivateKey()).toString();

    await secrets.send(new PutSecretValueCommand({
        SecretId: env('AccountSecret'),
        SecretString: key
    }));

    return key;
}

async function challengeRecord(action: 'UPSERT' | 'DELETE', name: string, value: string): Promise<void> {
    const change = await route53.send(new ChangeResourceRecordSetsCommand({
        HostedZoneId: env('HostedZoneId'),
        ChangeBatch: {
            Changes: [{
                Action: action,
                ResourceRecordSet: {
                    Name: `_acme-challenge.${name}`,
                    Type: 'TXT',
                    TTL: 60,
                    ResourceRecords: [{ Value: `"${value}"` }]
                }
            }]
        }
    }));

    if (action === 'UPSERT') {
        await waitUntilResourceRecordSetsChanged({ client: route53, maxWaitTime: 300 }, { Id: change.ChangeInfo?.Id });
    }
}

async function deploy(storedAt: Date): Promise<boolean> {
    const cluster = env('ECS_Cluster_Name');
    const service = env('ECS_Service_Name');

    try {
        const res = await ecs.send(new DescribeServicesCommand({ cluster, services: [service] }));
        const active = res.services?.find((candidate) => candidate.status === 'ACTIVE');

        if (!active) {
            console.log('ok - LetsEncrypt - No ECS service to roll out');
            return false;
        }

        if (!rolloutPending(active.deployments, storedAt)) return false;

        await ecs.send(new UpdateServiceCommand({ cluster, service, forceNewDeployment: true }));

        console.log('ok - LetsEncrypt - Rolling out a new ECS task');
        return true;
    } catch (err) {
        if (err instanceof Error && SERVICE_MISSING.includes(err.name)) {
            console.log('ok - LetsEncrypt - No ECS service to roll out');
            return false;
        }

        throw err;
    }
}

async function getSecret(id: string): Promise<{ value: string; createdAt: Date } | undefined> {
    try {
        const res = await secrets.send(new GetSecretValueCommand({ SecretId: id }));
        if (!res.SecretString) return undefined;

        return { value: res.SecretString, createdAt: res.CreatedDate ?? new Date() };
    } catch (err) {
        if (err instanceof Error && err.name === 'ResourceNotFoundException') return undefined;
        throw err;
    }
}

function env(name: string): string {
    const value = process.env[name];
    if (!value) throw new Error(`${name} Env Var must be set`);
    return value;
}

import fs from 'node:fs/promises';
import CP from 'child_process';

/**
 * Build and push the TAK Server container to AWS ECR
 *
 * Environment may be a comma separated list of environments in the same
 * AWS account - the image is built once and pushed to each of them
 */

process.env.GITSHA = sha();

process.env.Environment = process.env.Environment || 'prod';

for (const env of [
    'GITSHA',
    'AWS_REGION',
    'AWS_ACCOUNT_ID',
    'Environment',
]) {
    if (!process.env[env]) {
        console.error(`${env} Env Var must be set`);
        process.exit();
    }
}

const environments = process.env.Environment.split(',')
    .map((environment) => environment.trim())
    .filter(Boolean);

const releases = new Set(environments.map((environment) => environment.includes('staging') ? 'staging' : 'prod'));
if (!process.env.TAK_RELEASE && releases.size !== 1) {
    console.error('Environment must not mix staging and prod environments');
    process.exit(1);
}

process.env.TAK_RELEASE = process.env.TAK_RELEASE || [...releases][0];

await login();
console.error(`ok - building containers (${process.env.TAK_RELEASE} TAK Server release)`);
await tak();
await letsencrypt();
await logs();

function login() {
    console.error('ok - logging in')

    return new Promise((resolve, reject) => {
        const $ = CP.exec(`
            aws ecr get-login-password \
                --region $\{AWS_REGION\} \
            | docker login \
                --username AWS \
                --password-stdin "$\{AWS_ACCOUNT_ID\}.dkr.ecr.$\{AWS_REGION\}.amazonaws.com"

        `, (err) => {
            if (err) return reject(err);
            return resolve();
        });

        $.stdout.pipe(process.stdout);
        $.stderr.pipe(process.stderr);
    });

}

function tak() {
    const images = environments
        .map((environment) => `$\{AWS_ACCOUNT_ID\}.dkr.ecr.$\{AWS_REGION\}.amazonaws.com/tak-vpc-${environment}-takserver:$\{GITSHA\}`);

    return new Promise((resolve, reject) => {
        const $ = CP.exec([
            'docker build . --platform linux/arm64 --build-arg TAK_RELEASE=$\{TAK_RELEASE\} -t takserver',
            ...images.map((image) => `docker tag takserver:latest "${image}" && docker push "${image}"`)
        ].join(' && '), (err) => {
            if (err) return reject(err);
            return resolve();
        });

        $.stdout.pipe(process.stdout);
        $.stderr.pipe(process.stderr);
    });
}

function letsencrypt() {
    const images = environments
        .map((environment) => `$\{AWS_ACCOUNT_ID\}.dkr.ecr.$\{AWS_REGION\}.amazonaws.com/tak-vpc-${environment}-takserver:letsencrypt-$\{GITSHA\}`);

    return new Promise((resolve, reject) => {
        const $ = CP.exec([
            'docker build ./tasks/letsencrypt --platform linux/arm64 --provenance=false -t takserver-letsencrypt',
            ...images.map((image) => `docker tag takserver-letsencrypt:latest "${image}" && docker push "${image}"`)
        ].join(' && '), (err) => {
            if (err) return reject(err);
            return resolve();
        });

        $.stdout.pipe(process.stdout);
        $.stderr.pipe(process.stderr);
    });
}

function logs() {
    const images = environments
        .map((environment) => `$\{AWS_ACCOUNT_ID\}.dkr.ecr.$\{AWS_REGION\}.amazonaws.com/tak-vpc-${environment}-takserver:logs-$\{GITSHA\}`);

    return new Promise((resolve, reject) => {
        const $ = CP.exec([
            'docker build ./tasks/fluent-bit --platform linux/arm64 --provenance=false -t takserver-logs',
            ...images.map((image) => `docker tag takserver-logs:latest "${image}" && docker push "${image}"`)
        ].join(' && '), (err) => {
            if (err) return reject(err);
            return resolve();
        });

        $.stdout.pipe(process.stdout);
        $.stderr.pipe(process.stderr);
    });
}

function sha() {
    const git = CP.spawnSync('git', [
        '--git-dir', new URL('../.git', import.meta.url).pathname,
        'rev-parse', 'HEAD'
    ]);

    if (!git.stdout) throw Error('Is this a git repo? Could not determine GitSha');
    return String(git.stdout).replace(/\n/g, '');

}

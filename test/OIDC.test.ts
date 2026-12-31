import { build } from '../CoreConfig.js';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import * as fsp from 'node:fs/promises';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPairSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as xmljs from '@tak-ps/xml-js';
import assert from 'node:assert';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const RSA_PUBLIC = rsa.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

async function idp(t: TestContext) {
    const state = { up: true, slug: 'tak-server' };

    const server = http.createServer((req, res) => {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

        if (!state.up) {
            res.writeHead(503).end();
        } else if (req.url === '/jwks') {
            res.end(JSON.stringify({
                keys: [
                    { ...ec.publicKey.export({ format: 'jwk' }), use: 'sig', alg: 'ES256' },
                    { ...rsa.publicKey.export({ format: 'jwk' }), use: 'sig', alg: 'RS256' }
                ]
            }));
        } else {
            res.end(JSON.stringify({
                issuer: `${base}/${state.slug}/`,
                authorization_endpoint: `${base}/authorize/`,
                token_endpoint: `${base}/token/`,
                jwks_uri: `${base}/jwks`
            }));
        }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());

    return { state, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function workspace(t: TestContext) {
    const takdir = await fsp.mkdtemp(join(tmpdir(), 'tak-'));
    t.after(() => fsp.rm(takdir, { recursive: true, force: true }));

    const configPath = join(takdir, 'config-persist', 'CoreConfig.xml');
    await fsp.mkdir(join(takdir, 'config-persist'));
    await fsp.copyFile('./CoreConfig.base.xml', configPath);
    await fsp.writeFile(join(takdir, 'AmazonRootCA1.p12'), 'fake-p12');

    return {
        configPath,
        async oauth() {
            const config = xmljs.xml2js(await fsp.readFile(configPath, 'utf-8'), { compact: true }) as any;
            return config.Configuration.auth.oauth;
        },
        async run(discoveryUrl?: string, clientSecret = 'secret') {
            await build({
                takdir,
                tmpdir: takdir,
                version: '1.0.0',
                domain: 'ops.example.org',
                postgres: { username: 'postgres', password: 'postgres', url: 'postgresql://example.org:5432/db' },
                ldap: { dn: 'dc=example,dc=org', secureUrl: 'ldaps://ldap.example.org', serviceUser: 'cn=svc', serviceUserPassword: 'pw' },
                oidc: discoveryUrl ? { discoveryUrl, clientId: 'tak-server', clientSecret } : undefined,
                skipKeystoreValidation: true
            });
        }
    };
}

test('OIDC is configured from the discovery document', async (t) => {
    const { base } = await idp(t);
    const ws = await workspace(t);
    await ws.run(base);

    const oauth = await ws.oauth();
    assert.deepStrictEqual(oauth._attributes, {
        adminTokenClaimName: 'tak_role',
        adminTokenClaimValue: 'admin',
        oauthUseGroupCache: 'true',
        usernameClaim: 'preferred_username',
        groupsClaim: 'use_ldap'
    });
    assert.deepStrictEqual(oauth.authServer, {
        _attributes: {
            name: 'Authentik',
            clientId: 'tak-server',
            secret: 'secret',
            redirectUri: 'https://ops.example.org/login/redirect',
            issuer: `${base}/tak-server/`,
            authEndpoint: `${base}/authorize/`,
            tokenEndpoint: `${base}/token/`,
            scope: 'openid profile email offline_access'
        },
        key: { _text: RSA_PUBLIC }
    });
});

test('OIDC keeps the last known metadata when the IdP is unreachable', async (t) => {
    const { base, state } = await idp(t);
    const ws = await workspace(t);
    await ws.run(base);

    state.up = false;
    await ws.run(base, 'rotated');

    const { authServer } = await ws.oauth();
    assert.strictEqual(authServer._attributes.secret, 'rotated');
    assert.strictEqual(authServer._attributes.tokenEndpoint, `${base}/token/`);
    assert.strictEqual(authServer.key._text, RSA_PUBLIC);
});

test('OIDC is skipped when the IdP has never been reachable', async (t) => {
    const { base, state } = await idp(t);
    state.up = false;

    const ws = await workspace(t);
    await ws.run(base);

    assert.deepStrictEqual(await ws.oauth(), { _attributes: { oauthUseGroupCache: 'true' } });
});

test('OIDC preserves operator settings and is removed when disabled', async (t) => {
    const { base } = await idp(t);
    const ws = await workspace(t);

    const xml = await fsp.readFile(ws.configPath, 'utf-8');
    await fsp.writeFile(ws.configPath, xml.replace('<oauth oauthUseGroupCache="true"/>', `
        <oauth oauthUseGroupCache="false" groupsClaim="groups">
            <authServer name="Other" issuer="other.pem" clientId="a" secret="b" redirectUri="c" authEndpoint="d" tokenEndpoint="e"/>
            <openIdDiscoveryConfiguration name="Disco" clientId="a" secret="b" redirectUri="c" configurationUri="d"/>
        </oauth>`));

    await ws.run(base);
    await ws.run(base);

    let oauth = await ws.oauth();
    assert.strictEqual(oauth._attributes.oauthUseGroupCache, 'false');
    assert.strictEqual(oauth._attributes.groupsClaim, 'groups');
    assert.deepStrictEqual(oauth.authServer.map((s: any) => s._attributes.name), ['Authentik', 'Other']);
    assert.deepStrictEqual(Object.keys(oauth), ['_attributes', 'authServer', 'openIdDiscoveryConfiguration']);
    assert.strictEqual(oauth._attributes.adminTokenClaimName, 'tak_role');
    assert.strictEqual(oauth._attributes.adminTokenClaimValue, 'admin');

    await ws.run();

    oauth = await ws.oauth();
    assert.strictEqual(oauth.authServer._attributes.name, 'Other');
    assert.strictEqual(oauth.openIdDiscoveryConfiguration._attributes.name, 'Disco');
    assert.strictEqual(oauth._attributes.adminTokenClaimName, undefined);
    assert.strictEqual(oauth._attributes.adminTokenClaimValue, undefined);
});

import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { Value } from '@sinclair/typebox/value';
import type { Static } from '@sinclair/typebox';
import CoreConfigType from './src/CoreConfigType.js';
import { createPublicKey, randomUUID } from 'node:crypto';
import type { JsonWebKeyInput } from 'node:crypto';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as xmljs from '@tak-ps/xml-js';

type BuildOptions = {
    takdir: string,
    tmpdir: string,
    version: string,
    domain: string,
    bucket?: string,
    stackName?: string,
    awsRegion?: string,
    configDir?: string,
    initialCoreConfigXml?: string,
    organization?: string,
    organizationalUnit?: string,
    skipKeystoreValidation?: boolean,
    postgres: {
        username: string,
        password: string,
        url: string
    },
    ldap: {
        dn: string,
        secureUrl: string,
        serviceUser: string,
        serviceUserPassword: string
    },
    oidc?: {
        discoveryUrl: string,
        clientId: string,
        clientSecret: string
    }
};

type OIDCMetadata = {
    issuer: string,
    authEndpoint: string,
    tokenEndpoint: string,
    keys: string[]
};

const OIDC_SERVER_NAME = 'Authentik';
const OIDC_ADMIN_CLAIM = 'tak_role';
const OIDC_ADMIN_VALUE = 'admin';

const INITIAL_CORE_CONFIG_SENTINEL = '__TAK_INFRA_INITIAL_CORECONFIG_NOT_SET__';

type XmlObject = {
    _attributes?: Record<string, unknown>,
    [key: string]: unknown
};

if (import.meta.url === `file://${process.argv[1]}`) {
    for (const env of [
        'HostedDomain',
        'PostgresUsername',
        'PostgresPassword',
        'PostgresURL',
        'TAK_VERSION',
        'LDAP_DN',
        'LDAP_SECURE_URL',
        'LDAP_SERVICE_USER',
        'LDAP_SERVICE_USER_PASSWORD',
    ]) {
        if (!process.env[env]) {
            console.error(`${env} Environment Variable not set`);
            process.exit(1);
        }
    }

    await build({
        version: process.env.TAK_VERSION!,
        tmpdir: '/tmp',
        takdir: '/opt/tak',
        domain: process.env.HostedDomain!,
        stackName: process.env.StackName,
        awsRegion: process.env.AWS_REGION,
        configDir: process.env.CoreConfigDirectory,
        initialCoreConfigXml: process.env.InitialCoreConfigXml,
        organization: process.env.ORGANIZATION,
        organizationalUnit: process.env.ORGANIZATIONAL_UNIT,
        postgres: {
            username: process.env.PostgresUsername!,
            password: process.env.PostgresPassword!,
            url: process.env.PostgresURL!
        },
        ldap: {
            dn: process.env.LDAP_DN!,
            secureUrl: process.env.LDAP_SECURE_URL!,
            serviceUser: process.env.LDAP_SERVICE_USER!,
            serviceUserPassword: process.env.LDAP_SERVICE_USER_PASSWORD!
        },
        oidc: process.env.OIDC_DISCOVERY_URL && process.env.OIDC_CLIENT_ID && process.env.OIDC_CLIENT_SECRET ? {
            discoveryUrl: process.env.OIDC_DISCOVERY_URL,
            clientId: process.env.OIDC_CLIENT_ID,
            clientSecret: process.env.OIDC_CLIENT_SECRET
        } : undefined
    });
}

export async function build(
    opts: BuildOptions
) {
    opts.takdir = stripTrailingSlash(opts.takdir);
    opts.tmpdir = stripTrailingSlash(opts.tmpdir);

    const shouldValidateKeystores = !opts.skipKeystoreValidation;
    const canonicalConfigDir = stripTrailingSlash(opts.configDir ?? `${opts.takdir}/config-persist`);
    const canonicalCoreConfigPath = `${canonicalConfigDir}/CoreConfig.xml`;
    const runtimeCoreConfigPath = `${opts.takdir}/CoreConfig.xml`;

    await ensureAmazonRootStore(opts, shouldValidateKeystores);

    await Promise.all([
        fsp.mkdir(`${opts.takdir}/certs/files/${opts.domain}`, {
            recursive: true
        }),
        fsp.mkdir(`${opts.takdir}/certs/amazon-certs`, {
            recursive: true
        }),
        fsp.mkdir(canonicalConfigDir, {
            recursive: true
        })
    ]);

    await fsp.copyFile(`${opts.tmpdir}/AmazonRootCA1.p12`, `${opts.takdir}/certs/amazon-certs/aws-root-ca.p12`);
    await fsp.rm(`${opts.takdir}/certs/amazon-certs/aws-root-ca.jks`, { force: true });
    await ensureCanonicalCoreConfig(runtimeCoreConfigPath, canonicalCoreConfigPath, opts.initialCoreConfigXml);

    console.log('ok - TAK Server - Loading canonical CoreConfig.xml from EFS');

    const coreConfig = readCoreConfig(canonicalCoreConfigPath);

    warnOnUnexpectedShape(coreConfig);
    applyDeployConfiguration(coreConfig, opts);
    await applyOIDCConfiguration(coreConfig, opts);

    if (shouldValidateKeystores) {
        validateConfiguredKeystores(coreConfig, opts.takdir);
    }

    await fsp.writeFile(canonicalCoreConfigPath, serializeCoreConfig(coreConfig));
    await ensureRuntimeCoreConfigLink(runtimeCoreConfigPath, canonicalCoreConfigPath);

    console.log('ok - TAK Server - CoreConfig.xml synced to canonical EFS storage');
}

async function ensureAmazonRootStore(opts: BuildOptions, shouldValidateKeystores: boolean) {
    const amazonRootStorePath = `${opts.tmpdir}/AmazonRootCA1.p12`;

    if (await pathExists(amazonRootStorePath)) {
        return;
    }

    if (!shouldValidateKeystores) {
        await fsp.writeFile(amazonRootStorePath, '');
        return;
    }

    // Get AWS Root CA as the LDAP Stack is behind an NLB with an AWS Cert.
    const amazonRootPem = fileURLToPath(new URL('./AmazonRootCA1.pem', import.meta.url));

    execSync(`yes | keytool -import -file ${amazonRootPem} -alias AWS -deststoretype PKCS12 -deststorepass INTENTIONALLY_NOT_SENSITIVE -keystore ${amazonRootStorePath}`, {
        stdio: 'inherit'
    });
}

async function ensureCanonicalCoreConfig(
    runtimeCoreConfigPath: string,
    canonicalCoreConfigPath: string,
    initialCoreConfigXml?: string
) {
    const runtimeConfigEntry = await lstatIfExists(runtimeCoreConfigPath);

    if (!(await pathExists(canonicalCoreConfigPath))) {
        if (runtimeConfigEntry && runtimeConfigEntry.isFile()) {
            console.log('ok - TAK Server - Migrating existing local CoreConfig.xml to canonical EFS storage');
            await fsp.copyFile(runtimeCoreConfigPath, canonicalCoreConfigPath);
        } else if (hasInitialCoreConfigSeed(initialCoreConfigXml)) {
            console.log('ok - TAK Server - Seeding canonical CoreConfig.xml from initial CoreConfig secret');
            await fsp.writeFile(canonicalCoreConfigPath, initialCoreConfigXml);
        } else {
            console.log('ok - TAK Server - Canonical CoreConfig.xml not found - Generating from base');
            await fsp.copyFile(new URL('./CoreConfig.base.xml', import.meta.url), canonicalCoreConfigPath);
        }
    }

    await ensureRuntimeCoreConfigLink(runtimeCoreConfigPath, canonicalCoreConfigPath);
}

function hasInitialCoreConfigSeed(value?: string): value is string {
    return Boolean(value && value.trim() !== INITIAL_CORE_CONFIG_SENTINEL);
}

async function ensureRuntimeCoreConfigLink(runtimeCoreConfigPath: string, canonicalCoreConfigPath: string) {
    const runtimeConfigEntry = await lstatIfExists(runtimeCoreConfigPath);

    if (runtimeConfigEntry?.isSymbolicLink()) {
        const existingLink = await fsp.readlink(runtimeCoreConfigPath);

        if (existingLink === canonicalCoreConfigPath) {
            return;
        }
    }

    if (runtimeConfigEntry) {
        await fsp.rm(runtimeCoreConfigPath, {
            force: true
        });
    }

    await fsp.symlink(canonicalCoreConfigPath, runtimeCoreConfigPath);
}

function warnOnUnexpectedShape(coreConfig: Static<typeof CoreConfigType>) {
    const candidate = structuredClone(coreConfig);
    Value.Convert(CoreConfigType, candidate);

    const error = Value.Errors(CoreConfigType, candidate).First();

    if (error) {
        console.warn(`warn - TAK Server - CoreConfig.xml differs from the expected shape at ${error.path}: ${error.message}`);
    }
}

// Managed attributes are always overwritten from the deploy environment.
// Default attributes are only written when the operator has not set them.
function setAttributes(
    target: XmlObject,
    managed: Record<string, unknown>,
    defaults: Record<string, unknown> = {}
) {
    const attributes = ensureAttributes(target);

    Object.assign(attributes, managed);

    for (const [key, value] of Object.entries(defaults)) {
        attributes[key] ??= value;
    }

    return attributes;
}

function applyDeployConfiguration(coreConfig: Static<typeof CoreConfigType>, opts: BuildOptions) {
    const configuration = (coreConfig as XmlObject).Configuration as XmlObject;

    configuration.network ??= {};
    const network = configuration.network as XmlObject;
    const networkAttributes = setAttributes(network, {
        version: opts.version,
        cloudwatchEnable: true,
        cloudwatchName: opts.stackName
    });

    if (!networkAttributes.serverId || networkAttributes.serverId === 'REPLACE_ME') {
        networkAttributes.serverId = randomUUID();
    }

    const letsEncryptKeystore = `${opts.takdir}/certs/files/${opts.domain}/letsencrypt.p12`;
    const connectorDefaults = {
        enableNonAdminUI: false,
        enableAdminUI: true,
        enableWebtak: true
    };

    setAttributes(upsertNamedConnector(configuration, 'https'), {
        port: 8443,
        _name: 'https',
        keystore: 'PKCS12',
        keystoreFile: letsEncryptKeystore,
        keystorePass: 'atakatak'
    }, connectorDefaults);

    setAttributes(upsertNamedConnector(configuration, 'cert_https'), {
        port: 8446,
        clientAuth: 'false',
        _name: 'cert_https',
        keystore: 'PKCS12',
        keystoreFile: letsEncryptKeystore,
        keystorePass: 'atakatak'
    }, connectorDefaults);

    configuration.auth ??= {};
    const auth = configuration.auth as XmlObject;
    setAttributes(auth, {
        x509requireCertInDb: true
    });
    auth.ldap ??= {};
    setAttributes(auth.ldap as XmlObject, {
        url: opts.ldap.secureUrl,
        userstring: `cn={username},ou=users,${opts.ldap.dn}`,
        groupprefix: 'cn=tak_',
        groupNameExtractorRegex: 'cn=tak_(.*?)(?:,|$)',
        style: 'DS',
        ldapSecurityType: 'simple',
        serviceAccountDN: opts.ldap.serviceUser,
        serviceAccountCredential: opts.ldap.serviceUserPassword,
        groupObjectClass: 'group',
        userObjectClass: 'user',
        groupBaseRDN: `ou=groups,${opts.ldap.dn}`,
        userBaseRDN: `ou=users,${opts.ldap.dn}`,
        ldapsTruststore: 'PKCS12',
        ldapsTruststoreFile: `${opts.takdir}/certs/amazon-certs/aws-root-ca.p12`,
        ldapsTruststorePass: 'INTENTIONALLY_NOT_SENSITIVE',
        roleAttribute: 'memberOf'
    }, {
        updateinterval: 60,
        enableConnectionPool: true
    });

    configuration.repository ??= {};
    const repository = configuration.repository as XmlObject;
    repository.connection ??= {};
    setAttributes(repository.connection as XmlObject, {
        url: `jdbc:${opts.postgres.url}`,
        username: opts.postgres.username,
        password: opts.postgres.password
    });

    configuration.certificateSigning ??= {};
    const certificateSigning = configuration.certificateSigning as XmlObject;
    setAttributes(certificateSigning, { CA: 'TAKServer' });
    certificateSigning.certificateConfig ??= {};
    const certificateConfig = certificateSigning.certificateConfig as XmlObject;
    certificateConfig.nameEntries ??= {};
    const nameEntriesContainer = certificateConfig.nameEntries as XmlObject;

    const nameEntries = ensureArray(nameEntriesContainer.nameEntry as XmlObject | XmlObject[] | undefined);
    upsertCertificateNameEntry(nameEntries, 'O', opts.organization ?? '');
    upsertCertificateNameEntry(nameEntries, 'OU', opts.organizationalUnit ?? '');
    nameEntriesContainer.nameEntry = nameEntries;

    certificateSigning.TAKServerCAConfig ??= {};
    setAttributes(certificateSigning.TAKServerCAConfig as XmlObject, {
        keystore: 'JKS',
        keystoreFile: `${opts.takdir}/certs/files/intermediate-ca-signing.jks`,
        keystorePass: 'atakatak',
        CAkey: `${opts.takdir}/certs/files/intermediate-ca-signing`,
        CAcertificate: `${opts.takdir}/certs/files/intermediate-ca-signing`
    }, {
        validityDays: '365',
        signatureAlg: 'SHA256WithRSA'
    });

    configuration.security ??= {};
    const security = configuration.security as XmlObject;
    security.tls ??= {};
    setAttributes(security.tls as XmlObject, {
        keystore: 'JKS',
        keystoreFile: `${opts.takdir}/certs/files/takserver.jks`,
        keystorePass: 'atakatak',
        truststore: 'JKS',
        truststoreFile: `${opts.takdir}/certs/files/truststore-intermediate-ca.jks`,
        truststorePass: 'atakatak'
    }, {
        context: 'TLSv1.2',
        keymanager: 'SunX509'
    });

    const rootKeystoreFile = `${opts.takdir}/certs/files/truststore-root.jks`;
    const missionTls = ensureArray(security.missionTls as XmlObject | XmlObject[] | undefined)
        .filter((candidate) => candidate?._attributes?.keystoreFile !== rootKeystoreFile);

    if (missionTls.length) {
        security.missionTls = missionTls;
    } else {
        delete security.missionTls;
    }
}

async function applyOIDCConfiguration(coreConfig: Static<typeof CoreConfigType>, opts: BuildOptions) {
    const configuration = (coreConfig as XmlObject).Configuration as XmlObject;
    const auth = configuration.auth as XmlObject;
    auth.oauth ??= {};
    const oauth = auth.oauth as XmlObject;

    const servers = ensureArray(oauth.authServer as XmlObject | XmlObject[] | undefined);
    const others = servers.filter((server) => server._attributes?.name !== OIDC_SERVER_NAME);
    let server = servers.find((server) => server._attributes?.name === OIDC_SERVER_NAME);

    if (!opts.oidc) {
        if (server) {
            console.log('ok - TAK Server - OIDC disabled - Removing sign in configuration');
            setAuthServers(oauth, others);

            const attributes = ensureAttributes(oauth);
            if (attributes.adminTokenClaimName === OIDC_ADMIN_CLAIM) {
                delete attributes.adminTokenClaimName;
                delete attributes.adminTokenClaimValue;
            }
        }

        return;
    }

    let metadata: OIDCMetadata | undefined;

    try {
        metadata = await fetchOIDCMetadata(opts.oidc.discoveryUrl);
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);

        if (!server) {
            console.warn(`warn - TAK Server - OIDC sign in not configured: ${message}`);
            return;
        }

        console.warn(`warn - TAK Server - OIDC metadata not refreshed, keeping existing endpoints & keys: ${message}`);
    }

    server ??= {};
    setAttributes(server, {
        name: OIDC_SERVER_NAME,
        clientId: opts.oidc.clientId,
        secret: opts.oidc.clientSecret,
        redirectUri: `https://${opts.domain}/login/redirect`,
        ...(metadata ? {
            issuer: metadata.issuer,
            authEndpoint: metadata.authEndpoint,
            tokenEndpoint: metadata.tokenEndpoint
        } : {})
    }, {
        scope: 'openid profile email offline_access'
    });

    if (metadata) {
        server.key = metadata.keys.map((key) => ({ _text: key }));
    }

    // groupsClaim names a claim that is never issued so that TAK Server resolves groups through LDAP
    setAttributes(oauth, {
        adminTokenClaimName: OIDC_ADMIN_CLAIM,
        adminTokenClaimValue: OIDC_ADMIN_VALUE
    }, {
        oauthUseGroupCache: true,
        usernameClaim: 'preferred_username',
        groupsClaim: 'use_ldap'
    });

    // TAK Server web sign in only uses the first entry
    setAuthServers(oauth, [server, ...others]);

    console.log('ok - TAK Server - OIDC sign in configured');
}

function setAuthServers(oauth: XmlObject, servers: XmlObject[]) {
    const discovery = oauth.openIdDiscoveryConfiguration;

    delete oauth.authServer;
    delete oauth.openIdDiscoveryConfiguration;

    // The XSD requires authServer before openIdDiscoveryConfiguration
    if (servers.length) oauth.authServer = servers;
    if (discovery) oauth.openIdDiscoveryConfiguration = discovery;
}

async function fetchOIDCMetadata(discoveryUrl: string): Promise<OIDCMetadata> {
    const discovery = await fetchJSON(discoveryUrl);

    for (const key of ['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
        if (typeof discovery[key] !== 'string') {
            throw new Error(`${discoveryUrl} is missing ${key}`);
        }
    }

    const jwksUri = discovery.jwks_uri as string;
    const jwks = await fetchJSON(jwksUri);

    // TAK Server only verifies RS256 signatures
    const keys = (Array.isArray(jwks.keys) ? jwks.keys as JsonWebKeyInput['key'][] : [])
        .filter((key) => key.kty === 'RSA' && key.use !== 'enc' && (!key.alg || key.alg === 'RS256'))
        .map((key) => createPublicKey({ key, format: 'jwk' }).export({ type: 'spki', format: 'der' }).toString('base64'));

    if (!keys.length) {
        throw new Error(`${jwksUri} has no RS256 signing keys`);
    }

    return {
        issuer: discovery.issuer as string,
        authEndpoint: discovery.authorization_endpoint as string,
        tokenEndpoint: discovery.token_endpoint as string,
        keys
    };
}

async function fetchJSON(url: string): Promise<Record<string, unknown>> {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });

    if (!res.ok) {
        throw new Error(`${url} returned ${res.status}`);
    }

    return await res.json() as Record<string, unknown>;
}

function validateConfiguredKeystores(coreConfig: Static<typeof CoreConfigType>, takdir: string) {
    const configuration = (coreConfig as XmlObject).Configuration as XmlObject;
    const network = configuration.network as XmlObject;
    const connectors = ensureArray(network.connector as XmlObject | XmlObject[] | undefined);

    if (connectors.length === 0) {
        console.warn('No Network Connectors Found');
    }

    const validateStores = (element: XmlObject | undefined) => {
        const attributes = element?._attributes;
        if (!attributes) return;

        for (const [fileKey, passKey] of [
            ['keystoreFile', 'keystorePass'],
            ['truststoreFile', 'truststorePass'],
            ['ldapsTruststoreFile', 'ldapsTruststorePass']
        ]) {
            if (attributes[fileKey]) {
                validateKeystore(takdir, attributes[fileKey] as string, attributes[passKey] as string | undefined);
            }
        }

        if (attributes.crlFile) {
            validateFile(takdir, attributes.crlFile as string);
        }

        for (const crl of ensureArray(element.crl as XmlObject | XmlObject[] | undefined)) {
            if (crl._attributes?.crlFile) {
                validateFile(takdir, crl._attributes.crlFile as string);
            }
        }
    };

    for (const connector of connectors) {
        validateStores(connector);
    }

    const certificateSigning = configuration.certificateSigning as XmlObject | undefined;
    validateStores(certificateSigning?.TAKServerCAConfig as XmlObject | undefined);

    const auth = configuration.auth as XmlObject | undefined;
    validateStores(auth?.ldap as XmlObject | undefined);

    const oauth = auth?.oauth as XmlObject | undefined;
    for (const server of [
        ...ensureArray(oauth?.authServer as XmlObject | XmlObject[] | undefined),
        ...ensureArray(oauth?.openIdDiscoveryConfiguration as XmlObject | XmlObject[] | undefined)
    ]) {
        validateStores(server);
    }

    const security = configuration.security as XmlObject | undefined;
    validateStores(security?.tls as XmlObject | undefined);

    for (const missionTls of ensureArray(security?.missionTls as XmlObject | XmlObject[] | undefined)) {
        validateStores(missionTls);
    }

    const federation = configuration.federation as XmlObject | undefined;
    const federationServer = federation?.['federation-server'] as XmlObject | undefined;
    validateStores(federationServer?.tls as XmlObject | undefined);
}

function upsertNamedConnector(configuration: XmlObject, connectorName: string) {
    const network = configuration.network as XmlObject;
    const connectors = ensureArray(network.connector as XmlObject | XmlObject[] | undefined);
    let connector = connectors.find((candidate) => candidate?._attributes?._name === connectorName);

    if (!connector) {
        connector = { _attributes: { _name: connectorName } };
        connectors.push(connector);
    }

    connector._attributes ??= {};
    network.connector = connectors;

    return connector;
}

function upsertCertificateNameEntry(nameEntries: XmlObject[], name: string, value: string) {
    let entry = nameEntries.find((candidate) => candidate?._attributes?.name === name);

    if (!entry) {
        entry = { _attributes: { name } };
        nameEntries.push(entry);
    }

    ensureAttributes(entry).value = value;
}

function ensureAttributes(target: { _attributes?: Record<string, unknown> }) {
    target._attributes ??= {};
    return target._attributes;
}

function ensureArray<T>(value: T | T[] | undefined): T[] {
    if (!value) {
        return [];
    }

    return Array.isArray(value) ? value : [value];
}

function readCoreConfig(filePath: string) {
    const coreConfig = xmljs.xml2js(fs.readFileSync(filePath, 'utf-8'), {
        compact: true
    }) as XmlObject;

    // The declaration is re-emitted by serializeCoreConfig
    delete coreConfig._declaration;

    return coreConfig as unknown as Static<typeof CoreConfigType>;
}

function serializeCoreConfig(coreConfig: Static<typeof CoreConfigType>) {
    const xml = xmljs.js2xml(coreConfig, {
        spaces: 4,
        compact: true
    });

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${xml}`;
}

function stripTrailingSlash(value: string) {
    return value.endsWith('/') ? value.slice(0, -1) : value;
}

async function pathExists(filePath: string) {
    try {
        await fsp.access(filePath);
        return true;
    } catch {
        return false;
    }
}

async function lstatIfExists(filePath: string) {
    try {
        return await fsp.lstat(filePath);
    } catch (err) {
        if (isNodeError(err) && err.code === 'ENOENT') {
            return null;
        }

        throw err;
    }
}

function validateFile(takdir: string, file: string): string {
    const resolved = path.isAbsolute(file) ? file : path.join(takdir, file);
    fs.accessSync(resolved);
    return resolved;
}

function validateKeystore(takdir: string, file: string, pass?: string) {
    const resolved = validateFile(takdir, file);
    if (pass === undefined) return;

    try {
        execFileSync('keytool', ['-list', '-keystore', resolved, '-storepass:env', 'KEYSTORE_PASS'], {
            env: { ...process.env, KEYSTORE_PASS: pass },
            stdio: ['ignore', 'pipe', 'pipe'],
            encoding: 'utf8'
        });
    } catch (err) {
        const output = (err as { stdout?: string }).stdout?.trim();
        throw new Error(`Failed to read keystore ${resolved}: ${output || (err instanceof Error ? err.message : String(err))}`, { cause: err });
    }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
    return typeof error === 'object' && error !== null && 'code' in error;
}

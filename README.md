<h1 align=center>TAK Infrastructure</h1>

<p align=center>CloudFormation managed infrastructure for TAK Server</p>

## AWS Deployment

### 1. Pre-Requisites

> [!IMPORTANT]
> The TAK service assumes several pre-requisite dependencies are deployed before
> initial TAK Server deployment.

The following are dependencies which need to be created:

| Name                  | Notes |
| --------------------- | ----- |
| `tak-vpc-<name>`      | VPC & networking to place tasks in - [repo](https://github.com/dfpc-coe/vpc) |
| `tak-vpc-<name>-takserver` | ECR Repository for storing Server Images - created by the VPC stack |

### 2. Install Tooling Dependencies

From the root directory, install the deploy dependencies

```sh
npm install
```

### 3. Building Docker Images & Pushing to ECR

A script to build the TAK Server, Let's Encrypt Lambda and log shipping images and publish them to your ECR is provided and can be run using:

```
npm run build
```

from the root of the project. Ensure that you have created the necessary ECR repositories as described in the
previous step and that you have AWS credentials provided in your current terminal environment as an `aws ecr get-login-password`
call will be issued.

### 4. CloudFormation Stack Deployment
Deployment to AWS is handled via AWS Cloudformation. The templates can be found in the `./cloudformation`
directory. The deployment itself is performed by [Deploy](https://github.com/openaddresses/deploy) which
was installed in the previous step.

The deployed service stores its canonical `CoreConfig.xml` on the shared S3 Files file system. On task startup the
config generator:

1. Creates `CoreConfig.xml` from `CoreConfig.base.xml` if no config exists yet (see the initial secret below).
2. Loads the existing file and overwrites only the deploy-managed values: the `https`/`cert_https` connector
   keystores, the LDAP connection, the Postgres connection, certificate signing paths, TLS keystores and the
   CloudWatch/version attributes on `<network>`.
3. Writes the result back to the file system and symlinks `/opt/tak/CoreConfig.xml` to it.

Everything else in the file is left untouched, so changes made out of band - by the TAK Server admin UI
(federation, inputs, data feeds, etc) or by editing `config/CoreConfig.xml` in the bucket - persist across restarts.
Attributes that the deploy only sets on first creation (for example `validityDays` or `enableNonAdminUI`) can
be tuned by operators without being reset. The startup script still validates the final file against the
TAK Server XSD before launching.

#### CoreConfig schema

`src/CoreConfigType.ts` is generated from the TAK Server `CoreConfig.xsd`, which ships in the release zip as
`tak/CoreConfig.xsd`. After moving to a new TAK Server version, check it and regenerate it when it has drifted:

```sh
npm run schema:check -- path/to/CoreConfig.xsd
npm run schema:generate -- path/to/CoreConfig.xsd
```

`schema:check` lists every difference and exits non-zero when there is one. Do not edit the schema by hand; change
`bin/coreconfig-schema.ts` instead. When the staging and production releases differ, generate from the newer one.

#### OIDC Sign In

`EnableOIDC` (default `true`) signs users in to the web interfaces on ports 443 and 8446 through Authentik. The client
credentials come from the `tak-authentik-<env>/tak-oidc` secret, which the
[auth-infra](https://github.com/dfpc-coe/auth-infra) stack creates and which must exist before the service is deployed.

On every task start the config generator reads the endpoints and signing keys from Authentik and writes them to the
`Authentik` entry in `<auth><oauth>`. If Authentik is unreachable the previous values are kept, or OIDC is skipped if
there are none. Restart the service after rotating the signing key or client secret.

Groups are still resolved through LDAP. Setting `EnableOIDC` to `false` removes the `Authentik` entry, so use another name
for an entry managed by hand. Set `useTakServerLoginPage="true"` on `<oauth>` to keep the TAK Server login page.

#### Watchdog

`start` launches `watchdog.sh` next to TAK Server. The script lives in this repository and is copied into the image
at build time. It can also be installed as a systemd service on a standalone Ubuntu or Rocky TAK Server:

```sh
curl -fsSL https://raw.githubusercontent.com/dfpc-coe/tak-infra/main/watchdog.sh \
    | sudo bash -s -- install --sns-topic-arn <arn>
```

It runs for the life of the task and checks:

| Check          | Interval  | Failure |
| -------------- | --------- | ------- |
| `takserver-*`  | 5 seconds | One of the TAK Server JVMs (config, messaging, api, retention, plugins) is no longer running |
| `api`          | 5 seconds | `GET https://localhost:8446/Marti/api/version` does not answer `200` within 5 seconds, three times in a row |
| `cert`         | 1 hour    | A certificate that TAK Server loads expires in under 7 days, or cannot be read: the connector keystore (Let's Encrypt), the server certificate, the root CA in the truststore, the signing (intermediate) CA, the federation keystore and the stack admin certificate |

When a check starts failing a `firing` notification is published to the SNS topic given by the `WatchdogTopicArn`
service-stack parameter (for example the topic of an SNS stack subscribed by Rootly). The notification repeats
hourly while the check keeps failing and a `resolved` notification is published when it recovers. Process and API
failures are not published during the first 5 minutes after the task starts. If the parameter is blank, failures
are only written to the task log.

Each notification has a short subject (`[<stack>] FIRING: takserver-api is not responding`) and a JSON message
with `check`, `status` (`firing`/`resolved`), `severity` (`critical`/`warning`), `summary`, `description`, the
stack, environment, hosted domain and ECS task ARN. `check`, `status` and `severity` are also set as SNS message
attributes so subscriptions can filter on them.

After each `cert` check the watchdog publishes the days each certificate has left as the `CertificateDaysRemaining`
metric (namespace `TAK/Watchdog`, dimensions `Stack` and `Certificate`). The service stack alarms to the
`<network-stack>-alarms` SNS topic well before the watchdog notifies:

| `Certificate` | Source                                                        | Alarm under |
| ------------- | ------------------------------------------------------------- | ----------- |
| `connector`   | `<connector keystoreFile=...>` (Let's Encrypt)                 | 14 days     |
| `server`      | `<security><tls keystoreFile=...>`                             | 60 days     |
| `admin`       | `<StackName>-admin.pem`                                        | 60 days     |
| `federation`  | `<federation-server><tls keystoreFile=...>`, when configured   | 60 days     |
| `signing-ca`  | `<TAKServerCAConfig keystoreFile=...>` (intermediate CA)       | 180 days    |
| `root-ca`     | Self-signed certificates in `<security><tls truststoreFile=...>` | 365 days  |

On startup the task reissues the `server` and `admin` certificates when they expire within 60 days, so their
alarms mean a restart is due. The server certificate keeps its private key (mission tokens stay valid), is signed
by the CA that signed the previous one and is stored in the `tak-server-cert` secret. The admin certificate gets a
new key and is stored in the `tak-admin-cert` secret; the previous one keeps working until it expires, so anything
that holds a copy has to fetch the new one. Nothing renews the CAs or the federation keystore: those alarms mean
one has to be reissued by hand. The alarms keep
their state while no metric arrives, so a stopped task does not raise them.

Intervals, thresholds and the API URL can be tuned through `WATCHDOG_*` environment variables documented in
`./watchdog.sh --help`. Run `./watchdog.sh --once` inside the task (ECS Exec) to evaluate every check once and
exit non-zero if any fails; add `--notify` to also publish the failures.

#### TAK Server logs

TAK Server writes its logs to files in `/opt/tak/logs`, not to the output of the container. A `logs` container
in the task ([Fluent Bit](https://fluentbit.io/), built from `tasks/fluent-bit`) follows every `takserver-*.log` file
and ships it to the network stack log group, one stream per file and task:

| Stream | Contents |
| ------ | -------- |
| `<StackName>/api/<task>`                   | Output of the `start` script and the watchdog |
| `<StackName>/logs/<task>`                  | Output of Fluent Bit itself |
| `<StackName>/takserver-api/<task>`         | `takserver-api.log` |
| `<StackName>/takserver-api-access/<task>`  | `takserver-api-access.log` |
| `<StackName>/takserver-messaging/<task>`   | `takserver-messaging.log` |
| `<StackName>/takserver-<name>/<task>`      | Any other `takserver-<name>.log` (config, plugins, retention, esapi, ...) |

A stack trace is shipped as one event and each event carries the time TAK Server logged it. The container is
not essential: if it stops, ECS restarts it and it resumes where it left off, and TAK Server keeps running.

TAK Server compresses each log file once a day and keeps the archives for 90 days. As the logs are in CloudWatch,
the task deletes archives (`*.log.gz`) older than 7 days every hour, so a long running task does not fill its
disk. Set `LOG_ARCHIVE_DAYS` in the task environment to keep them for a different number of days.

#### Let's Encrypt

The certificate served on ports 443, 8443 and 8446 is issued by the `<network-stack>-letsencrypt` Lambda, not by
the TAK Server task, so the task needs no route to Let's Encrypt. The function proves control of the hosted
domain with a DNS-01 challenge in the Route 53 hosted zone, stores the private key and certificate chain in the
`<network-stack>/letsencrypt/cert` secret and forces a new deployment of the service. On startup the task
converts that secret into the connector keystore; until a certificate exists it serves the TAK Server
certificate instead.

The function runs when the network stack is created, when `SubdomainPrefix` or `LetsencryptProdCert` change, and
once a day at the `MaintenanceHour` network-stack parameter (UTC, default `9`), and renews when the stored
certificate has under 30 days left. Loading a certificate restarts the TAK Server task, so pick an hour when few
clients are connected. Each daily run also forces a new deployment when the running deployment is older than the
stored certificate, which retries a rollout that failed. `HostedEmail` and `LetsencryptProdCert` are
network-stack parameters. To issue a new certificate and restart the task immediately:

```sh
aws lambda invoke --function-name <network-stack>-letsencrypt \
    --cli-binary-format raw-in-base64-out --payload '{"force":true}' /dev/stdout
```

A failed issuance never fails the stack deploy: the error is written to the function's log group and the
daily run tries again. A failed daily run raises the `<network-stack>-letsencrypt-errors` alarm on the
`<network-stack>-alarms` SNS topic.

#### Persistent files: S3 Files

Persistent TAK Server files (`/opt/tak/certs/files` and the canonical `CoreConfig.xml`)
live on an [Amazon S3 Files](https://aws.amazon.com/s3/features/files/) file system created by the network
stack and backed by the `<network-stack>-files-<account>-<region>` bucket. The service mounts it through two
access points, which map to the `certs/` and `config/` prefixes in that bucket.

S3 Files keeps the bucket and the file system in sync in both directions, so operators can read or replace
`config/CoreConfig.xml` directly in S3 without mounting anything. Writes from the running server are exported to
S3 after 60 seconds of write inactivity; if the same object changes in S3 before that export lands, the S3 copy
wins and the server's version is moved to the file system's lost+found directory. Stop the service (or accept
that the S3 version wins) before editing `CoreConfig.xml` in the bucket.

Existing deployments that still run on the previous EFS file system: copy `CoreConfig.xml` into the new
bucket under `config/` before updating the service stack (certificates are restored from Secrets Manager on
startup, and Let's Encrypt certificates are re-requested). Update the network stack first, then the service
stack. The old EFS file system is retained in AWS for manual cleanup.

If operators would rather not place `config/CoreConfig.xml` in the bucket before first service startup, seed the network-stack secret
`<network-stack>/coreconfig/initial` with the desired `CoreConfig.xml`. The ECS service injects that secret as
`InitialCoreConfigXml`, and startup copies it onto the file system only when `CoreConfig.xml` is not
already present. An existing CoreConfig on the file system always wins.

> [!NOTE]
> The deploy tool can be run via the following
>
> ```sh
> npx deploy
> ```
>
> To install it globally - view the deploy [README](https://github.com/openaddresses/deploy)
>
> Deploy uses your existing AWS credentials. Ensure that your `~/.aws/credentials` has an entry like:
>
> ```
> [coe]
> aws_access_key_id = <redacted>
> aws_secret_access_key = <redacted>
> ```

#### Sub-Stack Deployment

The CloudFormation is split into two stacks to ensure consistent deploy results.

The first portion deploys the ELB, database and all necessary related filestore
components. The second portion deploys the ECS Service itself.

Step 1: Create Network Portion:

```
npx deploy create <stack> --template ./cloudformation/network.template.js
```

The network stack points `<SubdomainPrefix>.<hosted zone>` at the ELB. When the hostname is still served by an
existing TAK Server, create the stack with `CreateDNSRecord=false` and set it to `true` at cutover.

Step 2: Create Service Portion (Once DNS has propagated)

```
npx deploy create <stack>
```
> [!NOTE]
> Stacks can be created, deleted, cancelled, etc all via the deploy tool. For further information
> information about `deploy` functionality run the following for help.
>
> ```sh
> npx deploy
> ```
>
> Further help about a specific command can be obtained via something like:
>
> ```sh
> npx deploy info --help
> ```


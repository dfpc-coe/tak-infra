# CHANGELOG

## Emoji Cheatsheet
- :pencil2: doc updates
- :bug: when fixing a bug
- :rocket: when making general improvements
- :white_check_mark: when adding tests
- :arrow_up: when upgrading dependencies
- :tada: when adding new features

## Version History

### Pending Release

### v2.18.0 - 2026-12-31

- :arrow_up: Update TAK Server to `5.10-DEV-58` (prod) and `5.10-DEV-71` (staging), which support TLS 1.3 on LDAP connections
- :rocket: The LDAP truststore holding the Amazon Root CA is generated as `aws-root-ca.p12` (`ldapsTruststore="PKCS12"`)
- :rocket: The `https` and `cert_https` connectors load the LetsEncrypt certificate as `letsencrypt.p12` (`keystore="PKCS12"`). `letsencrypt-to-jks.sh` and the `jks-js` dependency are removed; keystores are validated with `keytool`
- :rocket: `HighAvailability` on the network stack now also sizes the TAK Server task: 8 vCPU / 32 GB when `true`, 4 vCPU / 16 GB otherwise. The service stack reads the size from SSM parameters of the network stack - update the network stack before the service stack

### v2.17.1 - 2026-12-30

- :rocket: The NLB writes access logs to the VPC's log bucket. Access logs record TLS listeners only, so the current TCP listeners write none

### v2.17.0 - 2026-12-30

- :rocket: Remove the `DatabaseVersion` network-stack parameter: the database is always Aurora PostgreSQL `18.7`. A cluster on an older 18.x release is upgraded in place by the next network stack update
- :tada: Add `Top Errors`, `5XX Requests` and `Recent Errors` tables to the service dashboard, read from the TAK Server logs that the `logs` container ships

### v2.16.0 - 2026-12-30

- :rocket: Delete rotated TAK Server log archives (`/opt/tak/logs/*.log.gz`) older than 7 days every hour, instead of keeping the 90 days TAK Server does. `LOG_ARCHIVE_DAYS` in the task environment overrides the number of days
- :tada: Ship the TAK Server log files (`/opt/tak/logs/takserver-*.log`) to the network stack log group with a Fluent Bit `logs` container (aws-for-fluent-bit 3.6.0), one stream per log file: `<StackName>/takserver-api/<task>`, `<StackName>/takserver-messaging/<task>` and so on. Build and push the images before deploying: the service stack now also needs the `logs-<GitSha>` image
- :bug: Make the CoreConfig TypeBox schema match the TAK Server `CoreConfig.xsd` (5.10-DEV-70), so the startup shape warning no longer fires on valid files such as any config with federate group mappings
- :rocket: Add `npm run schema:generate` and `npm run schema:check` to regenerate the CoreConfig TypeBox schema from a `CoreConfig.xsd` and to list where the two differ

### v2.15.2 - 2026-12-29

- :bug: Use Metadata endpoint for sizing the TAK Server heaps instead of the task environment

### v2.15.1 - 2026-12-29

- :rocket: Size the TAK Server heaps from the memory of the task: 40% for the API process and 20% for the messaging process, instead of the about 16% each that TAK Server picks. `API_MAX_HEAP` and `MESSAGING_MAX_HEAP` (MB) in the task environment still override them
- :bug: Sign the stack admin client certificate with the Intermediate CA instead of the Root CA, so it is accepted when the TAK Server truststore holds only the Intermediate CA. The Root CA private key is no longer written to disk for it

### v2.15.0 - 2026-12-29

- :tada: On startup, reissue the TAK Server certificate when it expires within 60 days. The new certificate keeps the private key, so mission tokens stay valid, is signed by the CA that signed the old one, and names the hosted domain as CN and SAN next to the existing SANs
- :tada: On startup, reissue the stack admin client certificate when it expires within 60 days. The old certificate keeps working until it expires: anything that holds a copy has to fetch the new one from the `tak-admin-cert` secret
- :bug: Store the stack admin certificate in the `tak-admin-cert` secret on every start instead of only when it is generated
- :rocket: New stacks generate the TAK Server certificate for the hosted domain instead of `takserver`
- :bug: Remove the `truststore-root.jks` `<missionTls>` entry from CoreConfig. It holds no private key, which made TAK Server ignore every `<missionTls>` listed after it

### v2.14.0 - 2026-12-29

- :rocket: The watchdog checks every certificate TAK Server loads (connector, server, root CA, signing CA, federation, stack admin) instead of only the connector keystore, and publishes the days each has left as the `CertificateDaysRemaining` metric
- :tada: Add an alarm per certificate to the service stack and a `Certificate days remaining` dashboard widget. Alarms notify the `<network-stack>-alarms` SNS topic
- :tada: Add an alarm for failed runs of the Let's Encrypt Lambda
- :bug: The Let's Encrypt Lambda forces a new deployment on its next run when the running deployment is older than the stored certificate, instead of only once after issuing
- :rocket: The Let's Encrypt Lambda runs at the new `MaintenanceHour` network-stack parameter (UTC, default `9`) so the restart that loads a renewed certificate happens at a set hour

### v2.13.0 - 2026-12-29

> [!WARNING]
> This release requires the VPC stack to be on v2.22.2 or higher, which allows the Let's Encrypt Lambda to pull its
> image from the `-takserver` repository. Update the VPC stack before the network stack.

- :rocket: Run the TAK Server container as the unprivileged `tak` user
- :rocket: Download `AmazonRootCA1.pem` when the image is built instead of when the task starts, and fail the build if it does not match the pinned SHA256
- :rocket: The Let's Encrypt Lambda can only change Route 53 records when the request carries the challenge record name and type, and can only use the KMS key for its two secrets
- :rocket: The task role can only read the certificate secrets it loads, no longer the Let's Encrypt account key, database or CoreConfig secrets
- :bug: Write task logs to the network stack log group so the 30 day retention applies - update the network stack before the service stack
- :rocket: Expire noncurrent object versions of the files bucket after 30 days and deny requests to it that do not use TLS
- :rocket: Pin GitHub Actions to commit SHAs, set workflow token permissions and let Dependabot update the pins
- :tada: Add a CloudWatch dashboard to the service stack: clients, messages, HTTP status, load balancer, CPU, memory, JVM heap, database pool, logged errors and startup/watchdog failures

### v2.12.0 - 2026-12-29

- :arrow_up: Update TAK Server to `5.10-DEV-57` (prod) and `5.10-DEV-70` (staging), which publish CloudWatch metrics again and log HTTP access durations in milliseconds
- :rocket: Issue and renew the Let's Encrypt certificate from a Lambda in the network stack using a DNS-01 challenge, so the TAK Server task no longer needs to reach Let's Encrypt. `HostedEmail` and `LetsencryptProdCert` move to the network stack. Build both images, then update the network stack before the service stack
- :rocket: Remove certbot, cron and the port 80 listener, target group and security group rules that only served the HTTP-01 challenge

### v2.11.0 - 2026-12-29

- :rocket: Move `watchdog.sh` back into this repository instead of downloading it from a gist at image build
- :rocket: The root CA private key is only written to disk while a certificate has to be signed and is removed again before TAK Server starts
- :bug: `start` now exits when Secrets Manager cannot be read, or when a root CA is on disk but not in Secrets Manager, instead of generating or re-uploading a CA
- :rocket: Enable rotation of the network-stack KMS key
- :rocket: Keep TAK Server task logs for 30 days
- :rocket: Remove the `migrate` and `intermediate` templates now that the database migration is complete

### v2.10.0 - 2026-12-29

- :tada: OIDC sign in grants the TAK Server admin role to a token that carries `tak_role: admin`, issued by auth-infra to members of `authentik Admins` - deploy the matching auth-infra release first

### v2.9.0 - 2026-12-29

- :arrow_up: Update TAK Server to `5.10-DEV-55` (prod) and `5.10-DEV-68` (staging)
- :rocket: Set `x509requireCertInDb="true"` in CoreConfig so a client certificate that TAK Server did not record at enrollment is refused
- :rocket: Record the stack admin client certificate in the TAK Server database at startup so it keeps working with `x509requireCertInDb`

### v2.8.0 - 2026-12-28

- :rocket: Run TAK Server on Graviton: the Fargate task is `ARM64` and the image is built for `linux/arm64`. Deploy the image and the service stack from the same commit
- :arrow_up: Update TAK Server to `5.10-DEV-51` (prod) and `5.10-DEV-64` (staging)
- :rocket: Install Node.js from the pinned, checksum-verified nodejs.org release (x64 or arm64) instead of NVM, upgrade it from 24 to 26, and retry build-time downloads

### v2.7.1 - 2026-12-23

- :bug: Download the TAK Server release over HTTPS and fail the build unless it matches the `TAK_SHA256` recorded beside `TAK_VERSION` - Credit @beartester34
- :rocket: Remove the `EnablePgLogical` network-stack parameter and Postgres 17 `log_connections` handling now that the database migration is complete

### v2.7.0 - 2026-12-22

- :bug: Keep existing `<missionTls>` entries in CoreConfig instead of overwriting the first one, which invalidated mission tokens signed by that keystore
- :tada: Expose the federation v2 port (9001) through the load balancer. Update the network stack before the service stack

### v2.6.0 - 2026-12-21

- :rocket: Run retention daily at 12:00 UTC to match COTAK production
- :tada: Web sign in through Authentik (OIDC), on by default through the `EnableOIDC` parameter. Deploy the auth-infra release that creates the `tak-authentik-<env>/tak-oidc` secret first
- :white_check_mark: Add tests for the OIDC configuration

### v2.5.0 - 2026-12-21

- :bug: Derive the cluster parameter group family and `log_connections` value from `DatabaseVersion`; the family was fixed at `aurora-postgresql17` while the version defaulted to `18.6`
- :tada: Add `EnablePgLogical` network-stack parameter to preload `pglogical` for migrating an existing database into the cluster
- :rocket: Allow `db.r6g` and `db.r7g` `large`/`xlarge` database sizes
- :rocket: Migrate stack: `SourceFamily` and `MaxSlotWalKeepSize` parameters

### v2.4.1 - 2026-12-16

- :rocket: Remove Let's Encrypt renewals for domains other than `HostedDomain` on task start

### v2.4.0 - 2026-12-02

- :arrow_up: Update Postgres @ 18.6

### v2.3.1 - 2026-11-24

- :bug: Remove a hardcoded `cotak-staging` secret lookup in `start` which stopped tasks in every other environment
- :bug: Rebuild the TAK keystore from the renewed Let's Encrypt cert in the deploy hook and on every task start, and give the cron-run hook the container environment, so renewals reach TAK Server
- :tada: Add `CreateDNSRecord` network-stack parameter to stage a stack ahead of a DNS cutover
- :rocket: CI now builds through `npm run build` and pushes to the `tak-vpc-<env>-takserver` repositories the service pulls from; `Environment` accepts a comma separated list
- :bug: Exclude `tak-data/` and other local files from the Docker build context
- :arrow_up: Update all GH Action Dependencies to latest versions

### v2.3.0

- :tada: Add `watchdog.sh`, started alongside TAK Server, which monitors the TAK Server JVMs, the `takserver-api` endpoint and the expiry of the CoreConfig connector certificates and publishes failures to the SNS topic given by the new `WatchdogTopicArn` parameter
- :rocket: Move `watchdog.sh` to the [tak-infra-watchdog gist](https://gist.github.com/ingalls/cd7b10d1de0d24fba1a32262869c492c), fetched at image build; it now doubles as a `curl | bash` systemd installer for standalone Ubuntu/Rocky TAK Servers
- :bug: Fix `CoreConfig.xml` being written with two XML declarations, which failed `validateConfig.sh` on startup
- :rocket: Only overwrite deploy-managed `CoreConfig.xml` attributes; operator and TAK Server UI edits are preserved
- :rocket: Schema mismatches in an existing `CoreConfig.xml` now log a warning instead of refusing to start
- :bug: Fix `Fn::GetAtt` on the initial CoreConfig secret which prevented the network stack from deploying
- :tada: Persist TAK Server certs, Let's Encrypt state and `CoreConfig.xml` on an Amazon S3 Files file system backed by a network-stack bucket, so files can be read and edited directly in S3
- :rocket: Remove the EFS file system, access points and mount targets from the network stack (the retained file system can be deleted manually)

### v2.2.0

- :rocket: Move ECS service from public to private subnet. As a result disable assignment of public IP for the task itself. External connectivity will be solely via the NLB - which is in the public subnet.

### v2.1.0

- :rocket: Moves Let's Encrypt cert requests via certbot into an asynchronous script that does not block the Docker entrypoint.

### v2.0.0

- :tada: Split stack into ELB/DB components and ECS Service for more reliable DNS/Service creation

### v1.5.0

- :rocket: Use a local TAK Server bundle is available & fallback to S3 Bucket

### v1.4.0

- :rocket: Improvements to Certificate Issuance

### v1.3.2

- :bug: Check for JKS attributes before validating

### v1.3.1

- :rocket: Rename SG to reference ECS instead of EC2

### v1.3.0

- :rocket: Update TAK Server version to 5.4

### v1.2.0 (@chriselsen :tada:)

- Bumped up the PostgreSQL version
- Changed filesystem layout to adopt to release 5.3. Everything is in /opt/tak and only /opt/tak/certs/files is persistent.
- Added port 80 for Letsencrypt
- Added workflow to chose between Letsencrypt Prod and Test cert
- TAK admin.p12 cert is persisted into Secrets Manager
- Various other small fixes

### v1.1.0

- :bug: Lock Service Traffic to ELB

### v1.0.1

- :rocket: Removed unused cloud deps

### v1.0.0

- :rocket: Initial Release


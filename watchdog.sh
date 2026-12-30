#!/usr/bin/env bash
#
# TAK Server Watchdog
#
# Monitors the TAK Server JVMs, the takserver-api HTTP endpoint and the expiry
# of the certificates that TAK Server loads through CoreConfig.
# Failures (and recoveries) are published to an AWS SNS topic.
#
# Install as a systemd service on Ubuntu/Debian or Rocky/RHEL:
#
#   curl -fsSL https://raw.githubusercontent.com/dfpc-coe/tak-infra/main/watchdog.sh \
#       | sudo bash -s -- install --sns-topic-arn arn:aws:sns:us-east-1:123456789012:rootly
#

set -uo pipefail

# sudo's secure_path drops /usr/local/bin, where this script and the AWS CLI are installed
case ":${PATH}:" in
    *:/usr/local/bin:*) ;;
    *) export PATH="/usr/local/sbin:/usr/local/bin:${PATH}" ;;
esac

SOURCE_URL="${WATCHDOG_SOURCE_URL:-https://raw.githubusercontent.com/dfpc-coe/tak-infra/main/watchdog.sh}"
SERVICE_NAME="tak-watchdog"
INSTALL_PATH="/usr/local/bin/${SERVICE_NAME}"
ENV_FILE="/etc/default/${SERVICE_NAME}"
UNIT_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

usage() {
    cat <<EOF
Usage: ${SERVICE_NAME} [options]
       ${SERVICE_NAME} install [install options]
       ${SERVICE_NAME} uninstall [--purge]
       ${SERVICE_NAME} status

Monitor a running TAK Server and publish failures to AWS SNS.

Checks:
  takserver-*  Each TAK Server JVM (config, messaging, api, retention, plugins) is running
  api          takserver-api answers GET /Marti/api/version (2xx, 3xx, 401 or 403)
  cert         Every certificate that TAK Server loads is valid for at least
               WATCHDOG_CERT_MIN_DAYS. Relative paths resolve against the CoreConfig directory
                 connector   <network><connector keystoreFile=...>
                 server      <security><tls keystoreFile=...>
                 root-ca     self-signed certificates in <security><tls truststoreFile=...>
                 signing-ca  <certificateSigning><TAKServerCAConfig keystoreFile=...>
                 federation  <federation><federation-server><tls keystoreFile=...>
                 <name>      each name=file.pem in WATCHDOG_CERT_FILES

Options:
      --once               Run every check once, print the results and exit non-zero
                           if any check fails. Notifications are not published
      --notify             With --once, publish notifications for failing checks
      --test               Publish a test notification to the SNS topic, then run
                           every check once with notifications enabled (implies
                           --once --notify)
  -h, --help               Show this help

Install options (Ubuntu/Debian and Rocky/RHEL, run as root):
      --sns-topic-arn ARN  SNS topic that receives notifications
      --stack NAME         Name reported in notifications      (default: hostname)
      --environment ENV    Environment reported in notifications
      --domain DOMAIN      TAK Server domain reported in notifications
      --no-start           Install and enable the service without starting it

  Installs dependencies, copies this script to ${INSTALL_PATH}, writes
  ${ENV_FILE} (kept on re-install unless options are given) and enables the
  ${SERVICE_NAME}.service systemd unit. Re-run install to upgrade.

  Pipe install:
    curl -fsSL ${SOURCE_URL} | sudo bash -s -- install --sns-topic-arn <arn>

Environment (set in ${ENV_FILE} when installed; read by the service and by
manual --once/--test runs, explicit environment variables take precedence):
  WATCHDOG_SNS_TOPIC_ARN   SNS topic that receives notifications. Unset: log only
  WATCHDOG_STACK           Name reported in notifications    (default: hostname)
  WATCHDOG_ENVIRONMENT     Environment reported in notifications
  WATCHDOG_DOMAIN          TAK Server domain reported in notifications
  WATCHDOG_CORECONFIG      CoreConfig.xml to read            (default: /opt/tak/CoreConfig.xml)
  WATCHDOG_API_URL         API health URL                   (default: https://localhost:8446/Marti/api/version)
  WATCHDOG_API_TIMEOUT     Seconds to wait for the API      (default: 5)
  WATCHDOG_API_FAILURES    Consecutive API failures before notifying (default: 3)
  WATCHDOG_INTERVAL        Seconds between process and API checks (default: 5)
  WATCHDOG_CERT_INTERVAL   Seconds between certificate checks (default: 3600)
  WATCHDOG_CERT_MIN_DAYS   Notify when fewer days remain    (default: 7)
  WATCHDOG_CERT_FILES      Space separated name=file.pem certificates to check as well
  WATCHDOG_METRIC_NAMESPACE CloudWatch namespace that receives CertificateDaysRemaining
                           (dimensions Stack, Certificate) after each certificate check. Unset: no metrics
  WATCHDOG_GRACE           Seconds after start before process and API failures notify (default: 300)
  WATCHDOG_RENOTIFY        Seconds between repeat notifications for a still failing check (default: 3600)
  WATCHDOG_NOTIFY_RECOVERY Publish a resolved notification when a check recovers (default: true)
EOF
}

log() {
    echo "ok - Watchdog - $*"
}

warn() {
    echo "warn - Watchdog - $*" >&2
}

fail() {
    echo "not ok - Watchdog - $*" >&2
}

die() {
    fail "$*"
    exit 1
}

# Manual runs (--once, --test) read the installed settings too; systemd loads the
# same file through EnvironmentFile. Variables already in the environment win.
load_env_file() {
    local key value

    if [[ -e "$ENV_FILE" && ! -r "$ENV_FILE" ]]; then
        warn "${ENV_FILE} exists but is not readable by $(id -un); run as root to use the installed settings"
        return 0
    fi
    [[ -r "$ENV_FILE" ]] || return 0

    while IFS= read -r line || [[ -n "$line" ]]; do
        [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
        key=${BASH_REMATCH[1]}
        value=${BASH_REMATCH[2]}
        [[ -z "${!key+x}" ]] && export "${key}=${value}"
    done < "$ENV_FILE"
}
load_env_file

SNS_TOPIC_ARN="${WATCHDOG_SNS_TOPIC_ARN:-}"
CORECONFIG="${WATCHDOG_CORECONFIG:-/opt/tak/CoreConfig.xml}"
API_URL="${WATCHDOG_API_URL:-https://localhost:8446/Marti/api/version}"
API_TIMEOUT="${WATCHDOG_API_TIMEOUT:-5}"
API_FAILURES="${WATCHDOG_API_FAILURES:-3}"
INTERVAL="${WATCHDOG_INTERVAL:-5}"
CERT_INTERVAL="${WATCHDOG_CERT_INTERVAL:-3600}"
CERT_MIN_DAYS="${WATCHDOG_CERT_MIN_DAYS:-7}"
CERT_FILES="${WATCHDOG_CERT_FILES:-}"
METRIC_NAMESPACE="${WATCHDOG_METRIC_NAMESPACE:-}"
GRACE="${WATCHDOG_GRACE:-300}"
RENOTIFY="${WATCHDOG_RENOTIFY:-3600}"
NOTIFY_RECOVERY="${WATCHDOG_NOTIFY_RECOVERY:-true}"

# StackName / Environment / HostedDomain are the names used by the tak-infra ECS task
STACK_NAME="${WATCHDOG_STACK:-${StackName:-$(hostname -s 2>/dev/null || hostname)}}"
ENVIRONMENT="${WATCHDOG_ENVIRONMENT:-${Environment:-unknown}}"
DOMAIN="${WATCHDOG_DOMAIN:-${HostedDomain:-}}"

# name|regex - matched against the java command lines started by takserver.sh / configureInDocker.sh
JAVA='^([^ ]*/)?java '
PROCESSES=(
    "takserver-config|${JAVA}.*-Dspring\\.profiles\\.active=config( |\$)"
    "takserver-messaging|${JAVA}.*-Dspring\\.profiles\\.active=messaging( |\$)"
    "takserver-api|${JAVA}.*-Dspring\\.profiles\\.active=api( |\$)"
    "takserver-retention|${JAVA}.*takserver-retention\\.jar( |\$)"
    "takserver-plugins|${JAVA}.*takserver-pm\\.jar( |\$)"
)

# ---------------------------------------------------------------------------
# Installer
# ---------------------------------------------------------------------------

require_root() {
    [[ "$(id -u)" -eq 0 ]] || die "$1 must run as root (use sudo)"
}

# Prints apt or dnf
package_manager() {
    local id like
    # shellcheck disable=SC1091
    [[ -r /etc/os-release ]] && . /etc/os-release
    id="${ID:-}"
    like="${ID_LIKE:-}"

    case " ${id} ${like} " in
        *" debian "*|*" ubuntu "*) echo apt ;;
        *" rhel "*|*" fedora "*|*" centos "*|*" rocky "*|*" almalinux "*) echo dnf ;;
        *)
            if command -v apt-get > /dev/null 2>&1; then
                echo apt
            elif command -v dnf > /dev/null 2>&1 || command -v yum > /dev/null 2>&1; then
                echo dnf
            else
                die "Unsupported distribution: ${id:-unknown} (${like:-no ID_LIKE}). Ubuntu/Debian and Rocky/RHEL are supported"
            fi
            ;;
    esac
}

install_packages() {
    local manager=$1
    shift
    (( $# > 0 )) || return 0

    log "Installing packages: $*"

    case "$manager" in
        apt)
            DEBIAN_FRONTEND=noninteractive apt-get update -qq < /dev/null > /dev/null \
                || die "apt-get update failed"
            DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "$@" < /dev/null > /dev/null \
                || die "apt-get install failed: $*"
            ;;
        dnf)
            local dnf="dnf"
            command -v dnf > /dev/null 2>&1 || dnf="yum"
            "$dnf" install -y -q "$@" < /dev/null > /dev/null || die "${dnf} install failed: $*"
            ;;
    esac
}

install_aws_cli() {
    local arch tmp
    command -v aws > /dev/null 2>&1 && return 0

    arch=$(uname -m)
    case "$arch" in
        x86_64|aarch64) ;;
        *) die "No AWS CLI v2 build for ${arch}; install the aws cli manually and re-run" ;;
    esac

    log "Installing AWS CLI v2"
    tmp=$(mktemp -d)
    curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-${arch}.zip" -o "${tmp}/awscliv2.zip" \
        || die "Download of the AWS CLI failed"
    unzip -q "${tmp}/awscliv2.zip" -d "$tmp" || die "Extracting the AWS CLI failed"
    "${tmp}/aws/install" --update > /dev/null || die "AWS CLI installer failed"
    rm -rf "$tmp"
}

install_dependencies() {
    local manager=$1
    local -a packages=()

    case "$manager" in
        apt)
            command -v curl    > /dev/null 2>&1 || packages+=(ca-certificates curl)
            command -v xmllint > /dev/null 2>&1 || packages+=(libxml2-utils)
            command -v openssl > /dev/null 2>&1 || packages+=(openssl)
            command -v pgrep   > /dev/null 2>&1 || packages+=(procps)
            command -v unzip   > /dev/null 2>&1 || command -v aws > /dev/null 2>&1 || packages+=(unzip)
            command -v keytool > /dev/null 2>&1 || packages+=(openjdk-17-jre-headless)
            ;;
        dnf)
            command -v curl    > /dev/null 2>&1 || packages+=(ca-certificates curl)
            command -v xmllint > /dev/null 2>&1 || packages+=(libxml2)
            command -v openssl > /dev/null 2>&1 || packages+=(openssl)
            command -v pgrep   > /dev/null 2>&1 || packages+=(procps-ng)
            command -v unzip   > /dev/null 2>&1 || command -v aws > /dev/null 2>&1 || packages+=(unzip)
            command -v keytool > /dev/null 2>&1 || packages+=(java-17-openjdk-headless)
            ;;
    esac

    install_packages "$manager" "${packages[@]}"
    install_aws_cli
}

# Copies this script when it was run from a file, otherwise downloads it
install_script() {
    local tmp
    tmp=$(mktemp)

    if [[ -f "$0" && -r "$0" && "$(basename -- "$0")" != "bash" ]]; then
        log "Installing ${INSTALL_PATH} from $0"
        cat -- "$0" > "$tmp" || die "Could not read $0"
    else
        log "Installing ${INSTALL_PATH} from ${SOURCE_URL}"
        curl -fsSL "$SOURCE_URL" -o "$tmp" || die "Download failed: ${SOURCE_URL}"
    fi

    grep -q '^# TAK Server Watchdog$' "$tmp" || die "Downloaded file is not the TAK Server watchdog"
    bash -n "$tmp" || die "Downloaded script does not parse"

    install -m 0755 "$tmp" "$INSTALL_PATH" || die "Could not write ${INSTALL_PATH}"
    rm -f "$tmp"
}

# set_env_value <key> <value> - replaces or appends KEY=value in ENV_FILE
set_env_value() {
    local key=$1 value=$2

    if grep -q -E "^#?${key}=" "$ENV_FILE"; then
        sed -i -E "s|^#?${key}=.*|${key}=${value}|" "$ENV_FILE"
    else
        printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
    fi
}

write_env_file() {
    [[ -f "$ENV_FILE" ]] && return 0

    log "Writing ${ENV_FILE}"
    install -d -m 0755 "$(dirname "$ENV_FILE")" || die "Could not create $(dirname "$ENV_FILE")"
    cat > "$ENV_FILE" <<EOF
# TAK Server watchdog configuration, loaded by ${SERVICE_NAME}.service
# Apply changes with: systemctl restart ${SERVICE_NAME}
# Run ${INSTALL_PATH} --help for the full list of settings

# SNS topic (ie: a Rootly connected topic) that receives notifications. Empty: log only
WATCHDOG_SNS_TOPIC_ARN=

# Reported in every notification
WATCHDOG_STACK=$(hostname -s 2>/dev/null || hostname)
WATCHDOG_ENVIRONMENT=
WATCHDOG_DOMAIN=

#WATCHDOG_CORECONFIG=/opt/tak/CoreConfig.xml
#WATCHDOG_API_URL=https://localhost:8446/Marti/api/version
#WATCHDOG_API_TIMEOUT=5
#WATCHDOG_API_FAILURES=3
#WATCHDOG_INTERVAL=5
#WATCHDOG_CERT_INTERVAL=3600
#WATCHDOG_CERT_MIN_DAYS=7
#WATCHDOG_CERT_FILES=
#WATCHDOG_METRIC_NAMESPACE=
#WATCHDOG_GRACE=300
#WATCHDOG_RENOTIFY=3600
#WATCHDOG_NOTIFY_RECOVERY=true

# AWS credentials for sns:Publish when the host has no instance profile
#AWS_ACCESS_KEY_ID=
#AWS_SECRET_ACCESS_KEY=
EOF
    [[ -s "$ENV_FILE" ]] || die "Could not write ${ENV_FILE}"
    chmod 0600 "$ENV_FILE"
}

write_unit_file() {
    log "Writing ${UNIT_FILE}"
    install -d -m 0755 "$(dirname "$UNIT_FILE")" || die "Could not create $(dirname "$UNIT_FILE")"
    cat > "$UNIT_FILE" <<EOF
[Unit]
Description=TAK Server watchdog
Documentation=${SOURCE_URL}
After=network-online.target takserver.service
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=-${ENV_FILE}
ExecStart=${INSTALL_PATH}
Restart=always
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=15

[Install]
WantedBy=multi-user.target
EOF
    [[ -s "$UNIT_FILE" ]] || die "Could not write ${UNIT_FILE}"
    chmod 0644 "$UNIT_FILE"
}

cmd_install() {
    local start="true" manager
    local -a settings=()

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --sns-topic-arn)
                [[ -n "${2:-}" ]] || die "--sns-topic-arn needs a value"
                [[ "$2" == arn:*:sns:*:*:* ]] || die "Not an SNS topic ARN: $2"
                settings+=("WATCHDOG_SNS_TOPIC_ARN=$2")
                shift 2
                ;;
            --stack)
                [[ -n "${2:-}" ]] || die "--stack needs a value"
                settings+=("WATCHDOG_STACK=$2")
                shift 2
                ;;
            --environment)
                [[ -n "${2:-}" ]] || die "--environment needs a value"
                settings+=("WATCHDOG_ENVIRONMENT=$2")
                shift 2
                ;;
            --domain)
                [[ -n "${2:-}" ]] || die "--domain needs a value"
                settings+=("WATCHDOG_DOMAIN=$2")
                shift 2
                ;;
            --no-start)
                start="false"
                shift
                ;;
            -h|--help)
                usage
                exit 0
                ;;
            *)
                usage >&2
                die "Unknown install argument: $1"
                ;;
        esac
    done

    require_root "install"
    command -v systemctl > /dev/null 2>&1 || die "systemd is required to install the watchdog as a service"

    manager=$(package_manager) || exit 1
    log "Detected $( [[ "$manager" == apt ]] && echo "Debian/Ubuntu" || echo "RHEL/Rocky" ) package management"

    install_dependencies "$manager"
    install_script
    write_env_file

    local setting
    for setting in "${settings[@]}"; do
        set_env_value "${setting%%=*}" "${setting#*=}"
    done

    write_unit_file

    systemctl daemon-reload || die "systemctl daemon-reload failed"
    systemctl enable "$SERVICE_NAME" > /dev/null 2>&1 || die "systemctl enable ${SERVICE_NAME} failed"

    if [[ "$start" == "true" ]]; then
        if systemctl is-active --quiet "$SERVICE_NAME"; then
            systemctl restart "$SERVICE_NAME" || die "systemctl restart ${SERVICE_NAME} failed"
            log "Restarted ${SERVICE_NAME}.service"
        else
            systemctl start "$SERVICE_NAME" || die "systemctl start ${SERVICE_NAME} failed"
            log "Started ${SERVICE_NAME}.service"
        fi
    else
        log "${SERVICE_NAME}.service enabled but not started (--no-start)"
    fi

    if ! grep -q -E '^WATCHDOG_SNS_TOPIC_ARN=arn:' "$ENV_FILE"; then
        warn "WATCHDOG_SNS_TOPIC_ARN is empty in ${ENV_FILE}; failures are logged only until it is set"
    fi

    cat <<EOF

Installed. Useful commands:
  ${INSTALL_PATH} --once          evaluate every check now
  systemctl status ${SERVICE_NAME}      service state
  journalctl -u ${SERVICE_NAME} -f      follow the log
  ${EDITOR:-vi} ${ENV_FILE}  change settings, then systemctl restart ${SERVICE_NAME}
EOF
}

cmd_uninstall() {
    local purge="false"

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --purge) purge="true"; shift ;;
            -h|--help) usage; exit 0 ;;
            *) usage >&2; die "Unknown uninstall argument: $1" ;;
        esac
    done

    require_root "uninstall"

    if command -v systemctl > /dev/null 2>&1; then
        systemctl disable --now "$SERVICE_NAME" > /dev/null 2>&1 || true
    fi

    rm -f "$UNIT_FILE" "$INSTALL_PATH"
    command -v systemctl > /dev/null 2>&1 && systemctl daemon-reload

    if [[ "$purge" == "true" ]]; then
        rm -f "$ENV_FILE"
        log "Removed ${SERVICE_NAME} and ${ENV_FILE}"
    else
        log "Removed ${SERVICE_NAME}, kept ${ENV_FILE} (use --purge to remove it)"
    fi
}

cmd_status() {
    command -v systemctl > /dev/null 2>&1 || die "systemd is not available"
    systemctl status "$SERVICE_NAME" --no-pager
}

# ---------------------------------------------------------------------------
# Checks
# ---------------------------------------------------------------------------

declare -A STATE NOTIFIED NOTIFIED_AT CERT_DAYS
CHECK_DETAIL=""
CHECK_SUMMARY=""
CHECK_SEVERITY=""
API_FAILS=0
ONCE="false"
ONCE_FAILED="false"
TEST="false"
NOTIFY_ENABLED="true"
STARTED_AT=0
GRACE_END=0
NEXT_CERT_CHECK=0

json_escape() {
    local s=$1
    s=${s//\\/\\\\}
    s=${s//\"/\\\"}
    s=${s//$'\n'/\\n}
    s=${s//$'\r'/\\r}
    s=${s//$'\t'/\\t}
    printf '%s' "$s"
}

# ECS task ARN when running in a task
task_arn() {
    [[ -n "${ECS_CONTAINER_METADATA_URI_V4:-}" ]] || return 0
    curl --silent --max-time 2 "${ECS_CONTAINER_METADATA_URI_V4}/task" 2>/dev/null \
        | grep -o '"TaskARN":"[^"]*"' | head -n 1 | cut -d'"' -f4
}

# EC2 instance id (IMDSv2) when running on an instance
instance_id() {
    local token
    [[ -z "${ECS_CONTAINER_METADATA_URI_V4:-}" ]] || return 0
    token=$(curl --silent --max-time 1 -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' \
        http://169.254.169.254/latest/api/token 2>/dev/null) || return 0
    [[ -n "$token" ]] || return 0
    curl --silent --max-time 1 -H "X-aws-ec2-metadata-token: ${token}" \
        http://169.254.169.254/latest/meta-data/instance-id 2>/dev/null
}

# notify <check> <firing|resolved> <severity> <summary> <description>
notify() {
    local check=$1 status=$2 severity=$3 summary=$4 description=$5
    local subject message region rootly_status timestamp timing

    if [[ "$NOTIFY_ENABLED" != "true" ]]; then
        return 0
    fi

    # Rootly AWS SNS alert source payload, version 1
    # https://docs.rootly.com/integrations/aws-sns
    case "$status" in
        firing)   rootly_status="triggered" ;;
        resolved) rootly_status="resolved" ;;
        *)        rootly_status="$status" ;;
    esac

    subject="[${STACK_NAME}] ${rootly_status^^}: ${summary}"
    subject=${subject:0:100}

    if [[ -z "$SNS_TOPIC_ARN" ]]; then
        log "Notification skipped, WATCHDOG_SNS_TOPIC_ARN is not set: ${subject}"
        return 0
    fi

    timestamp=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    if [[ "$rootly_status" == "resolved" ]]; then
        timing="\"ended_at\": \"${timestamp}\""
    else
        timing="\"started_at\": \"${timestamp}\", \"ended_at\": null"
    fi

    message=$(cat <<EOF
{
  "version": 1,
  "status": "${rootly_status}",
  "summary": "$(json_escape "$summary")",
  "description": "$(json_escape "$description")",
  "external_id": "$(json_escape "${STACK_NAME}/${check}")",
  "labels": [
    { "key": "stack", "value": "$(json_escape "$STACK_NAME")" },
    { "key": "environment", "value": "$(json_escape "$ENVIRONMENT")" },
    { "key": "check", "value": "$(json_escape "$check")" },
    { "key": "severity", "value": "$(json_escape "$severity")" }
  ],
  "data": {
    "source": "tak-infra-watchdog",
    "stack": "$(json_escape "$STACK_NAME")",
    "environment": "$(json_escape "$ENVIRONMENT")",
    "domain": "$(json_escape "$DOMAIN")",
    "task": "$(json_escape "$(task_arn)")",
    "instance": "$(json_escape "$(instance_id)")",
    "hostname": "$(json_escape "$(hostname)")",
    "check": "$(json_escape "$check")",
    "severity": "$(json_escape "$severity")",
    "timestamp": "${timestamp}"
  },
  ${timing}
}
EOF
    )

    region=$(cut -d: -f4 <<< "$SNS_TOPIC_ARN")

    if aws sns publish \
        --region "$region" \
        --topic-arn "$SNS_TOPIC_ARN" \
        --subject "$subject" \
        --message "$message" \
        --message-attributes "{\"check\":{\"DataType\":\"String\",\"StringValue\":\"$(json_escape "$check")\"},\"status\":{\"DataType\":\"String\",\"StringValue\":\"${rootly_status}\"},\"severity\":{\"DataType\":\"String\",\"StringValue\":\"${severity}\"}}" \
        > /dev/null
    then
        log "Notification published: ${subject}"
    else
        fail "Notification failed to publish to ${SNS_TOPIC_ARN}: ${subject}"
        return 1
    fi
}

# evaluate <check> <severity> <result 0|1>
# Tracks state transitions for a check and decides when to notify
evaluate() {
    local check=$1 severity=$2 result=$3 now
    now=$(date +%s)

    if [[ "$ONCE" == "true" ]]; then
        if [[ "$result" -eq 0 ]]; then
            log "${check} - ${CHECK_DETAIL}"
        else
            fail "${check} - ${CHECK_DETAIL}"
            ONCE_FAILED="true"
            notify "$check" firing "$severity" "$CHECK_SUMMARY" "$CHECK_DETAIL" || true
        fi
        return 0
    fi

    if [[ "$result" -eq 0 ]]; then
        if [[ "${STATE[$check]:-ok}" == "failing" ]]; then
            log "${check} recovered - ${CHECK_DETAIL}"

            if [[ "${NOTIFIED[$check]:-0}" -eq 1 && "$NOTIFY_RECOVERY" == "true" ]]; then
                notify "$check" resolved "$severity" "${check} recovered" "$CHECK_DETAIL" || true
            fi
        fi

        STATE[$check]="ok"
        NOTIFIED[$check]=0
        NOTIFIED_AT[$check]=0
        return 0
    fi

    if [[ "${STATE[$check]:-ok}" != "failing" ]]; then
        fail "${check} failing - ${CHECK_DETAIL}"
        STATE[$check]="failing"
    fi

    if (( now < GRACE_END )) && [[ "$check" != "cert" ]]; then
        return 0
    fi

    if (( ${NOTIFIED_AT[$check]:-0} == 0 || now - ${NOTIFIED_AT[$check]:-0} >= RENOTIFY )); then
        if notify "$check" firing "$severity" "$CHECK_SUMMARY" "$CHECK_DETAIL"; then
            NOTIFIED[$check]=1
            NOTIFIED_AT[$check]=$now
        fi
    fi
}

# check_process <name> <pattern>
check_process() {
    local name=$1 pattern=$2 pids

    if pids=$(pgrep -f -- "$pattern"); then
        CHECK_DETAIL="running (pid ${pids//$'\n'/,})"
        return 0
    fi

    CHECK_SUMMARY="${name} process is not running"
    CHECK_DETAIL="no java process matches ${pattern}"
    return 1
}

check_api() {
    local code rc

    code=$(curl --silent --insecure --output /dev/null --write-out '%{http_code}' --max-time "$API_TIMEOUT" "$API_URL" 2>/dev/null)
    rc=$?

    case "$rc:$code" in
        0:2[0-9][0-9]|0:3[0-9][0-9]|0:401|0:403)
            CHECK_DETAIL="HTTP ${code} from ${API_URL}"
            return 0
            ;;
    esac

    CHECK_SUMMARY="takserver-api is not responding"
    CHECK_DETAIL="HTTP ${code:-000} from ${API_URL} (curl exit ${rc}, timeout ${API_TIMEOUT}s)"
    return 1
}

xpath() {
    xmllint --xpath "$1" "$CORECONFIG" 2>/dev/null
}

resolve_path() {
    if [[ "$1" == /* ]]; then
        printf '%s' "$1"
    else
        printf '%s/%s' "$(dirname "$CORECONFIG")" "$1"
    fi
}

# Prints "metric<TAB>label<TAB>kind<TAB>file<TAB>pass" for each certificate store to check
certificate_sources() {
    local selector count i entry metric kind element attr file name

    selector="//*[local-name()='network']/*[local-name()='connector'][@keystoreFile]"
    count=$(xpath "count(${selector})") || return 1

    for ((i = 1; i <= count; i++)); do
        name=$(xpath "string((${selector})[${i}]/@_name)")

        printf 'connector\t%s\tkey\t%s\t%s\n' \
            "${name:-connector}" \
            "$(resolve_path "$(xpath "string((${selector})[${i}]/@keystoreFile)")")" \
            "$(xpath "string((${selector})[${i}]/@keystorePass)")"
    done

    for entry in \
        "server|key|//*[local-name()='security']/*[local-name()='tls']|keystore" \
        "root-ca|root|//*[local-name()='security']/*[local-name()='tls']|truststore" \
        "signing-ca|key|//*[local-name()='certificateSigning']/*[local-name()='TAKServerCAConfig']|keystore" \
        "federation|key|//*[local-name()='federation']/*[local-name()='federation-server']/*[local-name()='tls']|keystore"
    do
        IFS='|' read -r metric kind element attr <<< "$entry"

        file=$(xpath "string(${element}/@${attr}File)")
        [[ -n "$file" ]] || continue

        printf '%s\t%s\t%s\t%s\t%s\n' "$metric" "$metric" "$kind" "$(resolve_path "$file")" "$(xpath "string(${element}/@${attr}Pass)")"
    done

    for entry in $CERT_FILES; do
        [[ "$entry" == ?*=?* ]] || continue
        printf '%s\t%s\tpem\t%s\t\n' "${entry%%=*}" "${entry%%=*}" "${entry#*=}"
    done
}

# Prints "alias<TAB>notAfter epoch<TAB>subject" for a PEM certificate
certificate_line() {
    local alias=$1 pem=$2 enddate epoch subject

    enddate=$(openssl x509 -noout -enddate <<< "$pem" 2>/dev/null | cut -d= -f2-)
    epoch=$(date -d "$enddate" +%s 2>/dev/null) || return 1
    subject=$(openssl x509 -noout -subject <<< "$pem" 2>/dev/null | sed -e 's/^subject= *//')
    printf '%s\t%s\t%s\n' "$alias" "$epoch" "$subject"
}

# Prints "alias<TAB>notAfter epoch<TAB>subject" for the certificates of a store
#   key   private key entries of a keystore
#   root  self-signed trusted entries of a truststore
#   pem   first certificate of a PEM file
store_certificates() {
    local kind=$1 file=$2 pass=$3 type aliases alias pem

    if [[ "$kind" == "pem" ]]; then
        pem=$(openssl x509 -in "$file" 2>/dev/null) || return 1
        certificate_line "$(basename "$file")" "$pem"
        return
    fi

    type="PrivateKeyEntry"
    [[ "$kind" == "root" ]] && type="trustedCertEntry"

    aliases=$(keytool -list -keystore "$file" -storepass "$pass" 2>/dev/null | awk -F', ' -v type="$type" '$0 ~ type { print $1 }')
    [[ -n "$aliases" ]] || return 1

    while IFS= read -r alias; do
        pem=$(keytool -exportcert -rfc -alias "$alias" -keystore "$file" -storepass "$pass" 2>/dev/null) || return 1

        if [[ "$kind" == "root" ]]; then
            [[ "$(openssl x509 -noout -subject <<< "$pem" 2>/dev/null | cut -d= -f2-)" == "$(openssl x509 -noout -issuer <<< "$pem" 2>/dev/null | cut -d= -f2-)" ]] || continue
        fi

        certificate_line "$alias" "$pem" || return 1
    done <<< "$aliases"
}

publish_cert_metrics() {
    local name data=""

    [[ -n "$METRIC_NAMESPACE" && "$ONCE" != "true" ]] || return 0
    (( ${#CERT_DAYS[@]} > 0 )) || return 0

    for name in "${!CERT_DAYS[@]}"; do
        data+="${data:+,}{\"MetricName\":\"CertificateDaysRemaining\",\"Dimensions\":[{\"Name\":\"Stack\",\"Value\":\"$(json_escape "$STACK_NAME")\"},{\"Name\":\"Certificate\",\"Value\":\"$(json_escape "$name")\"}],\"Value\":${CERT_DAYS[$name]},\"Unit\":\"Count\"}"
    done

    if ! aws cloudwatch put-metric-data --namespace "$METRIC_NAMESPACE" --metric-data "[${data}]" > /dev/null; then
        fail "Certificate metrics failed to publish to ${METRIC_NAMESPACE}"
    fi
}

check_cert() {
    local entries metric name kind file pass certs alias epoch subject days expires
    local -a seen=() details=() problems=() summaries=()
    local now severity="warning"
    now=$(date +%s)
    CERT_DAYS=()

    if [[ ! -r "$CORECONFIG" ]]; then
        CHECK_SUMMARY="CoreConfig is not readable"
        CHECK_DETAIL="cannot read ${CORECONFIG}"
        CHECK_SEVERITY="critical"
        return 1
    fi

    entries=$(certificate_sources)

    if ! grep -q $'^connector\t' <<< "$entries"; then
        problems+=("no <connector keystoreFile=...> found in ${CORECONFIG}")
        summaries+=("CoreConfig has no connector keystore")
        severity="critical"
    fi

    while IFS=$'\t' read -r metric name kind file pass; do
        [[ -n "$file" ]] || continue
        [[ " ${seen[*]} " == *" ${metric}:${file} "* ]] && continue
        seen+=("${metric}:${file}")

        if ! certs=$(store_certificates "$kind" "$file" "$pass"); then
            problems+=("${name}: cannot read a certificate from ${file}")
            summaries+=("${name} certificate is unreadable")
            severity="critical"
            continue
        fi

        while IFS=$'\t' read -r alias epoch subject; do
            [[ -n "$epoch" ]] || continue

            days=$(( (epoch - now) / 86400 ))
            expires=$(date -u -d "@${epoch}" +%Y-%m-%dT%H:%M:%SZ)

            if [[ -z "${CERT_DAYS[$metric]:-}" ]] || (( days < ${CERT_DAYS[$metric]} )); then
                CERT_DAYS[$metric]=$days
            fi

            if (( epoch <= now )); then
                problems+=("${name}: '${alias}' (${subject}) expired ${expires}")
                summaries+=("${name} certificate '${alias}' expired")
                severity="critical"
            elif (( days < CERT_MIN_DAYS )); then
                problems+=("${name}: '${alias}' (${subject}) expires in ${days} days (${expires})")
                summaries+=("${name} certificate '${alias}' expires in ${days} days")
            else
                details+=("${name}: '${alias}' (${subject}) expires in ${days} days (${expires})")
            fi
        done <<< "$certs"
    done <<< "$entries"

    publish_cert_metrics

    CHECK_SEVERITY="$severity"

    if (( ${#problems[@]} > 0 )); then
        CHECK_SUMMARY="${summaries[0]}"
        if (( ${#summaries[@]} > 1 )); then
            CHECK_SUMMARY="${CHECK_SUMMARY} (+$(( ${#summaries[@]} - 1 )) more)"
        fi
        CHECK_DETAIL=$(printf '%s; ' "${problems[@]}" "${details[@]}")
        CHECK_DETAIL=${CHECK_DETAIL%; }
        return 1
    fi

    CHECK_DETAIL=$(printf '%s; ' "${details[@]}")
    CHECK_DETAIL=${CHECK_DETAIL%; }
    return 0
}

run_checks() {
    local entry name pattern now

    for entry in "${PROCESSES[@]}"; do
        name=${entry%%|*}
        pattern=${entry#*|}

        if check_process "$name" "$pattern"; then
            evaluate "$name" critical 0
        else
            evaluate "$name" critical 1
        fi
    done

    if check_api; then
        API_FAILS=0
        evaluate api critical 0
    else
        API_FAILS=$((API_FAILS + 1))

        if (( API_FAILS >= API_FAILURES )); then
            CHECK_DETAIL="${CHECK_DETAIL}, ${API_FAILS} consecutive failures"
            evaluate api critical 1
        elif (( API_FAILS == 1 )); then
            warn "api check failed (${API_FAILS}/${API_FAILURES}) - ${CHECK_DETAIL}"
        fi
    fi

    now=$(date +%s)

    if (( now >= NEXT_CERT_CHECK )); then
        NEXT_CERT_CHECK=$((now + CERT_INTERVAL))

        if check_cert; then
            [[ "$ONCE" == "true" ]] || log "cert - ${CHECK_DETAIL}"
            evaluate cert warning 0
        else
            evaluate cert "$CHECK_SEVERITY" 1
        fi
    fi
}

cmd_run() {
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --once)
                ONCE="true"
                NOTIFY_ENABLED="false"
                shift
                ;;
            --notify)
                NOTIFY_ENABLED="true"
                shift
                ;;
            --test)
                TEST="true"
                ONCE="true"
                shift
                ;;
            -h|--help)
                usage
                exit 0
                ;;
            *)
                usage >&2
                die "Unknown argument: $1"
                ;;
        esac
    done

    if [[ "$TEST" == "true" ]]; then
        NOTIFY_ENABLED="true"
        [[ -n "$SNS_TOPIC_ARN" ]] || die "--test needs WATCHDOG_SNS_TOPIC_ARN to be set"
    fi

    for tool in pgrep curl xmllint keytool openssl date; do
        command -v "$tool" > /dev/null 2>&1 || die "Required tool not found: ${tool}"
    done

    if [[ -n "$METRIC_NAMESPACE" ]]; then
        command -v aws > /dev/null 2>&1 || die "WATCHDOG_METRIC_NAMESPACE is set but the aws cli was not found"
    fi

    if [[ -n "$SNS_TOPIC_ARN" ]]; then
        command -v aws > /dev/null 2>&1 || die "WATCHDOG_SNS_TOPIC_ARN is set but the aws cli was not found"
        [[ "$SNS_TOPIC_ARN" == arn:*:sns:*:*:* ]] || die "WATCHDOG_SNS_TOPIC_ARN is not an SNS topic ARN: ${SNS_TOPIC_ARN}"
    fi

    STARTED_AT=$(date +%s)
    GRACE_END=$((STARTED_AT + GRACE))

    if [[ "$ONCE" == "true" ]]; then
        if [[ "$TEST" == "true" ]]; then
            # Trigger and immediately resolve so the test does not stay open in Rootly
            if notify test firing info "Test notification from tak-watchdog" \
                "Published by 'tak-watchdog --test' on $(hostname) to verify the SNS topic and permissions. No action required"
            then
                notify test resolved info "Test notification from tak-watchdog" \
                    "Resolved by 'tak-watchdog --test' on $(hostname)" \
                    || ONCE_FAILED="true"
            else
                ONCE_FAILED="true"
            fi
        fi

        API_FAILURES=1
        run_checks

        if [[ "$ONCE_FAILED" == "true" ]]; then
            exit 1
        fi

        exit 0
    fi

    trap 'log "Stopping"; exit 0' TERM INT

    log "Starting - stack ${STACK_NAME}, environment ${ENVIRONMENT}, domain ${DOMAIN:-unset}"
    log "Processes and API checked every ${INTERVAL}s (API ${API_URL}, ${API_FAILURES} failures to notify), certificates every ${CERT_INTERVAL}s (notify under ${CERT_MIN_DAYS} days), ${GRACE}s startup grace"

    if [[ -n "$SNS_TOPIC_ARN" ]]; then
        log "Notifications publish to ${SNS_TOPIC_ARN}"
    else
        warn "WATCHDOG_SNS_TOPIC_ARN is not set, failures are logged only"
    fi

    while true; do
        run_checks
        sleep "$INTERVAL" &
        wait "$!"
    done
}

main() {
    case "${1:-}" in
        install)   shift; cmd_install "$@" ;;
        uninstall) shift; cmd_uninstall "$@" ;;
        status)    shift; cmd_status "$@" ;;
        *)         cmd_run "$@" ;;
    esac
}

main "$@"

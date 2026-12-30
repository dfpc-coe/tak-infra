#!/bin/bash
#
# Certificate expiry checks & reissue of the TAK Server certificate with its existing private key
#
#   cert-renew.sh expiring <certificate.pem|keystore.jks>   exit 0 when the certificate expires within CERT_RENEW_DAYS
#   cert-renew.sh server <domain>                           exit 0 when takserver.jks was reissued, 10 when it is not due
#   cert-renew.sh client <name>                             issue <name>.pem and <name>.p12, signed by the Intermediate CA
#

set -euo pipefail

FILES="${CERT_FILES_DIR:-/opt/tak/certs/files}"
CAPASS="${CAPASS:-atakatak}"
PASS="${PASS:-${CAPASS}}"
RENEW_DAYS="${CERT_RENEW_DAYS:-60}"
VALID_DAYS="${CERT_VALID_DAYS:-730}"

NOT_DUE=10

pem_expiring() {
    ! openssl x509 -noout -checkend "$((RENEW_DAYS * 86400))" <<< "$1" > /dev/null
}

# expiring <certificate.pem>
expiring() {
    local pem

    pem=$(openssl x509 -in "$1" 2> /dev/null) || return 1
    pem_expiring "${pem}"
}

keystore_expiring() {
    local pem

    pem=$(keytool -exportcert -rfc -alias "$(key_alias "$1" "${PASS}")" -keystore "$1" -storepass "${PASS}" 2> /dev/null) || return 1
    pem_expiring "${pem}"
}

key_alias() {
    local aliases

    aliases=$(keytool -list -keystore "$1" -storepass "$2" | awk -F', ' '/PrivateKeyEntry/ { print $1 }')

    if [[ -z "${aliases}" ]] || [[ "$(wc -l <<< "${aliases}")" -ne 1 ]]; then
        echo "not ok - Certificate - Expected one private key in $1" >&2
        return 1
    fi

    printf '%s' "${aliases}"
}

# export_key <keystore> <storepass> <out.pem>
export_key() {
    keytool -importkeystore -noprompt \
        -srckeystore "$1" -srcstorepass "$2" \
        -destkeystore "$3.p12" -deststoretype PKCS12 -deststorepass "$2" > /dev/null 2>&1

    openssl pkcs12 -in "$3.p12" -passin "pass:$2" -nocerts -nodes -out "$3" 2> /dev/null
    rm -f "$3.p12"
}

signed_by() {
    openssl verify -no_check_time -partial_chain -CAfile "$1" "$2" > /dev/null 2>&1
}

renew_server() {
    local domain=$1
    local keystore="${FILES}/takserver.jks"
    local signing="${FILES}/intermediate-ca-signing.jks"
    local alias subject names name
    local -a san=("DNS:${domain}") issuer=()

    TMP="$(umask 077 && mktemp -d)"
    trap 'rm -rf "${TMP}"' EXIT
    umask 077

    alias=$(key_alias "${keystore}" "${PASS}")

    keytool -list -rfc -alias "${alias}" -keystore "${keystore}" -storepass "${PASS}" \
        | awk -v dir="${TMP}" '/BEGIN CERTIFICATE/ { n++ } /BEGIN CERTIFICATE/,/END CERTIFICATE/ { print > (dir "/chain-" n ".pem") }'

    if ! expiring "${TMP}/chain-1.pem"; then
        return "${NOT_DUE}"
    fi

    if [ -f "${signing}" ]; then
        keytool -exportcert -rfc -alias "$(key_alias "${signing}" "${CAPASS}")" -keystore "${signing}" -storepass "${CAPASS}" > "${TMP}/intermediate.pem"
    fi

    if [ -f "${TMP}/intermediate.pem" ] && signed_by "${TMP}/intermediate.pem" "${TMP}/chain-1.pem"; then
        export_key "${signing}" "${CAPASS}" "${TMP}/issuer.key"
        issuer=(-CA "${TMP}/intermediate.pem" -CAkey "${TMP}/issuer.key")
    elif [ -f "${FILES}/ca.pem" ] && signed_by "${FILES}/ca.pem" "${TMP}/chain-1.pem"; then
        if [ ! -f "${FILES}/ca-do-not-share.key" ]; then
            echo "not ok - Server Cert - Signed by the Root CA but its private key is not available" >&2
            return 1
        fi

        issuer=(-CA "${FILES}/ca.pem" -CAkey "${FILES}/ca-do-not-share.key" -passin "pass:${CAPASS}")
    else
        echo "not ok - Server Cert - Not signed by the Root or Intermediate CA of this stack" >&2
        return 1
    fi

    export_key "${keystore}" "${PASS}" "${TMP}/server.key"

    subject=$(openssl x509 -noout -subject -nameopt compat -in "${TMP}/chain-1.pem" | sed -E -e 's/^subject= *//' -e 's#/CN=[^/]*##g')

    names=$(openssl x509 -noout -ext subjectAltName -in "${TMP}/chain-1.pem" 2> /dev/null | grep -oE '(DNS|IP Address):[^, ]+' || true)
    while IFS= read -r name; do
        name=${name/IP Address:/IP:}
        [[ -n "${name}" ]] || continue
        [[ " ${san[*]} " == *" ${name} "* ]] || san+=("${name}")
    done <<< "${names}"

    cat > "${TMP}/server.cfg" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical, digitalSignature, keyEncipherment
extendedKeyUsage = critical, clientAuth, serverAuth
subjectAltName = $(IFS=,; echo "${san[*]}")
EOF

    openssl req -new -key "${TMP}/server.key" -subj "${subject}/CN=${domain}" -out "${TMP}/server.csr"

    openssl x509 -req -sha256 -days "${VALID_DAYS}" \
        -in "${TMP}/server.csr" "${issuer[@]}" \
        -set_serial "0x$(openssl rand -hex 8)" \
        -extfile "${TMP}/server.cfg" \
        -out "${TMP}/server.pem" 2> /dev/null

    if [[ "$(openssl x509 -noout -pubkey -in "${TMP}/server.pem")" != "$(openssl x509 -noout -pubkey -in "${TMP}/chain-1.pem")" ]]; then
        echo "not ok - Server Cert - Reissued certificate does not match the existing private key" >&2
        return 1
    fi

    rm "${TMP}/chain-1.pem"
    cat "${TMP}/server.pem" "${TMP}"/chain-*.pem > "${TMP}/full.pem" 2> /dev/null || cp "${TMP}/server.pem" "${TMP}/full.pem"

    openssl pkcs12 -export \
        -in "${TMP}/full.pem" -inkey "${TMP}/server.key" \
        -name "${alias}" -passout "pass:${PASS}" \
        -out "${TMP}/takserver.p12"

    keytool -importkeystore -noprompt \
        -srckeystore "${TMP}/takserver.p12" -srcstoretype PKCS12 -srcstorepass "${PASS}" \
        -destkeystore "${TMP}/takserver.jks" -deststorepass "${PASS}" > /dev/null 2>&1

    key_alias "${TMP}/takserver.jks" "${PASS}" > /dev/null

    cp "${TMP}/takserver.jks" "${keystore}.tmp"
    mv "${keystore}.tmp" "${keystore}"

    echo "ok - Server Cert - Reissued for ${domain} ($(IFS=,; echo "${san[*]}")), $(openssl x509 -noout -enddate -in "${TMP}/server.pem")"
}

# issue_client <name>
issue_client() {
    local name=$1
    local signing="${FILES}/intermediate-ca-signing.jks"
    local subject="/C=${COUNTRY:-US}"

    if [ ! -f "${signing}" ]; then
        echo "not ok - Client Cert - Intermediate CA keystore is not available" >&2
        return 1
    fi

    TMP="$(umask 077 && mktemp -d)"
    trap 'rm -rf "${TMP}"' EXIT
    umask 077

    keytool -list -rfc -alias "$(key_alias "${signing}" "${CAPASS}")" -keystore "${signing}" -storepass "${CAPASS}" \
        | awk -v dir="${TMP}" '/BEGIN CERTIFICATE/ { n++ } /BEGIN CERTIFICATE/,/END CERTIFICATE/ { print > (dir "/chain-" n ".pem") }'

    export_key "${signing}" "${CAPASS}" "${TMP}/issuer.key"

    [[ -z "${STATE:-}" ]] || subject+="/ST=${STATE}"
    [[ -z "${CITY:-}" ]] || subject+="/L=${CITY}"
    [[ -z "${ORGANIZATION:-}" ]] || subject+="/O=${ORGANIZATION}"
    [[ -z "${ORGANIZATIONAL_UNIT:-}" ]] || subject+="/OU=${ORGANIZATIONAL_UNIT}"

    printf '%s\n' \
        'basicConstraints=critical,CA:FALSE' \
        'keyUsage=critical, digitalSignature, keyEncipherment' \
        'extendedKeyUsage = critical, clientAuth' > "${TMP}/client.cfg"

    openssl genrsa -out "${TMP}/client.key" 4096 2> /dev/null
    openssl req -new -key "${TMP}/client.key" -subj "${subject}/CN=${name}" -out "${TMP}/client.csr"

    openssl x509 -req -sha256 -days "${VALID_DAYS}" \
        -in "${TMP}/client.csr" -CA "${TMP}/chain-1.pem" -CAkey "${TMP}/issuer.key" \
        -set_serial "0x$(openssl rand -hex 8)" \
        -extfile "${TMP}/client.cfg" \
        -out "${TMP}/client.pem" 2> /dev/null

    cat "${TMP}/client.pem" "${TMP}"/chain-*.pem > "${TMP}/full.pem"

    openssl pkcs12 -export \
        -in "${TMP}/full.pem" -inkey "${TMP}/client.key" \
        -name "${name}" -passout "pass:${PASS}" \
        -out "${TMP}/client-openssl.p12"

    # Rewritten by keytool, as makeCert.sh does, so the PKCS12 MAC is one Java reads
    keytool -importkeystore -noprompt \
        -srckeystore "${TMP}/client-openssl.p12" -srcstoretype PKCS12 -srcstorepass "${PASS}" \
        -destkeystore "${TMP}/client.p12" -deststoretype PKCS12 -deststorepass "${PASS}" > /dev/null 2>&1

    key_alias "${TMP}/client.p12" "${PASS}" > /dev/null

    cp "${TMP}/full.pem" "${FILES}/${name}.pem.tmp"
    chmod 644 "${FILES}/${name}.pem.tmp"
    mv "${FILES}/${name}.pem.tmp" "${FILES}/${name}.pem"
    cp "${TMP}/client.p12" "${FILES}/${name}.p12.tmp"
    mv "${FILES}/${name}.p12.tmp" "${FILES}/${name}.p12"

    echo "ok - Client Cert - Issued ${name}, $(openssl x509 -noout -enddate -in "${TMP}/client.pem")"
}

case "${1:-}" in
    expiring)
        if [[ "$2" == *.jks ]]; then
            keystore_expiring "$2"
        else
            expiring "$2"
        fi
        ;;
    server)
        renew_server "$2"
        ;;
    client)
        issue_client "$2"
        ;;
    *)
        echo "usage: cert-renew.sh expiring <certificate.pem|keystore.jks> | server <domain> | client <name>" >&2
        exit 1
        ;;
esac

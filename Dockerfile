ARG TAK_RELEASE=prod

FROM eclipse-temurin:25-jammy AS base
RUN apt update \
    && apt-get install -y cron emacs-nox net-tools vim certbot curl libxml2-utils unzip awscli libatomic1

ENV NODE_VERSION=26.15.1
ENV NODE_SHA256_X64=1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd
ENV NODE_SHA256_ARM64=445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5

RUN case "$(dpkg --print-architecture)" in \
        amd64) NODE_ARCH=x64; NODE_SHA256="${NODE_SHA256_X64}" ;; \
        arm64) NODE_ARCH=arm64; NODE_SHA256="${NODE_SHA256_ARM64}" ;; \
        *) echo "unsupported architecture: $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac \
    && curl -fsSL --retry 5 --retry-all-errors -o node.tar.gz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.gz" \
    && echo "${NODE_SHA256}  node.tar.gz" | sha256sum -c - \
    && tar -xzf node.tar.gz -C /usr/local --strip-components=1 --no-same-owner \
    && rm node.tar.gz

ENV HOME=/opt/tak
WORKDIR $HOME

COPY ./ $HOME/
COPY ./conf/ /opt/tak-conf/

RUN curl -fsSL --retry 5 --retry-all-errors https://gist.githubusercontent.com/ingalls/cd7b10d1de0d24fba1a32262869c492c/raw/watchdog.sh -o /opt/tak/watchdog.sh \
    && chmod +x /opt/tak/watchdog.sh

EXPOSE 80
EXPOSE 443
EXPOSE 8443
EXPOSE 8446
EXPOSE 9000
EXPOSE 9001

FROM base AS release-staging
ENV TAK_VERSION=takserver-docker-5.10-DEV-64
ENV TAK_SHA256=07f30b66cf5281020af6400b65c2e41c7c61aca3d09a0c1814de8ab1b5cafa0e

FROM base AS release-prod
ENV TAK_VERSION=takserver-docker-5.10-DEV-51
ENV TAK_SHA256=166d1c37bf81901c37feefdc89cd82258ab9cc474bcc8888b09a2fe8cd0aab38

FROM release-${TAK_RELEASE}
ARG TAK_RELEASE

RUN if [ ! -e "${TAK_VERSION}.zip" ]; then \
        curl -fsSL --proto '=https' --proto-redir '=https' --retry 5 --retry-all-errors --speed-limit 1000000 --speed-time 30 \
            -o "${TAK_VERSION}.zip" "https://tak-server-releases.s3.us-gov-east-1.amazonaws.com/${TAK_RELEASE}/${TAK_VERSION}.zip"; \
    fi \
    && echo "${TAK_SHA256:?TAK_SHA256 must be set}  ${TAK_VERSION}.zip" | sha256sum -c -

RUN TAK_DIR="$(echo "${TAK_VERSION}" | sed -E 's/(-[0-9]+)-[0-9a-f]{7,}$/\1/')" \
    && unzip -q "./${TAK_VERSION}.zip" \
    && rm "./${TAK_VERSION}.zip" \
    && rm -rf "./${TAK_DIR}/docker" \
    && cp -a "./${TAK_DIR}/tak/." ./ \
    && rm -rf "./${TAK_DIR}"

RUN npm install --no-progress --loglevel error

ENTRYPOINT ["/bin/bash", "-c", "/opt/tak/start"]

ARG TAK_RELEASE=prod

FROM eclipse-temurin:25-jammy AS base
RUN apt update \
    && apt-get install -y emacs-nox net-tools vim curl libxml2-utils unzip awscli libatomic1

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

RUN groupadd --gid 1000 tak \
    && useradd --uid 1000 --gid tak --home-dir $HOME --no-create-home --shell /bin/bash tak \
    && mkdir -p $HOME /opt/tak-conf \
    && chown tak:tak $HOME /opt/tak-conf

WORKDIR $HOME
USER tak

ENV AMAZON_ROOT_CA_SHA256=2c43952ee9e000ff2acc4e2ed0897c0a72ad5fa72c3d934e81741cbd54f05bd1

RUN curl -fsSL --proto '=https' --proto-redir '=https' --retry 5 --retry-all-errors -o AmazonRootCA1.pem "https://www.amazontrust.com/repository/AmazonRootCA1.pem" \
    && echo "${AMAZON_ROOT_CA_SHA256}  AmazonRootCA1.pem" | sha256sum -c -

COPY --chown=tak:tak ./ $HOME/
COPY --chown=tak:tak ./conf/ /opt/tak-conf/

EXPOSE 443
EXPOSE 8443
EXPOSE 8446
EXPOSE 9000
EXPOSE 9001

FROM base AS release-staging
ENV TAK_VERSION=takserver-docker-5.10-DEV-70
ENV TAK_SHA256=77542d8224dcf762167b82263d6a90575688b5580ee4ce16373d32fc32e887df

FROM base AS release-prod
ENV TAK_VERSION=takserver-docker-5.10-DEV-57
ENV TAK_SHA256=d65f0eb3abedd796067f73238d037e47c776dc60ef4350564f2109fba85a83a2

FROM release-${TAK_RELEASE}
ARG TAK_RELEASE

RUN if [ ! -e "${TAK_VERSION}.zip" ]; then \
        curl -fsSL --proto '=https' --proto-redir '=https' --retry 5 --retry-all-errors -C - --speed-limit 100000 --speed-time 60 \
            -o "${TAK_VERSION}.zip" "https://tak-server-releases.s3.us-gov-east-1.amazonaws.com/${TAK_RELEASE}/${TAK_VERSION}.zip"; \
    fi \
    && echo "${TAK_SHA256:?TAK_SHA256 must be set}  ${TAK_VERSION}.zip" | sha256sum -c -

RUN TAK_DIR="$(echo "${TAK_VERSION}" | sed -E 's/(-[0-9]+)-[0-9a-f]{7,}$/\1/')" \
    && unzip -q "./${TAK_VERSION}.zip" \
    && rm "./${TAK_VERSION}.zip" \
    && rm -rf "./${TAK_DIR}/docker" \
    && cp -a "./${TAK_DIR}/tak/." ./ \
    && rm -rf "./${TAK_DIR}" \
    && mkdir -p ./certs/files ./config-persist ./logs

RUN npm install --no-progress --loglevel error

VOLUME /opt/tak/logs

ENTRYPOINT ["/bin/bash", "-c", "/opt/tak/start"]
